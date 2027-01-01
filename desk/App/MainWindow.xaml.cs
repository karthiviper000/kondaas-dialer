using System.ComponentModel;
using System.Windows;
using System.Windows.Media;
using System.Windows.Media.Animation;
using System.Windows.Threading;

namespace Kondaas.Desk;

public partial class MainWindow : Window
{
    private readonly Desk desk; private bool filling;
    public MainWindow(Desk d)
    {
        desk = d; InitializeComponent(); desk.Changed += Refresh; desk.SignedOut += () => { ShowLogin("You were signed out. Sign in again."); Show(); };
        Version.Text = $"Kondaas Desk {typeof(App).Assembly.GetName().Version?.ToString(3)}"; UserBox.Text = Store.Settings.User;
        if (SystemParameters.ClientAreaAnimation) { var g = new ScaleTransform(1, 1, 75, 78); Cat.RenderTransform = g; g.BeginAnimation(ScaleTransform.ScaleYProperty, new DoubleAnimation(1, 1.05, TimeSpan.FromSeconds(1.9)) { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever, EasingFunction = new SineEase() }); }
        foreach (var b in new[] { MicBox, SpeakerBox, RingerBox }) b.SelectionChanged += (_, _) => Keep();
        foreach (var b in new[] { NoiseBox, StartBox }) b.Click += (_, _) => Keep(); Volume.ValueChanged += (_, _) => Keep();
        if (Store.Token != null) { desk.Start(); ShowHome(); } else ShowLogin("");
    }
    protected override void OnClosing(CancelEventArgs e) { e.Cancel = true; Hide(); EndTest(); } // stays by the clock, ready for calls
    private void ShowLogin(string why) { LoginNote.Text = why; LoginView.Visibility = Visibility.Visible; HomeView.Visibility = Visibility.Collapsed; (UserBox.Text == "" ? (UIElement)UserBox : PassBox).Focus(); }
    private void ShowHome() { LoginView.Visibility = Visibility.Collapsed; HomeView.Visibility = Visibility.Visible; Refresh(); }

    private async void Login(object s, RoutedEventArgs e)
    {
        if (UserBox.Text.Trim() == "" || PassBox.Password == "") { LoginNote.Text = "Type your username and password"; return; }
        LoginButton.IsEnabled = false; LoginNote.Text = "";
        try { await desk.Switch.Login(UserBox.Text.Trim(), PassBox.Password); Store.Settings.User = UserBox.Text.Trim(); Store.Token = desk.Switch.Token; PassBox.Clear(); Store.AutoStart(Store.Settings.AutoStart); desk.Start(); ShowHome(); }
        catch (SwitchError x) { LoginNote.Text = x.Message; }
        catch { LoginNote.Text = "No connection to the company switch. Check the internet on this PC."; }
        LoginButton.IsEnabled = true;
    }
    private async void SignOut(object s, RoutedEventArgs e) { EndTest(); desk.Stop(); await desk.Switch.Logout(); Store.Token = null; Settings(false); ShowLogin(""); }

    private void Refresh()
    {
        Me.Text = desk.Me?.Name ?? Store.Settings.User; MyLine.Text = desk.Me == null ? "" : desk.Me.Number != null ? $"{Kondaas.Desk.Text.Phone(desk.Me.Number)}  ·  extension {desk.Me.Extension}" : $"Extension {desk.Me.Extension}";
        var sip = desk.Me?.Sip != null; Status.Text = desk.Online ? "Ready for calls" : desk.Trouble; Dot.Fill = (Brush)FindResource(desk.Online ? !sip || desk.Phone.Registered ? "Accent" : "Warn" : "Bad");
        How.Text = !desk.Online ? "Trying again by itself" : !sip ? "Shows who is calling. Answer in the Vonage app or on your mobile." : desk.Phone.Registered ? "Answer here with your headset" : $"Headset line not connected. {desk.Phone.Problem}";
        Recent.ItemsSource = Store.Calls.ToList(); Empty.Visibility = Store.Calls.Count == 0 ? Visibility.Visible : Visibility.Collapsed; Recent.Visibility = Store.Calls.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
    }
    private void CopyNumber(object s, System.Windows.Input.MouseButtonEventArgs e) { if (Recent.SelectedItem is Received { Number: { } n }) try { System.Windows.Clipboard.SetText(n); } catch { /* another program holds the clipboard */ } }

