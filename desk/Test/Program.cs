// A small stand-in phone company: takes the sign-in (with password check), then calls the PC app's SIP part.
using System.Collections.Concurrent;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using Kondaas.Desk;
using SIPSorcery.Media;
using SIPSorcery.SIP;
using SIPSorcery.SIP.App;
using SIPSorceryMedia.Abstractions;

if (args is ["serve", ..]) { await Serve.Run(); return; }
if (args is ["noise", ..]) { Noise.Run(args[1]); return; }

int bad = 0; void Check(string what, bool ok) { Console.WriteLine($"{(ok ? "ok  " : "FAIL")} {what}"); if (!ok) bad++; }
async Task<bool> Until(Func<bool> f, int ms = 6000) { for (var t = 0; t < ms; t += 50) { if (f()) return true; await Task.Delay(50); } return f(); }
string Md5(string s) => Convert.ToHexString(MD5.HashData(Encoding.UTF8.GetBytes(s))).ToLowerInvariant();

foreach (var proto in new[] { "udp", "tcp" })
{
    Console.WriteLine($"--- {proto}");
    var server = new SIPTransport(); var port = proto == "udp" ? 15060 : 15070;
    server.AddSIPChannel(proto == "udp" ? new SIPUDPChannel(IPAddress.Loopback, port) : new SIPTCPChannel(IPAddress.Loopback, port));
    SIPURI? contact = null; SIPEndPoint? from = null; int wrong = 0;
    server.SIPTransportRequestReceived += async (local, remote, q) =>
    {
        if (q.Method != SIPMethodsEnum.REGISTER) return;
        var a = q.Header.AuthenticationHeaders.FirstOrDefault();
        var good = a != null && a.SIPDigest.Username == "auth464" && a.SIPDigest.Response == Expected(a.SIPDigest, q.Method.ToString());
        if (!good)
        {
            if (a != null) { wrong++; await server.SendResponseAsync(SIPResponse.GetResponse(q, SIPResponseStatusCodesEnum.Forbidden, null)); return; }
            var r = SIPResponse.GetResponse(q, SIPResponseStatusCodesEnum.Unauthorised, null);
            r.Header.AuthenticationHeaders.Add(new SIPAuthenticationHeader(SIPAuthorisationHeadersEnum.WWWAuthenticate, "kondaas", "nonce123")); await server.SendResponseAsync(r); return;
        }
        contact = q.Header.Contact.First().ContactURI; from = remote;
        var ok = SIPResponse.GetResponse(q, SIPResponseStatusCodesEnum.Ok, null); ok.Header.Contact = q.Header.Contact; ok.Header.Expires = 120; await server.SendResponseAsync(ok);
    };
    string Expected(SIPAuthorisationDigest d, string method)
    {
        var h1 = Md5($"{d.Username}:{d.Realm}:secret-1"); var h2 = Md5($"{method}:{d.URI}");
        return string.IsNullOrEmpty(d.Cnonce) ? Md5($"{h1}:{d.Nonce}:{h2}") : Md5($"{h1}:{d.Nonce}:{d.NonceCount:x8}:{d.Cnonce}:auth:{h2}");
    }
    SipSettings Cfg(string pw) => new("127.0.0.1", port, proto, "", "", "464", "auth464", pw);

    using (var no = new SipPhone()) { no.Start(Cfg("wrong")); Check("a wrong password is reported", await Until(() => no.Problem.Contains("Wrong SIP"), 9000)); }
    using var phone = new SipPhone(); string? caller = null; int ended = 0; phone.Incoming += c => caller = c; phone.Ended += () => ended++;
    phone.Start(Cfg("secret-1")); Check("registers", await Until(() => phone.Registered, 9000)); if (contact == null) continue;

    async Task<(SIPUserAgent ua, Task<bool> call, CallAudio audio, Ear ear)> Ring()
    {
        caller = null; var ua = new SIPUserAgent(server, null); var audio = new CallAudio { RemoveNoise = false }; var ear = new Ear(audio); _ = new Mouth(audio, 440);
        var m = new VoIPMediaSession(new MediaEndPoints { AudioSource = audio, AudioSink = audio }) { AcceptRtpFromAny = true };
        var to = new SIPURI(contact!.User ?? "464", from!.GetIPEndPoint().ToString(), proto == "udp" ? null : "transport=tcp");
        var d = new SIPCallDescriptor("916379653963", null, to.ToString(), "sip:916379653963@127.0.0.1", null, null, null, null, SIPCallDirection.Out, null, null, null);
        var t = ua.Call(d, m); await Until(() => caller != null); return (ua, t, audio, ear);
    }
    await Task.Delay(21500); Check("still connected after a keep-alive", phone.Registered && phone.Problem == "");
    var (ua1, call1, _, far) = await Ring(); Check($"rings and shows the caller ({caller})", caller == "916379653963" && phone.Ringing);
    var mine = new CallAudio { RemoveNoise = false }; var near = new Ear(mine); _ = new Mouth(mine, 1000);
    Check("answers", await phone.Answer(mine) && await call1 && phone.Talking);
    await Task.Delay(2500); Check($"I hear the caller's 440 Hz tone ({near.Tone(440):0.00} of the sound)", near.Tone(440) > .9); Check($"the caller hears my 1000 Hz tone ({far.Tone(1000):0.00} of the sound), {mine.Format}", far.Tone(1000) > .9);
    mine.Muted = true; await Task.Delay(500); far.Clear(); await Task.Delay(700); Check($"mute: the caller hears nothing (level {far.Level:0})", far.Count > 2000 && far.Level < 40); mine.Muted = false;
    phone.Hold(true); await Task.Delay(800); Check("hold", phone.Held && phone.Talking); phone.Hold(false); await Task.Delay(700); far.Clear(); await Task.Delay(700); Check($"back from hold ({far.Tone(1000):0.00})", far.Tone(1000) > .9);
    phone.Hangup(); Check("hanging up here ends it there", await Until(() => !ua1.IsCallActive) && ended == 1);
    var (_, call2, _, _) = await Ring(); phone.Decline(); Check("decline", !await call2 && !phone.Ringing && ended == 2);
    var (ua3, _, _, _) = await Ring(); ua3.Cancel(); Check("the caller gives up: ringing stops", await Until(() => !phone.Ringing && ended == 3));
    var (ua4, call4, _, _) = await Ring(); await phone.Answer(new CallAudio()); await call4; await Task.Delay(300); ua4.Hangup(); Check("the caller hangs up: call ends here", await Until(() => !phone.Talking && ended == 4));
    phone.Stop(); await Task.Delay(600); server.Shutdown();
}
Console.WriteLine(bad == 0 ? "ALL SIP CHECKS PASSED" : $"{bad} FAILED"); Environment.Exit(bad);

