using System.Net;
using SIPSorcery.Media;
using SIPSorcery.SIP;
using SIPSorcery.SIP.App;
using SIPSorceryMedia.Abstractions;

namespace Kondaas.Desk;

/// <summary>Receives calls on the company extension with this PC's headset, as a desk phone would.</summary>
public sealed class SipPhone : IDisposable
{
    private SIPTransport? transport;
    private SIPRegistrationUserAgent? registration;
    private SIPUserAgent? agent;
    private SIPServerUserAgent? waiting;
    private VoIPMediaSession? media;
    public SipSettings? Settings { get; private set; }
    public bool Registered { get; private set; }
    public string Problem { get; private set; } = "";
    public bool Ringing => waiting != null;
    public bool Talking => agent?.IsCallActive == true;
    public bool Held { get; private set; }

    public event Action? StateChanged;
    /// <summary>A call rings; the text is the caller as the phone company sent it.</summary>
    public event Action<string>? Incoming;
    public event Action? Ended;

    public void Start(SipSettings s)
    {
        if (Settings == s && transport != null) return;
        Stop();
        try { Open(s); } catch (Exception e) { Stop(); Problem = e is System.Net.Sockets.SocketException ? "The SIP server's name isn't found" : e.Message; StateChanged?.Invoke(); }
    }
    private void Open(SipSettings s)
    {
        Settings = s;
        var proto = s.Transport switch { "tls" => SIPProtocolsEnum.tls, "tcp" => SIPProtocolsEnum.tcp, _ => SIPProtocolsEnum.udp };
        transport = new SIPTransport();
        transport.AddSIPChannel(proto switch { SIPProtocolsEnum.tls => new SIPTLSChannel(new IPEndPoint(IPAddress.Any, 0)), SIPProtocolsEnum.tcp => new SIPTCPChannel(IPAddress.Any, 0), _ => new SIPUDPChannel(IPAddress.Any, 0) });
        var param = proto == SIPProtocolsEnum.udp ? "" : $";transport={proto}";
        var host = s.Domain.Length > 0 ? s.Domain : s.Server;
        var via = s.Proxy.Length > 0 ? (s.Proxy.Contains(':') ? s.Proxy : $"{s.Proxy}:{s.Port}") : s.Domain.Length > 0 && s.Domain != s.Server ? $"{s.Server}:{s.Port}" : null;
        SIPEndPoint? proxy = via == null ? null : Resolve(via, proto);
        agent = new SIPUserAgent(transport, proxy);
        agent.OnIncomingCall += OnInvite;
        agent.ServerCallCancelled += (_, _) => Finish();
        agent.OnCallHungup += _ => Finish();
        var registrar = via == null ? $"{host}:{s.Port}" : host;
        registration = new SIPRegistrationUserAgent(transport, proxy, new SIPURI(s.Username, host, param.TrimStart(';')), s.Auth, s.Password, null, registrar + param, new SIPURI(proto == SIPProtocolsEnum.tls ? SIPSchemesEnum.sips : SIPSchemesEnum.sip, IPAddress.Any, 0) { User = s.Username }, 120, null, exitOnUnequivocalFailure: false, registerFailureRetryInterval: 60);
        registration.RegistrationSuccessful += (_, _) => State(true, "");
        registration.RegistrationFailed += (_, r, e) => State(false, Why(r, e));
        registration.RegistrationTemporaryFailure += (_, r, e) => State(false, Why(r, e));
        registration.RegistrationRemoved += (_, _) => State(false, "Signed off");
        registration.Start();
        // Standard SIP keep-alive (RFC 5626): office routers close an idle connection, and then no incoming call reaches the PC.
        var line = transport; var to = proxy ?? Resolve($"{host}:{s.Port}", proto);
        keepAlive = new Timer(async _ => { try { if (Registered) await line.SendRawAsync(line.GetSIPChannels()[0].ListeningSIPEndPoint, to, "\r\n\r\n"u8.ToArray()); } catch (Exception e) { State(false, e.Message); } }, null, 20000, 20000);
    }
    private Timer? keepAlive;
    private static SIPEndPoint? Resolve(string hostPort, SIPProtocolsEnum proto)
    {
        var i = hostPort.LastIndexOf(':'); var host = hostPort[..i]; var port = int.Parse(hostPort[(i + 1)..]);
        var ip = IPAddress.TryParse(host, out var a) ? a : Dns.GetHostAddresses(host).First(x => x.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork);
        return new SIPEndPoint(proto, new IPEndPoint(ip, port));
    }
    private static string Why(SIPResponse? r, string? e) => r?.StatusCode is 401 or 403 or 407 ? "Wrong SIP username or password" : r != null ? $"The phone company answered {r.StatusCode} {r.ReasonPhrase}" : string.IsNullOrEmpty(e) ? "No answer from the SIP server" : e;
    private void State(bool on, string problem) { if (Registered == on && Problem == problem) return; Registered = on; Problem = problem; StateChanged?.Invoke(); }

    private void OnInvite(SIPUserAgent ua, SIPRequest invite)
    {
        if (waiting != null || ua.IsCallActive) { ua.AcceptCall(invite).Reject(SIPResponseStatusCodesEnum.BusyHere, null, null); return; }
        waiting = ua.AcceptCall(invite); waiting.Progress(SIPResponseStatusCodesEnum.Ringing, null, null, null, null);
        Incoming?.Invoke(invite.Header.From.FromURI.User ?? "");
    }

    /// <summary>Connects the caller to the headset. The sound devices are opened only now.</summary>
    public async Task<bool> Answer(CallAudio audio)
    {
        var w = waiting; if (w == null || agent == null) return false;
        media = new VoIPMediaSession(new MediaEndPoints { AudioSource = audio, AudioSink = audio }) { AcceptRtpFromAny = true }; Held = false;
        bool ok; try { ok = await agent.Answer(w, media); } catch { ok = false; }
        waiting = null; if (!ok) Finish(); else StateChanged?.Invoke();
        return ok;
    }
    public void Hold(bool on) { if (!Talking || Held == on) return; Held = on; if (on) agent!.PutOnHold(); else agent!.TakeOffHold(); StateChanged?.Invoke(); }
    /// <summary>Stops the ringing here; the company's rules decide where the call goes next.</summary>
    public void Decline() { var w = waiting; waiting = null; w?.Reject(SIPResponseStatusCodesEnum.BusyHere, null, null); if (w != null) Ended?.Invoke(); }
    public void Hangup() { if (waiting != null) { Decline(); return; } agent?.Hangup(); Finish(); }
    private void Finish() { var was = waiting != null || media != null; waiting = null; var m = media; media = null; Held = false; try { m?.Close("end"); } catch { /* already closed */ } if (was) Ended?.Invoke(); }

    public void Stop()
    {
        if (transport == null) return;
        keepAlive?.Dispose(); keepAlive = null;
        try { if (waiting != null || Talking) Hangup(); registration?.Stop(); } catch { /* going away */ }
        var t = transport; transport = null; registration = null; agent = null; Settings = null; Registered = false; Problem = "";
        Task.Delay(400).ContinueWith(_ => { try { t.Shutdown(); } catch { /* gone */ } });
        StateChanged?.Invoke();
    }
    public void Dispose() => Stop();
}
