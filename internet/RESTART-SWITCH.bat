@echo off
title Kondaas Dialer - restart or stop the switch
net session >nul 2>&1
if %errorlevel% neq 0 (
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
choice /c RSC /n /m "Press R to restart the switch, S to stop it, C to cancel: "
if errorlevel 3 exit /b
set "WHAT=restarted"
if errorlevel 2 set "WHAT=stopped"
schtasks /end /tn "Kondaas Dialer Switch" >nul 2>&1
taskkill /f /im dialer-switch.exe >nul 2>&1
if "%WHAT%"=="restarted" schtasks /run /tn "Kondaas Dialer Switch"
echo The switch is %WHAT%.
if "%WHAT%"=="stopped" echo It starts again when this PC restarts, or when you press R here.
pause
