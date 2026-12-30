@echo off
rem Started by Windows (task "Kondaas Dialer Switch"). Starts the switch again whenever it stops.
cd /d "%~dp0"
if not exist switch-data mkdir switch-data
:again
if exist switch-data\run.log move /y switch-data\run.log switch-data\run-previous.log >nul
"%~dp0dialer-switch.exe" > switch-data\run.log 2>&1
ping -n 11 127.0.0.1 >nul
goto again
