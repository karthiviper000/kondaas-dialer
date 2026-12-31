@echo off
rem Run this BEFORE going back to a switch older than v4.4. Close the switch window first.
cd /d "%~dp0"
dialer-switch.exe --unlock-numbers
pause
