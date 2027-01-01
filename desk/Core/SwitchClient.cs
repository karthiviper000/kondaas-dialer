using System.Net;
using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Kondaas.Desk;

public sealed class SwitchError(int status, string message) : Exception(message) { public int Status { get; } = status; }

public sealed record LiveCall(string Id, string State, string? Number, string? Name, bool Colleague, string Line, DateTimeOffset Since) { [JsonIgnore] public bool Ringing => State == "ringing"; }
public sealed record Person(string Extension, string Name, string? Team) { public override string ToString() => $"{Name}  ({Extension})"; }
public sealed record SipSettings(string Server, int Port, string Transport, string Proxy, string Domain, string Username, string Auth, string Password);
public sealed record Setup(string Extension, string? Number, string Name, bool Mobile, SipSettings? Sip, List<Person> People);
public sealed record WaitResult(long Rev, List<LiveCall> Calls);

/// <summary>Talks to the company switch: who is ringing at my extension, and moving that call.</summary>
public sealed class SwitchClient
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    private readonly HttpClient http;
    public string? Token { get; set; }

    public SwitchClient(string address)
    {
        http = new HttpClient(new SocketsHttpHandler { PooledConnectionLifetime = TimeSpan.FromMinutes(5), ConnectTimeout = TimeSpan.FromSeconds(12) }) { BaseAddress = new Uri(address.TrimEnd('/') + "/"), Timeout = Timeout.InfiniteTimeSpan };
        http.DefaultRequestHeaders.Add("X-Background", "1"); // the phone app's status on the dashboard stays the phone's
    }

    private async Task<T> Send<T>(HttpMethod method, string path, object? body, int seconds, CancellationToken stop)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(stop); limit.CancelAfter(TimeSpan.FromSeconds(seconds));
        using var q = new HttpRequestMessage(method, path);
        if (Token != null) q.Headers.Authorization = new AuthenticationHeaderValue("Bearer", Token);
        if (body != null) q.Content = new StringContent(JsonSerializer.Serialize(body, Json), Encoding.UTF8, "application/json");
        using var r = await http.SendAsync(q, limit.Token); var text = await r.Content.ReadAsStringAsync(limit.Token);
        if (!r.IsSuccessStatusCode)
        {
            string? why = null; try { using var d = JsonDocument.Parse(text); why = d.RootElement.GetProperty("error").GetString(); } catch { /* not our switch answering */ }
            throw new SwitchError((int)r.StatusCode, why ?? "The company switch isn't answering. Try again in a minute.");
        }
        return JsonSerializer.Deserialize<T>(text, Json) ?? throw new SwitchError(502, "The switch sent an empty answer.");
    }
    private sealed record LoginResult(string Token);
    public async Task Login(string username, string password) { Token = null; Token = (await Send<LoginResult>(HttpMethod.Post, "api/login", new { username, password, kind = "app" }, 20, default)).Token; }
    public Task<Setup> Setup(CancellationToken stop = default) => Send<Setup>(HttpMethod.Get, "api/app/desk/setup", null, 20, stop);
    public Task<WaitResult> Wait(long rev, int seconds, CancellationToken stop) => Send<WaitResult>(HttpMethod.Get, $"api/app/desk/wait?rev={rev}&seconds={seconds}", null, seconds + 15, stop);
    /// <summary>To a colleague's extension, or (null) to my own mobile.</summary>
    public Task Move(string callId, string? extension) => Send<JsonElement>(HttpMethod.Post, $"api/app/desk/call/{Uri.EscapeDataString(callId)}/move", new { extension }, 25, default);
    public async Task Logout() { try { await Send<JsonElement>(HttpMethod.Post, "api/logout", new { }, 8, default); } catch { /* signed out here anyway */ } Token = null; }
}
