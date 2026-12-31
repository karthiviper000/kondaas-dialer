# Shared by the install and move scripts.
$ErrorActionPreference = 'Stop'
$task = 'Kondaas Dialer Switch'
$port = 8080
$name = 'kondaas-dialer'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
function Say($t) { Write-Host ''; Write-Host $t -ForegroundColor Cyan }
function Yes($q) { (Read-Host "$q (Y/N)") -match '^[Yy]' }
function Answers($url) {
  try { $null = Invoke-WebRequest -Uri "$url/api/me" -UseBasicParsing -TimeoutSec 15; return $true }
  catch { return [bool]($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) }  # 401 = the switch asks for a sign-in
}
function Wait-Answer($url, $times, $pause) { foreach ($i in 1..$times) { if (Answers $url) { return $true }; Start-Sleep -Seconds $pause }; return $false }
function Stop-Switch {
  Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  Start-Sleep -Seconds 1
  Get-Process -Name 'dialer-switch' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 3
}
# Starts with Windows, and looks every 5 minutes whether it is still running.
function Register-Switch($dir, $who) {
  $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument ('/c ""{0}\run-switch.cmd""' -f $dir) -WorkingDirectory $dir
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1)
  $when = @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5)))
  Register-ScheduledTask -TaskName $task -Action $action -Trigger $when -Settings $settings -Principal $who -Force | Out-Null
  Start-ScheduledTask -TaskName $task
}
$ts = Join-Path $env:ProgramFiles 'Tailscale/tailscale.exe'
function Tail-Status { & $ts status --json | Out-String | ConvertFrom-Json }
function Tail-Url { $n = (Tail-Status).Self.DNSName; if ($n) { 'https://' + $n.TrimEnd('.') } else { '' } }
# Gives this computer a name in Tailscale and waits until it is really in use.
function Tail-Name($want) {
  & $ts set --unattended "--hostname=$want"
  if ($LASTEXITCODE -ne 0) { throw 'Tailscale did not accept the name.' }
  foreach ($i in 1..15) { $u = Tail-Url; if ($u -like "https://$want.*") { return $u }; Start-Sleep -Seconds 2 }
  return (Tail-Url)
}
