@echo off
chcp 65001 >nul
REM Recreate Ccc Studio shortcuts in the project root and on the Desktop.
REM Targets call runtime\pythonw.exe + launcher.pyw directly; they do not
REM depend on the legacy launchers under 旧启动器（备用）.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0make_shortcuts.ps1"
if errorlevel 1 (
    echo.
    echo 创建快捷方式失败，请查看上面的错误信息。
    pause
    exit /b 1
)
echo.
echo 完成：已在项目根目录和桌面创建 Ccc Studio.lnk 与 旧WebUI.lnk。
pause
