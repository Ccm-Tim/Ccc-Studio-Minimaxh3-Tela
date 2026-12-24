@echo off
REM Legacy project workbench fallback launcher (normal entry: Ccc Studio.lnk).
REM A console window flashes for ~1 second, then the UI opens in your browser.
setlocal
for %%I in ("%~dp0..") do set "WORKDIR=%%~fI"
set "PYW=%WORKDIR%\runtime\pythonw.exe"
if not exist "%PYW%" (
    echo runtime\pythonw.exe not found - unzip the FULL folder first.
    echo See README.md at the folder root for help.
    pause
    exit /b 1
)
cd /d "%WORKDIR%"
start "" "%PYW%" "%WORKDIR%\launcher.pyw" studio
exit
