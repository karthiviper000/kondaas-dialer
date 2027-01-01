using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Win32;

namespace Kondaas.Desk;

public sealed class Settings
{
    public string User { get; set; } = ""; public string Token { get; set; } = ""; public string Mic { get; set; } = ""; public string Speaker { get; set; } = ""; public string Ringer { get; set; } = "";
    public double Volume { get; set; } = .7; public bool Noise { get; set; } = true; public bool AutoStart { get; set; } = true; public float Speech { get; set; } = 600;
}
public sealed record Received(DateTime At, string? Number, string? Name, string Result, int Seconds)
{
    public string Title => Name ?? Text.Phone(Number); public string When => At.Date == DateTime.Today ? At.ToString("h:mm tt") : At.ToString("d MMM, h:mm tt");
    public string Note => (Name != null && Number != null ? Text.Phone(Number) + "  ·  " : "") + Result + (Seconds > 0 ? $", {Text.Time(Seconds)}" : ""); public string Tone => Result == "Missed" ? "#FF8296" : "#AEB9DA";
}
public static class Text
{
    public static string Phone(string? n) => n == null ? "No number shown" : n.StartsWith("+91") && n.Length == 13 ? $"+91 {n[3..8]} {n[8..]}" : n;
    public static string Time(int s) => s >= 3600 ? $"{s / 3600}:{s / 60 % 60:00}:{s % 60:00}" : $"{s / 60}:{s % 60:00}";
    public static string Last10(string? n) { var d = new string((n ?? "").Where(char.IsAsciiDigit).ToArray()); return d.Length > 10 ? d[^10..] : d; }
}
/// <summary>This person's own settings and call list, in their Windows profile. The sign-in is locked to their Windows account.</summary>
public static class Store
{
    public static readonly string Dir = Environment.GetEnvironmentVariable("KONDAAS_DESK_DATA") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "KondaasDesk");
    private static T Read<T>(string f) where T : new() { try { return JsonSerializer.Deserialize<T>(File.ReadAllText(Path.Combine(Dir, f))) ?? new(); } catch { return new(); } }
    private static void Write(string f, object o) { try { Directory.CreateDirectory(Dir); var p = Path.Combine(Dir, f); File.WriteAllText(p + ".new", JsonSerializer.Serialize(o)); File.Move(p + ".new", p, true); } catch { /* a full disk must not stop calls */ } }
    public static Settings Settings { get; } = Read<Settings>("settings.json"); public static List<Received> Calls { get; } = Read<List<Received>>("calls.json");
    public static void Save() => Write("settings.json", Settings);
    public static void Add(Received r) { Calls.Insert(0, r); if (Calls.Count > 300) Calls.RemoveRange(300, Calls.Count - 300); Write("calls.json", Calls); }
    public static string? Token
    {
        get { try { return Settings.Token == "" ? null : Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(Settings.Token), null, DataProtectionScope.CurrentUser)); } catch { return null; } }
        set { Settings.Token = value == null ? "" : Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(value), null, DataProtectionScope.CurrentUser)); Save(); }
    }
    public static string Address()
    {
        var f = Path.Combine(AppContext.BaseDirectory, "address.txt"); var a = Environment.GetEnvironmentVariable("KONDAAS_DESK_SWITCH") ?? (File.Exists(f) ? File.ReadAllText(f).Trim() : "");
        return a.Length > 0 ? a : "https://kondaas-dialer.tail019092.ts.net";
    }
    public static void AutoStart(bool on) { try { using var k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Run"); if (on) k.SetValue("KondaasDesk", $"\"{Environment.ProcessPath}\" --quiet"); else k.DeleteValue("KondaasDesk", false); } catch { /* not allowed on this PC */ } }
}
