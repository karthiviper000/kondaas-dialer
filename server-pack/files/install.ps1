# SERVER: installs the call switch, starts it with Windows and takes over the internet address.
# Safe to run again: to finish after a problem, or to put in a newer version from a newer pack.
param([string]$Root = 'C:\KondaasDialer')
. (Join-Path $PSScriptRoot 'common.ps1')
$pack = Split-Path -Parent $PSScriptRoot
$data = Join-Path $pack 'my-data'
$dir = Join-Path $Root 'switch'
$db = Join-Path (Join-Path $dir 'switch-data') 'switch.db'
function Newest($folder) { (Get-ChildItem -LiteralPath (Join-Path $folder 'switch-data') -File -Filter 'switch.db*' | Where-Object { $_.Name -notlike '*-shm' } | Sort-Object LastWriteTime | Select-Object -Last 1).LastWriteTime }

# A real try: also catches ports that Windows itself keeps reserved.
function Port-Free($p) {
  $l = New-Object Net.Sockets.TcpListener ([Net.IPAddress]::Any), $p
  try { $l.ExclusiveAddressUse = $true; $l.Start(); return $true } catch { return $false } finally { $l.Stop() }
}
function Port-User($p) {
  $n = ''
  $c = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1
  if ($c) { $n = (Get-Process -Id $c.OwningProcess -ErrorAction SilentlyContinue).ProcessName }
  if ($n) { $n } else { 'another program' }
}
# The port this switch used before if it is free, else the first free one. The phones never see it.
function Choose-Port($wanted) {
  if (Port-Free $wanted) { return $wanted }
  Write-Host "Port $wanted is used by $(Port-User $wanted). That program can stay as it is." -ForegroundColor Yellow
  $best = @(8090, 8095, 8181, 8787, 18080, 28080, 38080) | Where-Object { $_ -ne $wanted -and (Port-Free $_) } | Select-Object -First 1
  while ($true) {
    $a = (Read-Host "Press Enter to use port $best, or type another number").Trim()
    if (-not $a) { if ($best) { return $best }; continue }
    $n = 0
    if (-not [int]::TryParse($a, [ref]$n) -or $n -lt 1024 -or $n -gt 65535) { Write-Host 'Type a number from 1024 to 65535.'; continue }
    if (Port-Free $n) { return $n }
    Write-Host "Port $n is used by $(Port-User $n)."
  }
}

