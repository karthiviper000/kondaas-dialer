using System.Net;
using System.Runtime.InteropServices;
using SIPSorcery.Media;
using SIPSorceryMedia.Abstractions;

namespace Kondaas.Desk;

/// <summary>Removes office noise from the microphone: RNNoise, then quieter-than-the-speaker voices are turned down.</summary>
public sealed class NoiseRemover : IDisposable
{
    [DllImport("rnnoise")] private static extern IntPtr rnnoise_create(IntPtr model);
    [DllImport("rnnoise")] private static extern void rnnoise_destroy(IntPtr st);
    [DllImport("rnnoise")] private static extern unsafe float rnnoise_process_frame(IntPtr st, float* o, float* i);
    public const int Frame = 480; // 10 ms at 48 kHz
    private IntPtr st = rnnoise_create(IntPtr.Zero);
    /// <summary>How loud this person speaks into this headset; kept from call to call so the first word is right too.</summary>
    public static float Speech { get; set; } = 600;
    private readonly float[] low = Enumerable.Repeat(1e9f, 15).ToArray(); private float lowest = 1e9f; private int n;
    private float gate = 1, gain = 1; private int quiet;

    public unsafe void Process(float[] x)
    {
        if (st == IntPtr.Zero) return;
        var before = Rms(x) + 1; float voice; fixed (float* p = x) voice = rnnoise_process_frame(st, p, p); var rms = Rms(x);
        // A hum or a fan never pauses, a voice does: what stays level for 1.5 seconds is noise, whatever it sounds like.
        lowest = Math.Min(lowest, before); var floor = Math.Min(lowest, low.Min()); if (++n % 10 == 0) { low[n / 10 % low.Length] = lowest; lowest = 1e9f; }
        var talking = voice > .35f && before > floor * 2;
        // The person at this headset is the loudest voice. Learn that level fast, forget it slowly.
        if (talking && voice > .6f) Speech = Math.Clamp(Speech + (rms - Speech) * (rms > Speech ? .2f : .0015f), 60, 12000);
        quiet = talking && rms > Speech * .16f ? 0 : quiet + 1;
        var want = quiet < 30 ? 1f : .1f;                        // stays open 300 ms, so word endings are kept
        gain += (Math.Clamp(3000f / Speech, .6f, 4f) - gain) * .01f;
        for (var i = 0; i < x.Length; i++) { gate += (want - gate) * (want > gate ? .01f : .0006f); x[i] = Soft(x[i] * gate * gain); }
    }
    private static float Rms(float[] x) { double e = 0; foreach (var v in x) e += v * v; return (float)Math.Sqrt(e / x.Length); }
    private static float Soft(float v) { var a = Math.Abs(v); return a < 24000 ? v : Math.Sign(v) * (24000 + 8000 * (1 - 8000 / (a - 24000 + 8000))); }
    public void Dispose() { if (st != IntPtr.Zero) { rnnoise_destroy(st); st = IntPtr.Zero; } }
}

/// <summary>48 kHz down to the call's 16 or 8 kHz, without the hiss a plain skip would add.</summary>
internal sealed class Down(int factor)
{
    private readonly float[] taps = Make(factor), hist = new float[24 * factor + 1]; private int phase;
    private static float[] Make(int f)
    {
        var n = 24 * f + 1; var h = new float[n]; double sum = 0, fc = .46 / f;
        for (var i = 0; i < n; i++) { var k = i - n / 2; var s = k == 0 ? 2 * fc : Math.Sin(2 * Math.PI * fc * k) / (Math.PI * k); var w = .42 - .5 * Math.Cos(2 * Math.PI * i / (n - 1)) + .08 * Math.Cos(4 * Math.PI * i / (n - 1)); h[i] = (float)(s * w); sum += h[i]; }
        for (var i = 0; i < n; i++) h[i] = (float)(h[i] / sum); return h;
    }
    public void Run(float[] x, List<short> o)
    {
        foreach (var v in x)
        {
            Array.Copy(hist, 1, hist, 0, hist.Length - 1); hist[^1] = v;
            if (++phase < factor) continue; phase = 0;
            float s = 0; for (var i = 0; i < taps.Length; i++) s += taps[i] * hist[i]; o.Add((short)Math.Clamp(s, -32768, 32767));
        }
    }
}

