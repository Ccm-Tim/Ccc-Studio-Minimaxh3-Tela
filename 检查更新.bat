@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
set "PY=%~dp0runtime\python.exe"
if not exist "%PY%" (
  echo [ERROR] runtime\python.exe not found. Please extract the full Windows release package.
  pause
  exit /b 1
)
"%PY%" -X utf8 "%~dp0tools\updater\update.py"
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" pause
endlocal & exit /b %RC%