    private void ToggleSettings(object s, RoutedEventArgs e) => Settings(SettingsView.Visibility != Visibility.Visible);
    private void Settings(bool open)
    {
        SettingsView.Visibility = open ? Visibility.Visible : Visibility.Collapsed; RecentView.Visibility = open ? Visibility.Collapsed : Visibility.Visible; SettingsButton.Content = open ? "Back" : "Settings"; if (!open) { EndTest(); return; }
        filling = true; var o = Store.Settings; Fill(MicBox, Devices.Mics(), o.Mic); Fill(SpeakerBox, Devices.Speakers(), o.Speaker); Fill(RingerBox, Devices.Speakers(), o.Ringer); Volume.Value = o.Volume; NoiseBox.IsChecked = o.Noise; StartBox.IsChecked = o.AutoStart; filling = false; TestNote.Text = "";
    }
    private static void Fill(System.Windows.Controls.ComboBox b, List<string> all, string now) { b.ItemsSource = all; b.SelectedIndex = Math.Max(0, all.IndexOf(now)); }
    private void Keep()
    {
        if (filling) return; var o = Store.Settings; o.Mic = MicBox.SelectedItem as string ?? ""; o.Speaker = SpeakerBox.SelectedItem as string ?? ""; o.Ringer = RingerBox.SelectedItem as string ?? ""; o.Volume = Volume.Value; o.Noise = NoiseBox.IsChecked == true;
        if (o.AutoStart != (StartBox.IsChecked == true)) { o.AutoStart = StartBox.IsChecked == true; Store.AutoStart(o.AutoStart); } Store.Save();
    }

    // ---------- headset test: talk 5 seconds, then hear it as the customer would ----------
    private CallAudio? test; private Headset? testSet; private DispatcherTimer? testClock;
    private void TestHeadset(object s, RoutedEventArgs e)
    {
        if (test != null) { EndTest(); return; } if (desk.Calls.Count > 0) { TestNote.Text = "Not during a call"; return; }
        var said = new List<short>(); test = new CallAudio { RemoveNoise = Store.Settings.Noise }; test.Cleaned += x => { lock (said) if (said.Count < 48000 * 5) said.AddRange(x.Select(v => (short)v)); };
        testSet = new Headset(test); if (testSet.MicMissing) { EndTest(); TestNote.Text = "No microphone found. Plug in the headset and try again."; return; }
        TestButton.Content = "Stop"; var t0 = DateTime.Now; var at = -1; testClock = new DispatcherTimer { Interval = TimeSpan.FromMilliseconds(50) };
        testClock.Tick += (_, _) =>
        {
            var t = (DateTime.Now - t0).TotalSeconds; if (test == null) return; if (testSet!.SpeakerMissing) { EndTest(); TestNote.Text = "No headphone or speaker found."; return; }
            if (t < 5) { Level.Value = test.MicLevel; TestNote.Text = $"Talk now: {5 - (int)t}"; return; }
            Level.Value = 0; TestNote.Text = "This is how the customer hears you"; if (at < 0) at = 0;
            short[] b; lock (said) { var n = Math.Min((int)((t - 5 + .15) * 48000) - at, said.Count - at); if (n <= 0 && t > 10.5) { b = []; } else b = said.Skip(at).Take(Math.Max(0, n)).ToArray(); }
            if (b.Length > 0) { at += b.Length; testSet.PlayTest(b); } else if (t > 10.5) { EndTest(); TestNote.Text = "Done. If you heard yourself clearly, the headset is ready."; }
        };
        testClock.Start();
    }
    private void EndTest() { testClock?.Stop(); testClock = null; testSet?.Dispose(); testSet = null; test = null; TestButton.Content = "Test my headset"; Level.Value = 0; }
    private async void TestRing(object s, RoutedEventArgs e) { Ringer.Start(); await Task.Delay(2800); if (!desk.Calls.Any(c => c.Rings)) Ringer.Stop(); }
}
