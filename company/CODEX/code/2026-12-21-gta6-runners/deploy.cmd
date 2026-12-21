@echo off
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0deploy.ps1"
if errorlevel 1 (
  echo Deployment incomplete. Check the error above.
  pause
  exit /b 1
)
explorer.exe "%LOCALAPPDATA%\GTA6-Runners"
