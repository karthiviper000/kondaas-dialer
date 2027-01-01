using System.Windows;
using System.Windows.Media.Animation;

namespace Kondaas.Desk;

public partial class CallWindow : Window
{
    private readonly Desk desk; private readonly Call call;
    public CallWindow(Desk d, Call c)
    {
        desk = d; call = c; InitializeComponent(); SizeChanged += (_, _) => desk.Place();
        if (SystemParameters.ClientAreaAnimation) Pulse.BeginAnimation(OpacityProperty, new DoubleAnimation(1, .25, TimeSpan.FromMilliseconds(600)) { AutoReverse = true, RepeatBehavior = RepeatBehavior.Forever });
    }
    private static Visibility If(bool b) => b ? Visibility.Visible : Visibility.Collapsed;
    public void Refresh()
    {
        var number = Kondaas.Desk.Text.Phone(call.Number);
        Who.Text = call.Name ?? number; Number.Text = call.Name != null && call.Number != null ? (call.Colleague ? $"Extension {call.Number}" : number) : ""; Number.Visibility = If(Number.Text != "");
        Line.Text = call.Colleague ? "A colleague" : call.Line != null ? $"Called your number {Kondaas.Desk.Text.Phone(call.Line)}" : ""; Line.Visibility = If(Line.Text != "");
        State.Text = call.Mine ? (desk.Phone.Held ? "On hold" : call.Audio?.Muted == true ? "Talking, you are muted" : "Talking") : call.Rings ? "Incoming call" : call.Busy ? "Connecting" : "Talking on another phone";
        Note.Text = call.Note; Note.Visibility = If(call.Note != "");
        RingRow.Visibility = If(call.Rings && !call.Busy); TalkRow.Visibility = If(call.Mine); MoveRow.Visibility = If(!call.Busy); MoveRow.IsEnabled = call.Id != null;
        AnswerButton.Content = call.Sip ? "Answer" : "Answer in Vonage"; DeclineButton.Content = call.Silent ? "Silenced" : "Silence"; DeclineButton.IsEnabled = !call.Silent;
        MobileButton.Visibility = If(desk.Me?.Mobile == true); MuteButton.Content = call.Audio?.Muted == true ? "Unmute" : "Mute"; HoldButton.Content = desk.Phone.Held ? "Take back" : "Hold";
        if (call.Busy) Colleagues.Visibility = Visibility.Collapsed; Time();
    }
    public void Time() => Clock.Text = call.Talking is { } t ? Kondaas.Desk.Text.Time((int)(DateTime.Now - t).TotalSeconds) : "";
    private async void Answer(object s, RoutedEventArgs e) => await desk.Answer(call);
    private void Decline(object s, RoutedEventArgs e) => desk.Silence(call);
    private void Mute(object s, RoutedEventArgs e) => desk.Mute(call);
    private void Hold(object s, RoutedEventArgs e) => desk.Hold(call);
    private void Hangup(object s, RoutedEventArgs e) => desk.Hangup(call);
    private async void ToMobile(object s, RoutedEventArgs e) => await desk.Move(call, null);
    private void ToggleColleagues(object s, RoutedEventArgs e) { var open = Colleagues.Visibility != Visibility.Visible; Colleagues.Visibility = If(open); if (open) { Filter(s, null); Activate(); Search.Focus(); } }
    private void Filter(object s, System.Windows.Controls.TextChangedEventArgs? e) { var q = Search.Text.Trim(); People.ItemsSource = (desk.Me?.People ?? []).Where(p => p.Name.Contains(q, StringComparison.OrdinalIgnoreCase) || p.Extension.StartsWith(q)).ToList(); if (People.Items.Count > 0) People.SelectedIndex = 0; SendButton.IsEnabled = People.Items.Count > 0; }
    private async void Send(object s, RoutedEventArgs e) { if (People.SelectedItem is Person p) await desk.Move(call, p); }
}
