using System.Windows;
using Forms = System.Windows.Forms;

namespace Kondaas.Desk;

public partial class App : System.Windows.Application
{
    private Mutex? one; private Forms.NotifyIcon? tray; private MainWindow? main; private Desk? desk;
    protected override void OnStartup(StartupEventArgs e)
    {
        base.OnStartup(e); one = new Mutex(true, "KondaasDesk-one", out var first); var show = new EventWaitHandle(false, EventResetMode.AutoReset, "KondaasDesk-show");
        if (!first) { show.Set(); Shutdown(); return; }
        DispatcherUnhandledException += (_, x) => { Log(x.Exception); x.Handled = true; }; TaskScheduler.UnobservedTaskException += (_, x) => { Log(x.Exception); x.SetObserved(); };
        desk = new Desk(); main = new MainWindow(desk); MainWindow = main;
        var icon = GetResourceStream(new Uri("pack://application:,,,/desk.ico")).Stream;
        tray = new Forms.NotifyIcon { Icon = new System.Drawing.Icon(icon), Text = "Kondaas Desk", Visible = true, ContextMenuStrip = new Forms.ContextMenuStrip() };
        tray.ContextMenuStrip.Items.Add("Open", null, (_, _) => Open()); tray.ContextMenuStrip.Items.Add("Exit (calls won't ring here)", null, (_, _) => Quit()); tray.MouseClick += (_, m) => { if (m.Button == Forms.MouseButtons.Left) Open(); }; tray.BalloonTipClicked += (_, _) => Open();
        desk.Missed += c => tray.ShowBalloonTip(6000, "Missed call", c.Name ?? Text.Phone(c.Number), Forms.ToolTipIcon.None);
        var t = new Thread(() => { while (show.WaitOne()) Dispatcher.BeginInvoke(Open); }) { IsBackground = true }; t.Start();
        if (!e.Args.Contains("--quiet") || Store.Token == null) Open();
    }
    private void Open() { main!.Show(); if (main.WindowState == WindowState.Minimized) main.WindowState = WindowState.Normal; main.Activate(); }
    private void Quit() { desk?.Stop(); if (tray != null) tray.Visible = false; Shutdown(); }
    private static void Log(Exception? e) { try { System.IO.Directory.CreateDirectory(Store.Dir); System.IO.File.AppendAllText(System.IO.Path.Combine(Store.Dir, "errors.txt"), $"{DateTime.Now:s} {e}\n"); } catch { /* nowhere to write */ } }
}
