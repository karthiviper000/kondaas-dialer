@echo off
title Kondaas Dialer - go back to the old PC
net session >nul 2>&1
if %errorlevel% neq 0 (
  echo Asking Windows for administrator rights...
  powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0files\move-out.ps1" -Undo
echo.
pause
