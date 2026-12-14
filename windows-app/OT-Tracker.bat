@echo off
chcp 65001 >nul
cd /d "%~dp0"
title ระบบบันทึกและคำนวณเงิน OT

:: Search for Microsoft Edge or Google Chrome
set "BROWSER="
if exist "%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe" (
    set "BROWSER=%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"
) else if exist "%ProgramFiles%\Microsoft\Edge\Application\msedge.exe" (
    set "BROWSER=%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"
) else if exist "%LocalAppData%\Microsoft\Edge\Application\msedge.exe" (
    set "BROWSER=%LocalAppData%\Microsoft\Edge\Application\msedge.exe"
) else if exist "%ProgramFiles%\Google\Chrome\Application\chrome.exe" (
    set "BROWSER=%ProgramFiles%\Google\Chrome\Application\chrome.exe"
) else if exist "%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe" (
    set "BROWSER=%ProgramFiles(x86)%\Google\Chrome\Application\chrome.exe"
) else if exist "%LocalAppData%\Google\Chrome\Application\chrome.exe" (
    set "BROWSER=%LocalAppData%\Google\Chrome\Application\chrome.exe"
)

:: Fixed preferred port (53123 matches Google Cloud Authorized Origin) + active port handoff
set "PORT=53123"
set "DATA_DIR=%LOCALAPPDATA%\OT_Tracker"
set "USER_DATA=%DATA_DIR%\UserData"
set "PORT_FILE=%DATA_DIR%\active_port.txt"
if not exist "%DATA_DIR%" mkdir "%DATA_DIR%"

:: Terminate any stale previous server on preferred or last active port
set "OLD_PORT="
if exist "%PORT_FILE%" (
    set /p OLD_PORT=<"%PORT_FILE%"
    del /q "%PORT_FILE%" >nul 2>&1
)
if defined OLD_PORT (
    if not "%OLD_PORT%"=="%PORT%" (
        powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-RestMethod -Uri 'http://127.0.0.1:%OLD_PORT%/__exit__' -TimeoutSec 1 } catch {}" >nul 2>&1
    )
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-RestMethod -Uri 'http://127.0.0.1:%PORT%/__exit__' -TimeoutSec 1 } catch {}" >nul 2>&1

:: Start local web server in background silently
start /b "" powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port %PORT% -DistPath "%~dp0dist" -PortFile "%PORT_FILE%"

:: Wait up to ~12 seconds for server to bind and report active listening port (without spawning extra PowerShell processes)
set "ACTUAL_PORT=%PORT%"
for /l %%i in (1,1,12) do (
    if exist "%PORT_FILE%" (
        set /p ACTUAL_PORT=<"%PORT_FILE%"
        goto :server_ready
    )
    ping -n 2 127.0.0.1 >nul 2>&1
)

:server_ready
set "APP_URL=http://127.0.0.1:%ACTUAL_PORT%/"

:: Record launch timestamp (octal-safe) to detect if Edge/Chrome immediately delegated to an existing background process
set "T_START=0"
for /f "tokens=1-3 delims=:., " %%a in ("%TIME: =0%") do (
    set /a "T_START=(1%%a-100)*3600 + (1%%b-100)*60 + (1%%c-100)"
)

if defined BROWSER (
    :: Run Edge/Chrome in Native Standalone App Window Mode (disable background mode so window exit matches process exit)
    start "" /wait "%BROWSER%" --app="%APP_URL%" --window-size=1260,860 --app-id="OT_Tracker" --user-data-dir="%USER_DATA%" --no-first-run --no-default-browser-check --disable-background-mode
) else (
    :: Fallback to default browser
    start "" "%APP_URL%"
    exit /b
)

:: Only terminate local server if the browser actually stayed open (>= 4s);
:: if it exited immediately, it handed off the window to an existing Edge process that still needs the server!
set "T_END=0"
for /f "tokens=1-3 delims=:., " %%a in ("%TIME: =0%") do (
    set /a "T_END=(1%%a-100)*3600 + (1%%b-100)*60 + (1%%c-100)"
)
set /a "T_ELAPSED=T_END-T_START"
if %T_ELAPSED% lss 0 set /a "T_ELAPSED+=86400"

if %T_ELAPSED% geq 4 (
    powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "try { Invoke-RestMethod -Uri 'http://127.0.0.1:%ACTUAL_PORT%/__exit__' -TimeoutSec 1 } catch {}" >nul 2>&1
)
exit /b
