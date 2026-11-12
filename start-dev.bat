@echo off
setlocal
cd /d "%~dp0"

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
echo MediaMaster API:    http://127.0.0.1:8787
echo MediaMaster client: http://localhost:5173
echo Close this window to stop both.
echo.

start "" cmd /c "timeout /t 5 /nobreak >nul & start http://localhost:5173"
call npm run dev
if errorlevel 1 pause
endlocal
