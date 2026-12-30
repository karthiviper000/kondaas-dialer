@echo off
title Kondaas Dialer - put the switch on the internet
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Asking Windows for administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0go-online.ps1"
echo.
pause