/// <summary>Everything between the headset and the call: noise removal, mute, and the phone company's sound formats.</summary>
public sealed class CallAudio : IAudioSource, IAudioSink, IDisposable
{
    private readonly AudioEncoder coder = new(new AudioFormat(SDPWellKnownMediaFormatsEnum.G722), new AudioFormat(SDPWellKnownMediaFormatsEnum.PCMA), new AudioFormat(SDPWellKnownMediaFormatsEnum.PCMU));
    private readonly object gate = new(); private readonly List<float> mic = []; private readonly List<short> send = [];
    private List<AudioFormat> formats; private AudioFormat format; private Down? down; private NoiseRemover? remover; private bool paused, closed, started;
    public bool Muted { get; set; }
    public bool RemoveNoise { get; set; } = true;
    public string Format => started ? format.FormatName : "";
    /// <summary>0 to 1, for the level bar.</summary>
    public float MicLevel { get; private set; }
    public long Received { get; private set; }
    /// <summary>The other side's voice, ready to play: samples and their rate.</summary>
    public event Action<short[], int>? Speaker;
    public CallAudio() => formats = [.. coder.SupportedFormats];

    /// <summary>From the microphone: 48 kHz, one channel, any amount.</summary>
    public void PushMic(ReadOnlySpan<short> pcm)
    {
        lock (gate)
        {
            if (closed) return;
            foreach (var s in pcm) mic.Add(s);
            while (mic.Count >= NoiseRemover.Frame)
            {
                var x = mic.GetRange(0, NoiseRemover.Frame).ToArray(); mic.RemoveRange(0, x.Length);
                if (RemoveNoise) { try { (remover ??= new NoiseRemover()).Process(x); } catch (DllNotFoundException) { RemoveNoise = false; } }
                MicLevel = Math.Min(1, x.Max(Math.Abs) / 20000f);
                if (Muted) { Array.Clear(x); MicLevel = 0; }      // silence is still sent, so the line stays open
                Cleaned?.Invoke(x);
                if (!started || paused) continue;
                down!.Run(x, send); var n = format.ClockRate / 50;
                while (send.Count >= n) { var b = coder.EncodeAudio(send.GetRange(0, n).ToArray(), format); send.RemoveRange(0, n); OnAudioSourceEncodedSample?.Invoke((uint)(format.RtpClockRate / 50), b); }
            }
        }
    }
    /// <summary>The microphone after cleaning, for the headset test and the checks.</summary>
    public event Action<float[]>? Cleaned;

    public void GotEncodedMediaFrame(EncodedAudioFrame f)
    {
        if (closed || f.EncodedAudio is not { Length: > 0 }) return;
        short[] pcm; try { pcm = coder.DecodeAudio(f.EncodedAudio, f.AudioFormat); } catch { return; }
        Received++; Speaker?.Invoke(pcm, f.AudioFormat.ClockRate);
    }
    private void Use(AudioFormat f) { lock (gate) { format = f; down = new Down(48000 / f.ClockRate); send.Clear(); } }

    public event EncodedSampleDelegate? OnAudioSourceEncodedSample;
#pragma warning disable CS0067
    public event Action<EncodedAudioFrame>? OnAudioSourceEncodedFrameReady; public event RawAudioSampleDelegate? OnAudioSourceRawSample; public event SourceErrorDelegate? OnAudioSourceError; public event SourceErrorDelegate? OnAudioSinkError;
#pragma warning restore CS0067
    public Task PauseAudio() { paused = true; return Task.CompletedTask; }
    public Task ResumeAudio() { paused = false; return Task.CompletedTask; }
    public Task StartAudio() { lock (gate) { if (down == null) Use(formats[0]); started = true; } return Task.CompletedTask; }
    public Task CloseAudio() { Dispose(); return Task.CompletedTask; }
    public List<AudioFormat> GetAudioSourceFormats() => formats; public void SetAudioSourceFormat(AudioFormat f) => Use(f); public void RestrictFormats(Func<AudioFormat, bool> w) => formats = formats.Where(w).ToList();
    public void ExternalAudioSourceRawSample(AudioSamplingRatesEnum r, uint ms, short[] s) { }
    public bool HasEncodedAudioSubscribers() => OnAudioSourceEncodedSample != null; public bool IsAudioSourcePaused() => paused;
    public List<AudioFormat> GetAudioSinkFormats() => formats; public void SetAudioSinkFormat(AudioFormat f) { }
    public void GotAudioRtp(IPEndPoint r, uint s, uint q, uint t, int p, bool m, byte[] b) { }
    public Task PauseAudioSink() => Task.CompletedTask; public Task ResumeAudioSink() => Task.CompletedTask; public Task StartAudioSink() => Task.CompletedTask; public Task CloseAudioSink() => Task.CompletedTask;
    public void Dispose() { lock (gate) { closed = true; started = false; remover?.Dispose(); remover = null; } }
}