sealed class Ear
{
    private readonly List<short> got = []; private int rate = 8000;
    public Ear(CallAudio a) => a.Speaker += (p, r) => { lock (got) { got.AddRange(p); rate = r; } };
    public int Count { get { lock (got) return got.Count; } } public void Clear() { lock (got) got.Clear(); }
    private short[] Last() { lock (got) return got.Skip(Math.Max(0, got.Count - rate / 2)).ToArray(); }
    public double Level { get { var x = Last(); return x.Length == 0 ? 0 : Math.Sqrt(x.Average(v => (double)v * v)); } }
    /// <summary>How much of what was heard is this one tone: 1 means clean.</summary>
    public double Tone(double f) { var x = Last(); if (x.Length < 1000) return 0; double a = 0, b = 0, e = 0; for (var i = 0; i < x.Length; i++) { var w = 2 * Math.PI * f * i / rate; a += x[i] * Math.Cos(w); b += x[i] * Math.Sin(w); e += (double)x[i] * x[i]; } return e < 1e5 ? 0 : 2 * (a * a + b * b) / x.Length / e; }
}
sealed class Mouth
{
    private readonly Timer t; private readonly System.Diagnostics.Stopwatch w = System.Diagnostics.Stopwatch.StartNew(); private long n;
    public Mouth(CallAudio a, double f) => t = new Timer(_ => { lock (this) { var to = w.ElapsedMilliseconds * 48; var b = new short[to - n]; for (var i = 0; i < b.Length; i++) b[i] = (short)(8000 * Math.Sin(2 * Math.PI * f * (n + i) / 48000)); n = to; a.PushMic(b); GC.KeepAlive(t); } }, null, 0, 20);
}
/// <summary>Stand-in phone company for the screen test: takes any sign-in, rings when ring.txt appears.</summary>
static class Serve
{
    public static async Task Run()
    {
        var server = new SIPTransport(); server.AddSIPChannel(new SIPUDPChannel(IPAddress.Loopback, 15090)); SIPEndPoint? from = null;
        server.SIPTransportRequestReceived += async (local, remote, q) => { if (q.Method != SIPMethodsEnum.REGISTER) return; from = remote; var ok = SIPResponse.GetResponse(q, SIPResponseStatusCodesEnum.Ok, null); ok.Header.Contact = q.Header.Contact; ok.Header.Expires = 120; await server.SendResponseAsync(ok); File.WriteAllText("registered.txt", remote.ToString()); };
        for (; ; await Task.Delay(100))
        {
            if (!File.Exists("ring.txt") || from == null) continue; var who = File.ReadAllText("ring.txt").Trim(); File.Delete("ring.txt");
            var audio = new CallAudio { RemoveNoise = false }; var ear = new Ear(audio); _ = new Mouth(audio, 440); var ua = new SIPUserAgent(server, null);
            var m = new VoIPMediaSession(new MediaEndPoints { AudioSource = audio, AudioSink = audio }) { AcceptRtpFromAny = true };
            var ok = await ua.Call(new SIPCallDescriptor(who, null, $"sip:464@{from.GetIPEndPoint()}", $"sip:{who}@127.0.0.1", null, null, null, null, SIPCallDirection.Out, null, null, null), m);
            Console.WriteLine($"call {who}: {(ok ? "answered" : "not answered")}"); File.WriteAllText("answered.txt", ok.ToString());
            _ = Task.Run(async () => { while (ua.IsCallActive) await Task.Delay(100); Console.WriteLine($"call {who}: over, {ear.Count} samples heard"); File.WriteAllText("over.txt", ear.Count.ToString()); });
        }
    }
}
/// <summary>A spoken test sentence in office noise: how much noise goes, how much voice stays.</summary>
static class Noise
{
    private static short[] Wav(string f) { var b = File.ReadAllBytes(f); var i = 12; while (Encoding.ASCII.GetString(b, i, 4) != "data") i += 8 + BitConverter.ToInt32(b, i + 4); var s = new short[BitConverter.ToInt32(b, i + 4) / 2]; Buffer.BlockCopy(b, i + 8, s, 0, s.Length * 2); return s; }
    private static void Save(string f, float[] x) { using var w = new BinaryWriter(File.Create(f)); w.Write("RIFF"u8); w.Write(36 + x.Length * 2); w.Write("WAVEfmt "u8); w.Write(16); w.Write((short)1); w.Write((short)1); w.Write(48000); w.Write(96000); w.Write((short)2); w.Write((short)16); w.Write("data"u8); w.Write(x.Length * 2); foreach (var v in x) w.Write((short)Math.Clamp(v, -32768, 32767)); }
    public static void Run(string dir)
    {
        var me = Wav(Path.Combine(dir, "me.wav")); var other = Wav(Path.Combine(dir, "other.wav")); var r = new Random(3); var n = 48000 * 2 + me.Length + 48000 * 6; var x = new float[n]; double lp = 0;
        for (var i = 0; i < n; i++) { lp += (r.NextDouble() * 2 - 1 - lp) * .15; x[i] = (float)(lp * 2200 + 150 * Math.Sin(i * 2 * Math.PI * 120 / 48000)); }   // fan and hum, whole time
        for (var i = 0; i < me.Length; i++) x[96000 + i] += me[i];                                                                                          // me
        var at = 96000 + me.Length + 48000; for (var i = 0; i < other.Length && at + i < n; i++) x[at + i] += other[i] * .08f;                              // a colleague two desks away
        var a = new CallAudio(); var o = new List<float>(); a.Cleaned += o.AddRange; a.PushMic(x.Select(v => (short)Math.Clamp(v, -32768, 32767)).ToArray()); var y = o.ToArray();
        Save(Path.Combine(dir, "before.wav"), x); Save(Path.Combine(dir, "after.wav"), y);
        double Db(float[] z, int s, int c) => 20 * Math.Log10(Math.Sqrt(z.Skip(s).Take(c).Average(v => (double)v * v)) + .1);
        var (n0, n1, v0, v1, c0, c1) = (Db(x, 48000, 46000), Db(y, 48000, 46000), Db(x, 96000, me.Length), Db(y, 96000, me.Length), Db(x, at, other.Length), Db(y, at, other.Length));
        Console.WriteLine($"fan noise alone  {n0:0} -> {n1:0} dB\nmy voice         {v0:0} -> {v1:0} dB\ncolleague behind {c0:0} -> {c1:0} dB");
        var ok = n0 - n1 > 10 && v1 > v0 - 4 && (v1 - c1) - (v0 - c0) > 6; Console.WriteLine(ok ? "NOISE CHECK PASSED" : "NOISE CHECK FAILED"); Environment.Exit(ok ? 0 : 1);
    }
}
