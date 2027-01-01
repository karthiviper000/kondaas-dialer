using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Windows.Threading;

namespace Kondaas.Desk;

/// <summary>One call at my extension, as this PC knows it: from the switch (real number and name), from the headset line, or both.</summary>
public sealed class Call
{
    public string? Id; public string? Number, Name, Line; public bool Colleague; public DateTime Seen = DateTime.Now; public DateTime? Talking; public DateTime? Over;
    public bool Rings = true, Sip, Mine, Silent, Busy; public string? SentTo; public string Note = "";
    public CallWindow? Window; public CallAudio? Audio; public Headset? Headset;
}

/// <summary>Joins what the switch says with what the headset line says. Everything here runs on the window thread.</summary>
public sealed class Desk
{
    public readonly SwitchClient Switch = new(Store.Address()); public readonly SipPhone Phone = new(); public readonly List<Call> Calls = []; public Setup? Me; public bool Online; public string Trouble = "Connecting";
    private readonly Dispatcher ui = Dispatcher.CurrentDispatcher; private CancellationTokenSource? run; private readonly HashSet<string> done = [];
    public event Action? Changed; public event Action? SignedOut; public event Action<Call>? Missed;

    public Desk()
    {
        NoiseRemover.Speech = Store.Settings.Speech;
        Phone.StateChanged += () => ui.BeginInvoke(() => { foreach (var c in Calls) c.Window?.Refresh(); Changed?.Invoke(); });
        Phone.Incoming += n => ui.BeginInvoke(() => SipRings(n)); Phone.Ended += () => ui.BeginInvoke(SipOver);
        var t = new DispatcherTimer { Interval = TimeSpan.FromSeconds(1) }; t.Tick += (_, _) => Tick(); t.Start();
    }
    public void Start() { run?.Cancel(); run = new(); Switch.Token = Store.Token; _ = Watch(run.Token); _ = Refresh(run.Token); }
    public void Stop() { run?.Cancel(); Phone.Stop(); foreach (var c in Calls.ToList()) Remove(c, false); Me = null; Online = false; }

    private async Task Watch(CancellationToken stop)
    {
        long rev = 0; var wait = 2;
        while (!stop.IsCancellationRequested)
        {
            try { var r = await Switch.Wait(rev, rev == 0 ? 0 : 25, stop); if (stop.IsCancellationRequested) return; rev = r.Rev; wait = 2; if (!Online) { Online = true; Changed?.Invoke(); } FromSwitch(r.Calls); }
            catch (SwitchError e) when (e.Status == 401) { if (!stop.IsCancellationRequested) { Stop(); Store.Token = null; SignedOut?.Invoke(); } return; }
            catch (Exception e) { if (stop.IsCancellationRequested) return; rev = 0; Online = false; Trouble = e is SwitchError { Status: 403 } ? e.Message : "No connection to the company switch"; Changed?.Invoke(); try { await Task.Delay(wait * 1000, stop); } catch { return; } wait = Math.Min(15, wait * 2); }
        }
    }
    /// <summary>Who I am, who I can send calls to, and the headset line. Asked again each minute, so what IT changes arrives by itself.</summary>
    private async Task Refresh(CancellationToken stop)
    {
        while (!stop.IsCancellationRequested)
        {
            var next = 60;
            try { var s = await Switch.Setup(stop); if (stop.IsCancellationRequested) return; Me = s; if (!Phone.Ringing && !Phone.Talking) { if (s.Sip != null) await Task.Run(() => Phone.Start(s.Sip), stop); else Phone.Stop(); } Changed?.Invoke(); }
            catch (Exception) when (!stop.IsCancellationRequested) { next = Me == null ? 5 : 30; }
            catch { return; }
            try { await Task.Delay(next * 1000, stop); } catch { return; }
        }
    }

