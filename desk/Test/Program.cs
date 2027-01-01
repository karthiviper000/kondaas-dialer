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

    async Task<(SIPUserAgent ua, Task<bool> call, Sink heard)> Ring()
    {
        caller = null; var ua = new SIPUserAgent(server, null); var heard = new Sink();
        var src = new AudioExtrasSource(new AudioEncoder(), new AudioSourceOptions { AudioSource = AudioSourcesEnum.SineWave });
        var m = new VoIPMediaSession(new MediaEndPoints { AudioSource = src, AudioSink = heard }) { AcceptRtpFromAny = true };
        var to = new SIPURI(contact!.User ?? "464", from!.GetIPEndPoint().ToString(), proto == "udp" ? null : "transport=tcp");
        var d = new SIPCallDescriptor("916379653963", null, to.ToString(), "sip:916379653963@127.0.0.1", null, null, null, null, SIPCallDirection.Out, null, null, null);
        var t = ua.Call(d, m); await Until(() => caller != null); return (ua, t, heard);
    }
    var (ua1, call1, heard1) = await Ring(); Check($"rings and shows the caller ({caller})", caller == "916379653963" && phone.Ringing);
    var mine = new Sink(); var voice = new AudioExtrasSource(new AudioEncoder(), new AudioSourceOptions { AudioSource = AudioSourcesEnum.SineWave });
    Check("answers", await phone.Answer(voice, mine) && await call1 && phone.Talking);
    Check("sound arrives on both sides", await Until(() => mine.Packets > 40 && heard1.Packets > 40)); Console.WriteLine($"     packets in {mine.Packets}, out {heard1.Packets}, codec {mine.Format}");
    phone.Muted = true; await Task.Delay(300); var n = heard1.Packets; await Task.Delay(800); Check($"mute stops my sound ({heard1.Packets - n} packets)", heard1.Packets - n < 5); phone.Muted = false; Check("unmute brings it back", await Until(() => heard1.Packets > n + 20));
    phone.Hangup(); Check("hanging up here ends it there", await Until(() => !ua1.IsCallActive) && ended == 1);
    var (ua2, call2, _) = await Ring(); phone.Decline(); Check("decline", !await call2 && !phone.Ringing && ended == 2);
    var (ua3, call3, _) = await Ring(); ua3.Cancel(); Check("the caller gives up: ringing stops", await Until(() => !phone.Ringing && ended == 3));
    var (ua4, call4, _) = await Ring(); await phone.Answer(new AudioExtrasSource(new AudioEncoder(), new AudioSourceOptions { AudioSource = AudioSourcesEnum.SineWave }), new Sink()); await call4; ua4.Hangup(); Check("the caller hangs up: call ends here", await Until(() => !phone.Talking && ended == 4));
    phone.Stop(); await Task.Delay(600); server.Shutdown();
}
Console.WriteLine(bad == 0 ? "ALL SIP CHECKS PASSED" : $"{bad} FAILED"); Environment.Exit(bad);

sealed class Sink : IAudioSink
{
    public int Packets; public string Format = "";
    private List<AudioFormat> f = new AudioEncoder().SupportedFormats;
#pragma warning disable CS0067
    public event SourceErrorDelegate? OnAudioSinkError;
#pragma warning restore CS0067
    public List<AudioFormat> GetAudioSinkFormats() => f; public void SetAudioSinkFormat(AudioFormat a) => Format = a.FormatName; public void RestrictFormats(Func<AudioFormat, bool> w) => f = f.Where(w).ToList();
    public void GotAudioRtp(IPEndPoint r, uint s, uint q, uint t, int p, bool m, byte[] b) => Interlocked.Increment(ref Packets);
    public Task PauseAudioSink() => Task.CompletedTask; public Task ResumeAudioSink() => Task.CompletedTask; public Task StartAudioSink() => Task.CompletedTask; public Task CloseAudioSink() => Task.CompletedTask;
}
