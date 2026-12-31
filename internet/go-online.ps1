# Puts the Kondaas call switch on the internet with a fixed, free Tailscale address, and keeps it running.
# Run it with GO-ONLINE.bat. It is safe to run again.
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$task = 'Kondaas Dialer Switch'
$port = 8080
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
function Say($t) { Write-Host ''; Write-Host $t -ForegroundColor Cyan }
function Answers($url) {
  try { $null = Invoke-WebRequest -Uri "$url/api/me" -UseBasicParsing -TimeoutSec 15; return $true }
  catch { return ($_.Exception.Response -and [int]$_.Exception.Response.StatusCode -eq 401) }  # 401 = the switch asks for a sign-in
}

try {
  Write-Host 'This will:'
  Write-Host '  1. Ask for a longer admin password, if yours is under 12 characters'
  Write-Host '  2. Start the switch with Windows, restart it if it stops, and stop this PC from sleeping while plugged in'
  Write-Host '  3. Install Tailscale if needed, and ask you to sign in'
  Write-Host '  4. Make the switch and its dashboard reachable from the internet (sign-in needed)'
  if ((Read-Host 'Go ahead? (Y/N)') -notmatch '^[Yy]') { return }

  Say '[1] Admin password'
  $envFile = @("$dir\.env", "$dir\..\.env") | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $envFile) { throw "Can't find the .env settings file next to the switch." }
  $lines = [IO.File]::ReadAllLines($envFile)
  $current = ''
  foreach ($l in $lines) { if ($l -match '^\s*ADMIN_PASSWORD\s*=\s*(.*?)\s*$') { $current = $Matches[1].Trim('"', "'") } }
  if ($current.Length -ge 12) { Write-Host 'Long enough.' }
  else {
    Write-Host 'The dashboard will be reachable from anywhere, so it needs 12 or more characters. Write it down.'
    while ($true) {
      $new = Read-Host 'New admin password'
      if ($new.Length -lt 12) { Write-Host 'Too short: use 12 or more characters.'; continue }
      if ($new -match '[\s"''#]') { Write-Host 'Leave out spaces, quotes and the # sign.'; continue }
      if ((Read-Host 'Type it once more') -cne $new) { Write-Host 'They are different. Try again.'; continue }
      break
    }
    $out = @($lines | Where-Object { $_ -notmatch '^\s*ADMIN_PASSWORD\s*=' }) + ('ADMIN_PASSWORD=' + $new)
    [IO.File]::WriteAllLines($envFile, [string[]]$out)
    Write-Host 'Saved.'
  }

  Say '[2] Keeping the switch running'
  Stop-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  Get-Process -Name 'dialer-switch' -ErrorAction SilentlyContinue | Stop-Process -Force
  Start-Sleep -Seconds 2
  $action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument ('/c ""{0}\run-switch.cmd""' -f $dir) -WorkingDirectory $dir
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 99 -RestartInterval (New-TimeSpan -Minutes 1)
  $who = New-ScheduledTaskPrincipal -UserId ([Security.Principal.WindowsIdentity]::GetCurrent().Name) -LogonType S4U -RunLevel Limited
  Register-ScheduledTask -TaskName $task -Action $action -Trigger @((New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5))) -Settings $settings -Principal $who -Force | Out-Null
  Start-ScheduledTask -TaskName $task
  powercfg /change standby-timeout-ac 0
  powercfg /change hibernate-timeout-ac 0
  $ok = $false
  foreach ($i in 1..15) { Start-Sleep -Seconds 2; if (Answers "http://localhost:$port") { $ok = $true; break } }
  if (-not $ok) { throw "The switch did not start. Look in $dir\switch-data\run.log" }
  Write-Host "Running. Dashboard on this PC: http://localhost:$port"

  Say '[3] Tailscale'
  $ts = "$env:ProgramFiles\Tailscale\tailscale.exe"
  if (-not (Test-Path $ts)) {
    if (Get-Command winget -ErrorAction SilentlyContinue) { winget install --id Tailscale.Tailscale -e }
    if (-not (Test-Path $ts)) {
      Start-Process 'https://tailscale.com/download/windows'
      Read-Host 'Install Tailscale from the page that opened, then press Enter here'
    }
  }
  if (-not (Test-Path $ts)) { throw 'Tailscale is not installed yet. Install it and run this again.' }
  $st = & $ts status --json | Out-String | ConvertFrom-Json
  if ($st.BackendState -ne 'Running') {
    Write-Host 'Open the address shown below in your browser and sign in.'
    & $ts up --unattended --hostname=kondaas-dialer
    if ($LASTEXITCODE -ne 0) { throw 'Tailscale sign-in did not finish. Run this again.' }
  } else {
    & $ts set --unattended --hostname=kondaas-dialer
    if ($LASTEXITCODE -ne 0) { throw 'Tailscale did not accept the settings.' }
  }

  Say '[4] Opening the switch to the internet'
  Write-Host 'If an address appears below, open it, press Enable, and come back here.'
  & $ts funnel --bg $port
  if ($LASTEXITCODE -ne 0) { throw 'Tailscale Funnel is not on. Read the message above, then run this again.' }
  Start-Sleep -Seconds 3
  $st = & $ts status --json | Out-String | ConvertFrom-Json
  $url = 'https://' + $st.Self.DNSName.TrimEnd('.')
  [IO.File]::WriteAllText("$dir\internet-address.txt", $url)
  Write-Host 'Checking (the first time can take a minute or two)...'
  $ok = $false
  foreach ($i in 1..12) { if (Answers $url) { $ok = $true; break }; Start-Sleep -Seconds 8 }

  Write-Host ''
  Write-Host "  Internet address: $url" -ForegroundColor Green
  if ($ok) { Write-Host '  It answers from this PC.' } else { Write-Host '  It did not answer yet. A new address can take up to 10 minutes.' -ForegroundColor Yellow }
  Write-Host '  Last check: open it on a phone with Wi-Fi OFF. You should see the dashboard sign-in.'
  Write-Host ''
  Write-Host '  One more step, or the address stops working after about 6 months:' -ForegroundColor Yellow
  Write-Host '  on the page that opens, find kondaas-dialer, press the ... button and choose "Disable key expiry".'
  Start-Process 'https://login.tailscale.com/admin/machines'
}
catch { Write-Host ''; Write-Host "Stopped: $($_.Exception.Message)" -ForegroundColor Red }
