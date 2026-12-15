@echo off
setlocal
tasklist /FI "IMAGENAME eq Gemini.exe" /NH | findstr /I "Gemini.exe" >nul
if not errorlevel 1 (
 echo Please quit Gemini from the system tray first.
 pause
 exit /b 1
)
if not defined GEMINI_PROXY (
 echo Set GEMINI_PROXY to your local proxy URL first.
 exit /b 2
)
set "HTTPS_PROXY=%GEMINI_PROXY%"
set "HTTP_PROXY=%HTTPS_PROXY%"
set "ALL_PROXY=%HTTPS_PROXY%"
set "NO_PROXY=localhost,127.0.0.1,::1"
start "" "%LOCALAPPDATA%\Google\Gemini\Gemini.exe"
