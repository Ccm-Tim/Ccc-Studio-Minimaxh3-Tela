@echo off
chcp 65001 >nul
REM Recreate Ccc Studio shortcuts (project root + Desktop), using the shared
REM PowerShell builder. The shortcuts do not rely on legacy .bat/.vbs launchers.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0make_shortcuts.ps1"
if errorlevel 1 (
    echo.
    echo Failed to create shortcuts.
    pause
    exit /b 1
)
echo.
echo Done: Ccc Studio.lnk and 旧WebUI.lnk created in the project root and on the Desktop.
pause
