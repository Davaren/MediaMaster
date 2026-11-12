@echo off
setlocal
cd /d "%~dp0"
if /I "%~1"=="desktop" goto desktop

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js 20 or newer is required.
  pause
  exit /b 1
)

if not exist "node_modules\" (
  echo Installing dependencies...
  call npm install
  if errorlevel 1 (
    echo npm install failed.
    pause
    exit /b 1
  )
)

echo.
echo MediaMaster API:     http://127.0.0.1:8787
echo MediaMaster client:  http://localhost:5173
echo MediaMaster Windows: Electron window, after the client is up
echo Close this window to stop the API and web client.
echo.

start "" cmd /c "timeout /t 5 /nobreak >nul & start http://localhost:5173"
start "MediaMaster Windows" /D "%~dp0" "%ComSpec%" /c ""%~f0" desktop"
call npm run dev
if errorlevel 1 pause
endlocal
exit /b

:desktop
setlocal
cd /d "%~dp0"
set MEDIAMASTER_EXTERNAL_GATEWAY=1
set MEDIAMASTER_CLIENT_URL=http://127.0.0.1:5173
echo Waiting for the web client, then opening the Windows app...
set /a tries=0
:waitloop
set /a tries+=1
if %tries% GTR 90 (
  echo Web client did not respond on http://127.0.0.1:5173. Windows app not opened.
  pause
  exit /b 1
)
timeout /t 1 /nobreak >nul
curl.exe -fsS -o NUL http://127.0.0.1:5173
if errorlevel 1 goto waitloop
call npm run start -w @mediamaster/desktop
endlocal
exit /b 0
