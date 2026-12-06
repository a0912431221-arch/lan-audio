@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-skills.ps1"
if errorlevel 1 echo Installation failed. Review the error above.
pause