try {
  Say '[1] Checking this server'
  $os = [Environment]::OSVersion.Version
  if ($os.Major -lt 10 -or $os.Build -lt 17763) { throw 'This needs Windows Server 2019 or newer, or Windows 10 version 1809 or newer.' }
  if (-not [Environment]::Is64BitOperatingSystem) { throw 'This needs a 64-bit Windows.' }
  $moved = Test-Path -LiteralPath (Join-Path $data '.env')
  $there = Test-Path -LiteralPath $db
  if (-not $moved -and -not $there) { throw 'The folder "my-data" is missing. First run 1-RUN-ON-OLD-PC.bat on the PC where the switch runs now, then copy the whole folder here.' }
  $free = (Get-PSDrive -Name ($Root.Substring(0, 1)) -ErrorAction SilentlyContinue).Free
  if ($free -and $free -lt 5GB) { Write-Host ('Only {0:N1} GB is free on this drive. 5 GB or more is better.' -f ($free / 1GB)) -ForegroundColor Yellow }
  Stop-Switch
  $takeData = $moved
  if ($moved -and $there) {
    if ((Newest $data) -gt (Newest $dir)) { $takeData = Yes 'The switch is already on this server, but my-data is newer. Use my-data? (the data here is kept in a side folder)' } else { $takeData = $false }
  }
  Write-Host 'Fine.'

  Say "[2] Copying the program to $dir"
  New-Item -ItemType Directory -Path $dir -Force | Out-Null
  # It holds passwords and customer calls: only administrators, Windows and the switch itself may open it.
  icacls $Root /inheritance:r /grant '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-19:(OI)(CI)M' | Out-Null
  foreach ($f in 'dialer-switch.exe', 'run-switch.cmd', 'RESTART-SWITCH.bat', 'UNLOCK-NUMBERS.bat') { Copy-Item -LiteralPath (Join-Path $PSScriptRoot $f) -Destination $dir -Force; Unblock-File -LiteralPath (Join-Path $dir $f) }
  if ($takeData) {
    if ($there) { $old = Join-Path $Root ('before-' + (Get-Date -Format 'yyyyMMdd-HHmmss')); New-Item -ItemType Directory -Path $old | Out-Null; foreach ($f in '.env', 'number-key.txt', 'switch-data') { $x = Join-Path $dir $f; if (Test-Path -LiteralPath $x) { Move-Item -LiteralPath $x -Destination $old } } }
    foreach ($f in '.env', 'number-key.txt', 'switch-data', 'internet-address.txt') { $x = Join-Path $data $f; if (Test-Path -LiteralPath $x) { Copy-Item -LiteralPath $x -Destination $dir -Recurse -Force } }
    Write-Host 'Program, settings and data are in place.'
  } else { Write-Host 'Program updated. The settings and data on this server stay as they are.' }

  $envFile = Join-Path $dir '.env'
  $lines = [IO.File]::ReadAllLines($envFile); $current = ''
  foreach ($l in $lines) { if ($l -match '^\s*ADMIN_PASSWORD\s*=\s*(.*?)\s*$') { $current = $Matches[1].Trim('"', "'") } }
  if ($current.Length -lt 12) {
    Write-Host 'The dashboard is reachable from anywhere, so the admin password needs 12 or more characters. Write it down.'
    while ($true) {
      $new = Read-Host 'New admin password'
      if ($new.Length -lt 12) { Write-Host 'Too short: use 12 or more characters.'; continue }
      if ($new -match '[\s"''#]') { Write-Host 'Leave out spaces, quotes and the # sign.'; continue }
      if ((Read-Host 'Type it once more') -cne $new) { Write-Host 'They are different. Try again.'; continue }
      break
    }
    [IO.File]::WriteAllLines($envFile, [string[]](@($lines | Where-Object { $_ -notmatch '^\s*ADMIN_PASSWORD\s*=' }) + ('ADMIN_PASSWORD=' + $new)))
  }

  Say '[3] Starting the switch'
  $lines = [IO.File]::ReadAllLines($envFile); $had = 0
  foreach ($l in $lines) { if ($l -match '^\s*SWITCH_PORT\s*=\s*["'']?(\d+)') { $had = [int]$Matches[1] } }
  $port = Choose-Port $(if ($had) { $had } else { 8080 })
  if ($port -ne $had) { [IO.File]::WriteAllLines($envFile, [string[]](@($lines | Where-Object { $_ -notmatch '^\s*SWITCH_PORT\s*=' }) + "SWITCH_PORT=$port")) }
  Write-Host "Using port $port."
  powercfg /change standby-timeout-ac 0
  powercfg /change hibernate-timeout-ac 0
  # A built-in Windows account with few rights: nobody has to be signed in, and no password can expire.
  Register-Switch $dir (New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount -RunLevel Limited)
  if (-not (Wait-Answer "http://localhost:$port" 20 2)) {
    Write-Host 'Not yet. Trying with your own Windows account...'
    Stop-Switch
    $me = [Security.Principal.WindowsIdentity]::GetCurrent()
    icacls $Root /grant ('*' + $me.User.Value + ':(OI)(CI)M') | Out-Null
    Register-Switch $dir (New-ScheduledTaskPrincipal -UserId $me.Name -LogonType S4U -RunLevel Limited)
    if (-not (Wait-Answer "http://localhost:$port" 20 2)) { throw "The switch did not start. Look in $(Join-Path (Join-Path $dir 'switch-data') 'run.log')" }
  }
  Write-Host "Running. Dashboard on this server: http://localhost:$port"

  Say '[4] Internet address'
  if (-not (Test-Path $ts)) {
    Write-Host 'Getting Tailscale from tailscale.com...'
    $setup = Join-Path ([IO.Path]::GetTempPath()) 'tailscale-setup.exe'
    try {
      Invoke-WebRequest -Uri 'https://pkgs.tailscale.com/stable/tailscale-setup-latest.exe' -OutFile $setup -UseBasicParsing
      $sig = Get-AuthenticodeSignature -FilePath $setup
      if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'Tailscale') { throw 'signature' }
      Write-Host 'Follow the Tailscale setup window.'
      Start-Process -FilePath $setup -Wait
    } catch {
      Start-Process 'https://tailscale.com/download/windows'
      $null = Read-Host 'Install Tailscale from the page that opened, then press Enter here'
    }
    foreach ($i in 1..10) { if (Test-Path $ts) { break }; Start-Sleep -Seconds 2 }
  }
  if (-not (Test-Path $ts)) { throw 'Tailscale is not installed yet. The switch runs, but not on the internet. Install Tailscale and run this again.' }
  $file = Join-Path $dir 'internet-address.txt'
  $want = if (Test-Path -LiteralPath $file) { ([IO.File]::ReadAllText($file)).Trim() } else { '' }
  if ((Tail-Status).BackendState -ne 'Running') {
    Write-Host 'Open the address shown below in a browser. Sign in with the SAME Tailscale account as on the old PC.' -ForegroundColor Yellow
    & $ts up --unattended "--hostname=$name"
    if ($LASTEXITCODE -ne 0) { throw 'The Tailscale sign-in did not finish. Run this again.' }
  }
  $url = Tail-Name $name
  while ($want -and $url -ne $want) {
    Write-Host ''
    Write-Host "The phones use $want but this server got $url" -ForegroundColor Yellow
    Write-Host 'On the page that opens: check that it is the same account as on the old PC. Remove or rename every other machine called kondaas-dialer, then edit the name of this server to kondaas-dialer.'
    Start-Process 'https://login.tailscale.com/admin/machines'
    if ((Read-Host 'Press Enter to check again, or type S to stop here') -match '^[Ss]') { throw 'The switch runs on this server, but the phones cannot reach it until the name is right. Run this again to finish.' }
    $url = Tail-Name $name
  }
  Write-Host 'If an address appears below, open it, press Enable, and come back here.'
  & $ts funnel --bg $port
  if ($LASTEXITCODE -ne 0) { throw 'Tailscale Funnel is not on. Read the message above, then run this again.' }
  [IO.File]::WriteAllText($file, $url)
  Write-Host 'Checking (the first time can take a minute or two)...'
  $ok = Wait-Answer $url 15 8

  Write-Host ''
  Write-Host "  Done. $url" -ForegroundColor Green
  if ($ok) { Write-Host '  It answers from this server.' } else { Write-Host '  It did not answer yet. A new server can take up to 10 minutes.' -ForegroundColor Yellow }
  Write-Host '  Last check: open the app on a phone with Wi-Fi OFF and make a call. Nothing has to be installed again on the phones.'
  Write-Host '  On the page that opens, press the ... button beside kondaas-dialer and choose "Disable key expiry",'
  Write-Host '  or the address stops working after about 6 months.' -ForegroundColor Yellow
  Start-Process 'https://login.tailscale.com/admin/machines'
  if ($moved) {
    Write-Host ''
    Write-Host 'The folder my-data in this pack still holds your passwords. The switch no longer needs it.'
    if (Yes 'Delete my-data from this copy of the pack now?') { Remove-Item -LiteralPath $data -Recurse -Force; Write-Host 'Deleted here. Delete the copies on the USB stick and the old PC too, once the server has worked for a few days.' }
  }
}
catch { Write-Host ''; Write-Host "Stopped: $($_.Exception.Message)" -ForegroundColor Red }
