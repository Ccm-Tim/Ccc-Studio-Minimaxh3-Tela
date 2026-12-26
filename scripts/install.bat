@echo off
REM ============================================================
REM  Tela H3 Studio - runtime repair / fresh-machine installer
REM  Builds the embedded Python runtime + dependencies.
REM  Normal distribution ships with runtime\ already built, so
REM  most users never need this script. Requires internet.
REM ============================================================
setlocal
chcp 65001 >nul
set "WORKDIR=%~dp0.."
set "RUNTIME=%WORKDIR%\runtime"
set "PY=%RUNTIME%\python.exe"
set "SP=%RUNTIME%\site-packages"
set "MIRROR=-i https://pypi.tuna.tsinghua.edu.cn/simple"
set "PYURL_MAIN=https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip"
set "PYURL_MIRROR=https://mirrors.huaweicloud.com/python/3.12.10/python-3.12.10-embed-amd64.zip"
set "GETPIP=https://bootstrap.pypa.io/get-pip.py"

if exist "%PY%" (
    echo [1/3] Embedded python already present: %PY%
) else (
    echo [1/3] Downloading embedded Python 3.12.10...
    mkdir "%RUNTIME%" 2>nul
    powershell -NoProfile -Command "try { Invoke-WebRequest -Uri '%PYURL_MAIN%' -OutFile '%TEMP%\pyembed.zip' } catch { Invoke-WebRequest -Uri '%PYURL_MIRROR%' -OutFile '%TEMP%\pyembed.zip' }" || goto :fail
    powershell -NoProfile -Command "Expand-Archive -Force '%TEMP%\pyembed.zip' '%RUNTIME%'" || goto :fail
    del "%TEMP%\pyembed.zip"
)

echo [2/3] Configuring python312._pth ...
> "%RUNTIME%\python312._pth" (
    echo python312.zip
    echo .
    echo site-packages
    echo import site
)

if exist "%SP%\fastapi" (
    echo [3/3] site-packages already present, skipping dependency install.
) else (
    echo [3/3] Bootstrapping pip and installing dependencies...
    if not exist "%RUNTIME%\Lib\site-packages\pip" (
        powershell -NoProfile -Command "Invoke-WebRequest -Uri '%GETPIP%' -OutFile '%TEMP%\get-pip.py'" || goto :fail
        "%PY%" "%TEMP%\get-pip.py" --no-warn-script-location || goto :fail
        del "%TEMP%\get-pip.py"
    )
    "%PY%" -m pip install --disable-pip-version-check %MIRROR% --target "%SP%" fastapi "uvicorn[standard]" httpx python-multipart pydantic numpy || goto :fail
)

echo.
echo Runtime ready. Launch with scripts\start_webui.bat
echo.
echo NOTE: engine binaries (engine\bin\tela.exe) and ffmpeg (tools\ffmpeg) are
echo pre-bundled with the distribution; on a fresh machine also run:
echo   engine: download tela-windows-x86_64-cu134.zip from sfumato-ai/tela releases
echo   ffmpeg: download ffmpeg-release-essentials.zip from gyan.dev
goto :eof

:fail
echo INSTALL FAILED - see messages above.
pause
exit /b 1
