@echo off
REM ============================================================
REM  Tela H3 Studio - one-click launcher (embedded runtime)
REM  No Python installation, no venv, no registry changes.
REM  Just run this file. Close this window to stop the server.
REM ============================================================
setlocal
chcp 65001 >nul
set "WORKDIR=%~dp0.."
set "PY=%WORKDIR%\runtime\python.exe"

if not exist "%PY%" (
    echo [ERROR] embedded runtime not found: %PY%
    echo Run scripts\install.bat first to build the runtime.
    pause
    exit /b 1
)

REM let the backend open the browser when ready
set "TELA_STUDIO_OPEN=1"
REM pure-ASCII cwd avoids tela's non-ASCII path limitation
cd /d "%WORKDIR%"

echo [tela-studio] starting backend + engine (first weight load takes a few minutes)...
"%PY%" run_server.py

endlocal
