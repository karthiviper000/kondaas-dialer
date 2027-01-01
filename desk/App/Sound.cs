using System.Runtime.InteropServices;
using NAudio.Wave;

namespace Kondaas.Desk;

/// <summary>This PC's microphones and speakers.</summary>
public static class Devices
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode, Pack = 1)] private struct Caps { public ushort Mid, Pid; public uint Driver; [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 32)] public string Name; public uint Formats; public ushort Channels, Reserved; public uint Support; }
    [DllImport("winmm.dll")] private static extern int waveOutGetNumDevs();
    [DllImport("winmm.dll", CharSet = CharSet.Unicode)] private static extern int waveOutGetDevCapsW(IntPtr id, out Caps c, int size);
    public static int Outs => waveOutGetNumDevs(); private static string Name(int i) => waveOutGetDevCapsW(i, out var c, Marshal.SizeOf<Caps>()) == 0 ? c.Name : $"Speaker {i + 1}";
    public const string Default = "Windows default";
    public static List<string> Mics() { var l = new List<string> { Default }; for (var i = 0; i < WaveInEvent.DeviceCount; i++) l.Add(WaveInEvent.GetCapabilities(i).ProductName); return l; }
    public static List<string> Speakers() { var l = new List<string> { Default }; for (var i = 0; i < Devices.Outs; i++) l.Add(Name(i)); return l; }
    public static int Find(List<string> all, string name) => Math.Max(0, all.IndexOf(name)) - 1;
}
/// <summary>The headset during a call. A missing or unplugged device never ends the call.</summary>
public sealed class Headset : IDisposable
{
    private readonly CallAudio audio; private WaveInEvent? mic; private WaveOutEvent? ear; private BufferedWaveProvider? play; private readonly System.Threading.Timer quiet; private readonly object gate = new(); private bool over; private DateTime heard = DateTime.UtcNow;
    public event Action<string>? Problem;
    public Headset(CallAudio a)
    {
        audio = a; audio.Speaker += Play; OpenMic(Store.Settings.Mic);
        quiet = new(_ => { if (!over && DateTime.UtcNow - heard > TimeSpan.FromMilliseconds(400)) audio.PushMic(new short[960]); }, null, 400, 20); // the line stays open without a microphone
    }
    private void OpenMic(string name)
    {
        try
        {
            if (WaveInEvent.DeviceCount == 0) throw new InvalidOperationException();
            mic = new WaveInEvent { DeviceNumber = Devices.Find(Devices.Mics(), name), WaveFormat = new WaveFormat(48000, 16, 1), BufferMilliseconds = 20, NumberOfBuffers = 4 };
            mic.DataAvailable += (_, e) => { heard = DateTime.UtcNow; audio.PushMic(System.Runtime.InteropServices.MemoryMarshal.Cast<byte, short>(e.Buffer.AsSpan(0, e.BytesRecorded))); };
            mic.RecordingStopped += (_, e) => { if (over || e.Exception == null) return; Problem?.Invoke("The microphone was unplugged. Trying again."); Task.Delay(1500).ContinueWith(_ => { if (!over) OpenMic(Devices.Default); }); };
            mic.StartRecording();
        }
        catch { mic = null; Problem?.Invoke("No microphone found. The caller can't hear you."); MicMissing = true; }
    }
    public bool MicMissing { get; private set; } public bool SpeakerMissing { get; private set; }
    private void Play(short[] pcm, int rate)
    {
        lock (gate)
        {
            if (over || SpeakerMissing) return;
            try
            {
                if (ear == null || play!.WaveFormat.SampleRate != rate || ear.PlaybackState != PlaybackState.Playing)
                {
                    ear?.Dispose(); if (Devices.Outs == 0) throw new InvalidOperationException();
                    play = new BufferedWaveProvider(new WaveFormat(rate, 16, 1)) { DiscardOnBufferOverflow = true, BufferDuration = TimeSpan.FromSeconds(2) }; Ahead(60);
                    ear = new WaveOutEvent { DeviceNumber = Devices.Find(Devices.Speakers(), Store.Settings.Speaker), DesiredLatency = 90, NumberOfBuffers = 3 }; ear.Init(play); ear.Play();
                }
                if (play!.BufferedDuration.TotalMilliseconds > 350) play.ClearBuffer(); // the network caught up: drop the old, don't talk with a delay
                if (play.BufferedDuration.TotalMilliseconds < 1) Ahead(40);
                var b = new byte[pcm.Length * 2]; Buffer.BlockCopy(pcm, 0, b, 0, b.Length); play.AddSamples(b, 0, b.Length);
            }
            catch { ear = null; SpeakerMissing = true; Problem?.Invoke("No speaker or headphone found. You can't hear the caller."); }
        }
    }
    public void PlayTest(short[] pcm) => Play(pcm, 48000);
    private void Ahead(int ms) => play!.AddSamples(new byte[play.WaveFormat.AverageBytesPerSecond / 1000 * ms / 2 * 2], 0, play.WaveFormat.AverageBytesPerSecond / 1000 * ms / 2 * 2);
    public void Dispose() { over = true; quiet.Dispose(); var m = mic; try { m?.StopRecording(); m?.Dispose(); } catch { /* unplugged */ } lock (gate) { try { ear?.Dispose(); } catch { /* unplugged */ } } audio.Dispose(); Store.Settings.Speech = NoiseRemover.Speech; Store.Save(); }
}
/// <summary>A soft two-note ring.</summary>
public static class Ringer
{
    private sealed class Tune : ISampleProvider
    {
        private long n; public WaveFormat WaveFormat { get; } = WaveFormat.CreateIeeeFloatWaveFormat(44100, 1); public float Volume = .5f;
        public int Read(float[] b, int o, int c)
        {
            for (var i = 0; i < c; i++, n++) { var t = n % (44100 * 3) / 44100.0; double v = 0; for (var k = 0; k < 4; k++) { var s = t - k * .32; if (s is > 0 and < .9) { var f = k % 2 == 0 ? 659.3 : 880; v += Math.Exp(-s * 5) * Math.Min(1, s * 200) * (Math.Sin(2 * Math.PI * f * s) + .3 * Math.Sin(4 * Math.PI * f * s)); } } b[o + i] = (float)(v * .4 * Volume); }
            return c;
        }
    }
    private static WaveOutEvent? o;
    public static void Start() { if (o != null || Store.Settings.Volume < .01) return; try { if (Devices.Outs == 0) return; o = new WaveOutEvent { DeviceNumber = Devices.Find(Devices.Speakers(), Store.Settings.Ringer) }; o.Init(new Tune { Volume = (float)Store.Settings.Volume }); o.Play(); } catch { o = null; } }
    public static void Stop() { try { o?.Dispose(); } catch { /* unplugged */ } o = null; }
}
