@echo off
setlocal enabledelayedexpansion
title R6 Anim Studio - Launcher
powershell -NoProfile -Command "try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', 5173); $c.Close(); exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
    echo R6 Anim Studio ya esta corriendo. Abriendo navegador...
    start "" "http://localhost:5173"
    exit /b 0
)

echo Iniciando R6 Anim Studio (Vite + Daemon)...
start "R6 Anim Studio" cmd /k "cd /d ""%~dp0"" && npm run dev"

for /L %%i in (1,1,20) do (
    powershell -NoProfile -Command "Start-Sleep -Seconds 1; try { $c = New-Object Net.Sockets.TcpClient('127.0.0.1', 5173); $c.Close(); exit 0 } catch { exit 1 }"
    if !errorlevel!==0 (
        start "" "http://localhost:5173"
        exit /b 0
    )
)

start "" "http://localhost:5173"
exit /b 0
