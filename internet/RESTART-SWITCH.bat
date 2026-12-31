@echo off
title Kondaas Dialer - restart or stop the switch
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
choice /c RSC /n /m "Press R to restart the switch, S to stop it, C to cancel: "
if errorlevel 3 exit /b
if errorlevel 2 goto stop
schtasks /change /tn "Kondaas Dialer Switch" /enable >nul 2>&1
schtasks /end /tn "Kondaas Dialer Switch" >nul 2>&1
taskkill /f /im dialer-switch.exe >nul 2>&1
ping -n 3 127.0.0.1 >nul
schtasks /run /tn "Kondaas Dialer Switch"
echo The switch is restarted.
pause
exit /b
:stop
schtasks /change /tn "Kondaas Dialer Switch" /disable >nul 2>&1
schtasks /end /tn "Kondaas Dialer Switch" >nul 2>&1
taskkill /f /im dialer-switch.exe >nul 2>&1
echo The switch is stopped. It stays off until you press R here.
pause