    private void FromSwitch(List<LiveCall> live)
    {
        done.RemoveWhere(id => live.All(l => l.Id != id));
        foreach (var l in live)
        {
            if (done.Contains(l.Id)) continue;
            var c = Calls.Find(x => x.Id == l.Id) ?? Calls.Find(x => x.Id == null && (Text.Last10(x.Number) == Text.Last10(l.Number) || l.Ringing && x.Rings));
            if (c == null) { c = new Call(); Calls.Add(c); }
            c.Id = l.Id; c.Number = l.Number; c.Name = l.Name; c.Colleague = l.Colleague; c.Line = l.Line;
            if (!l.Ringing && c.Rings && !c.Sip) { c.Rings = false; c.Talking ??= DateTime.Now; }
            Show(c);
        }
        foreach (var c in Calls.Where(c => c.Id != null && live.All(l => l.Id != c.Id)).ToList()) { if (c.Mine) continue; if (c.Sip) { c.Id = null; continue; } Remove(c, true); }
        Ring();
    }
    private void SipRings(string number)
    {
        var c = Calls.Find(x => x.Rings && !x.Sip && Text.Last10(x.Number) == Text.Last10(number)) ?? Calls.Find(x => x.Rings && !x.Sip);
        if (c == null) { c = new Call { Number = number.Length == 12 && number.StartsWith("91") ? "+" + number : number.Length > 0 ? number : null, Line = Me?.Number }; Calls.Add(c); }
        c.Sip = true; Show(c); Ring();
    }
    private void SipOver()
    {
        var c = Calls.Find(x => x.Sip); if (c == null) return; c.Sip = false;
        if (c.Mine || c.Id == null) Remove(c, true); else { c.Window?.Refresh(); Ring(); } // stopped ringing here; the switch tells what became of it
    }
    private void Show(Call c) { if (c.Window == null) { c.Window = new CallWindow(this, c); c.Window.Show(); Place(); } c.Window.Refresh(); }
    private void Remove(Call c, bool keep)
    {
        if (!Calls.Remove(c)) return; if (c.Id != null) done.Add(c.Id);
        c.Headset?.Dispose(); c.Window?.Close(); Ring(); Place(); if (!keep) return;
        var missed = c.Talking == null && c.SentTo == null;
        Store.Add(new(c.Seen, c.Number, c.Name, c.SentTo != null ? $"Sent to {c.SentTo}" : missed ? "Missed" : c.Mine ? "Answered" : "Answered on another phone", c.Talking is { } t ? (int)(DateTime.Now - t).TotalSeconds : 0));
        if (missed) Missed?.Invoke(c); Changed?.Invoke();
    }
    private void Ring() { if (Calls.Any(c => c.Rings && !c.Silent && !c.Busy) && !Calls.Any(c => c.Mine)) Ringer.Start(); else Ringer.Stop(); }
    public void Place() { var a = System.Windows.SystemParameters.WorkArea; var y = a.Bottom - 8; foreach (var c in Calls) if (c.Window is { } w) { w.UpdateLayout(); y -= w.ActualHeight; w.Left = a.Right - w.ActualWidth - 8; w.Top = Math.Max(a.Top, y); } }
    private void Tick() { foreach (var c in Calls) c.Window?.Time(); }

    // ---------- what the buttons do ----------
    public async Task Answer(Call c)
    {
        if (!c.Sip) { c.Note = VonageApp.Show() ? "Answer in the Vonage window" : "The Vonage app isn't open on this PC"; c.Window?.Refresh(); return; }
        c.Busy = true; c.Rings = false; Ring(); var audio = new CallAudio { RemoveNoise = Store.Settings.Noise }; c.Audio = audio;
        c.Headset = new Headset(audio); c.Headset.Problem += m => ui.BeginInvoke(() => { c.Note = m; c.Window?.Refresh(); }); if (c.Headset.MicMissing) c.Note = "No microphone found. The caller can't hear you.";
        if (await Phone.Answer(audio)) { c.Mine = true; c.Talking = DateTime.Now; } else { c.Headset.Dispose(); c.Headset = null; c.Note = "The call was already gone"; }
        c.Busy = false; c.Window?.Refresh(); Ring();
    }
    public void Silence(Call c) { c.Silent = true; c.Window?.Refresh(); Ring(); }
    public void Hangup(Call c) { if (c.Mine) Phone.Hangup(); }
    public void Mute(Call c) { if (c.Audio != null) c.Audio.Muted = !c.Audio.Muted; c.Window?.Refresh(); }
    public void Hold(Call c) { if (c.Mine) Phone.Hold(!Phone.Held); c.Window?.Refresh(); }
    public async Task Move(Call c, Person? to)
    {
        if (c.Id == null) { c.Note = "Wait a second: the switch hasn't seen this call yet"; c.Window?.Refresh(); return; }
        c.Busy = true; c.Note = to == null ? "Sending to your mobile" : $"Sending to {to.Name}"; c.Window?.Refresh(); Ring();
        try { await Switch.Move(c.Id, to?.Extension); c.SentTo = to?.Name ?? "my mobile"; Remove(c, true); if (c.Mine) Phone.Hangup(); }
        catch (Exception e) { c.Busy = false; c.Note = e is SwitchError ? e.Message : "That didn't work. Try again."; c.Window?.Refresh(); Ring(); }
    }
}
/// <summary>Brings the Vonage window to the front, for as long as the headset line isn't set up.</summary>
public static partial class VonageApp
{
    [LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static partial bool SetForegroundWindow(IntPtr h);
    [LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static partial bool ShowWindow(IntPtr h, int how);
    [LibraryImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)] private static partial bool IsIconic(IntPtr h);
    public static bool Show() { foreach (var p in Process.GetProcesses()) { try { if (!p.ProcessName.Contains("Vonage", StringComparison.OrdinalIgnoreCase) || p.MainWindowHandle == IntPtr.Zero) continue; if (IsIconic(p.MainWindowHandle)) ShowWindow(p.MainWindowHandle, 9); SetForegroundWindow(p.MainWindowHandle); return true; } catch { /* not ours to touch */ } finally { p.Dispose(); } } return false; }
}
