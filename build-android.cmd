@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-android.ps1" -Lint
if errorlevel 1 echo Android build failed. Review the errors above.
pause
