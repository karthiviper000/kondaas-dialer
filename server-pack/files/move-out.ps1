# OLD PC: stops the switch, copies its settings and data next to the installer, and frees the internet address.
param([switch]$Undo)
. (Join-Path $PSScriptRoot 'common.ps1')
$pack = Split-Path -Parent $PSScriptRoot
$data = Join-Path $pack 'my-data'
function Find-Switch {
  $places = @()
  $t = Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue
  if ($t) { $places += $t.Actions[0].WorkingDirectory }
  $places += 'D:\KondaasDialer\switch'
  foreach ($p in $places) { if ($p -and (Test-Path -LiteralPath (Join-Path $p 'dialer-switch.exe'))) { return $p } }
  $p = (Read-Host 'Where is the switch folder on this PC?').Trim('"', ' ')
  if (-not (Test-Path -LiteralPath (Join-Path $p 'dialer-switch.exe'))) { throw "There is no dialer-switch.exe in $p" }
  return $p
}
$stopped = $false
try {
  $dir = Find-Switch
  if ($Undo) {
    Write-Host "This starts the switch on this PC again ($dir)."
    Write-Host 'First stop it on the server: run RESTART-SWITCH.bat there and press S. Two switches at once would both move your calls.'
    if (-not (Yes 'Is the server stopped?')) { return }
    Enable-ScheduledTask -TaskName $task | Out-Null
    Start-ScheduledTask -TaskName $task
    if (-not (Wait-Answer "http://localhost:$port" 15 2)) { throw 'The switch did not start here.' }
    $url = Tail-Name $name
    & $ts funnel --bg $port
    if ($url -notlike "https://$name.*") { Write-Host "The address is now $url. Free the name $name on https://login.tailscale.com/admin/machines (rename or remove the server there), then run this again." -ForegroundColor Yellow; return }
    Write-Host "Running here again: $url" -ForegroundColor Green
    return
  }
  Write-Host "Switch found in $dir"
  Write-Host ''
  Write-Host 'This will:'
  Write-Host '  1. STOP the switch on this PC. Until the server is ready, company calls ring only at the desk phones,'
  Write-Host '     and the app does not work. Choose a quiet time.'
  Write-Host '  2. Copy its settings, passwords and data into the folder "my-data" next to this file'
  Write-Host '  3. Free the internet address, so the server can take it over and the phones keep working'
  Write-Host 'Nothing is deleted. UNDO-ON-OLD-PC.bat brings it back.'
  if (-not (Yes 'Go ahead?')) { return }

  Say '[1] Stopping the switch'
  Disable-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue | Out-Null
  $stopped = $true
  Stop-Switch
  if (Get-Process -Name 'dialer-switch' -ErrorAction SilentlyContinue) { throw 'The switch is still running. Close its window and run this again.' }

  Say '[2] Copying settings and data'
  if (Test-Path -LiteralPath $data) { Rename-Item -LiteralPath $data -NewName ('my-data-before-' + (Get-Date -Format 'yyyyMMdd-HHmmss')) }
  New-Item -ItemType Directory -Path $data | Out-Null
  $envFile = @((Join-Path $dir '.env'), (Join-Path (Split-Path -Parent $dir) '.env')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
  if (-not $envFile) { throw 'The settings file .env was not found.' }
  Copy-Item -LiteralPath $envFile -Destination (Join-Path $data '.env')
  $home2 = Split-Path -Parent $envFile   # the data and the key live next to the settings
  foreach ($f in 'number-key.txt', 'switch-data') {
    $from = Join-Path $home2 $f
    if (-not (Test-Path -LiteralPath $from)) { throw "$f was not found in $home2" }
    Copy-Item -LiteralPath $from -Destination $data -Recurse
  }
  foreach ($f in Get-ChildItem -LiteralPath (Join-Path $home2 'switch-data') -File -Filter 'switch.db*') {
    if ($f.Name -like '*-shm') { continue }
    $copy = Join-Path (Join-Path $data 'switch-data') $f.Name
    if ((Get-FileHash -LiteralPath $f.FullName).Hash -ne (Get-FileHash -LiteralPath $copy).Hash) { throw "$($f.Name) was not copied correctly. Run this again." }
  }
  Write-Host 'Copied and checked.'

  Say '[3] Freeing the internet address'
  if (Test-Path $ts) {
    $url = Tail-Url
    if ($url -like "https://$name.*") { [IO.File]::WriteAllText((Join-Path $data 'internet-address.txt'), $url) }
    elseif (Test-Path -LiteralPath (Join-Path $dir 'internet-address.txt')) { Copy-Item -LiteralPath (Join-Path $dir 'internet-address.txt') -Destination $data }
    & $ts funnel reset
    $now = Tail-Name "$name-old"
    if ($now -like "https://$name.*") { Write-Host "The name $name is still on this PC. Rename this PC on https://login.tailscale.com/admin/machines before you go to the server." -ForegroundColor Yellow }
    else { Write-Host "Free. This PC is now called $name-old in Tailscale." }
  } else { Write-Host 'Tailscale is not on this PC, so there is nothing to free.' }

  Write-Host ''
  Write-Host 'Ready. Now:' -ForegroundColor Green
  Write-Host "  1. Copy this whole folder to the server: $pack"
  Write-Host '  2. On the server, double-click 2-RUN-ON-SERVER.bat'
  Write-Host 'The folder my-data holds passwords. Carry it on a USB stick or an office share, not by mail or chat.'
}
catch {
  Write-Host ''; Write-Host "Stopped: $($_.Exception.Message)" -ForegroundColor Red
  if ($stopped) { Write-Host 'The switch on this PC is OFF. Run this again, or run UNDO-ON-OLD-PC.bat to start it here again.' -ForegroundColor Yellow }
}
