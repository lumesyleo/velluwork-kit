@echo off
rem ===========================================================================
rem  Double-click launcher template for a velluwork-kit app (Windows).
rem  Copy next to app.py.
rem
rem  Put this in place BEFORE shipping anything users will double-click:
rem  a bare "python app.py" dies in under a second when the default
rem  interpreter is missing a dependency, cmd closes the window with it, and
rem  all the user sees is a window flashing past ("yi shan er guo").
rem
rem  Order of preference: .venv > python on PATH > py -3 > build .venv with uv.
rem  Any non-zero exit stops and waits, so the traceback stays readable.
rem
rem  Tune the three settings below:
rem    APP    entry point
rem    REQ    requirements file (skip the uv install step if it does not exist)
rem    PROBE  what "a usable interpreter" means. Keep at least "import sys" --
rem           that alone already filters out the Microsoft Store stub, which
rem           fails every import and returns 9009. Name your heavy deps too,
rem           e.g.  set "PROBE=import PIL, httpx"
rem
rem  ASCII only, on purpose: cmd.exe reads .bat with the OEM code page, so
rem  UTF-8 non-ASCII here shows up as mojibake. Let the app print those.
rem ===========================================================================
setlocal EnableExtensions
cd /d "%~dp0"
title My Studio App

set "APP=app.py"
set "REQ=requirements.txt"
set "PROBE=import sys"

set "PY="
set "PYARG="

rem ---- 1. project virtual env ----------------------------------------------
if exist "%~dp0.venv\Scripts\python.exe" (
    "%~dp0.venv\Scripts\python.exe" -c "%PROBE%" >nul 2>&1
    if not errorlevel 1 set PY="%~dp0.venv\Scripts\python.exe"
)
if defined PY goto run

rem ---- 2. python on PATH (the Store stub fails the probe) -----------------
python -c "%PROBE%" >nul 2>&1
if not errorlevel 1 (
    set PY=python
    goto run
)

rem ---- 3. the py launcher -------------------------------------------------
py -3 -c "%PROBE%" >nul 2>&1
if not errorlevel 1 (
    set PY=py
    set "PYARG=-3"
    goto run
)

rem ---- 4. build .venv with uv ---------------------------------------------
where uv >nul 2>&1
if errorlevel 1 goto missing

echo.
echo   [i] Preparing .venv (first run only, needs network)...
echo.
if exist "%~dp0.venv\Scripts\python.exe" goto uvinstall
uv venv .venv
if errorlevel 1 goto bootfail

:uvinstall
if exist "%~dp0%REQ%" (
    uv pip install --python "%~dp0.venv\Scripts\python.exe" -r "%REQ%"
    if errorlevel 1 goto bootfail
)
"%~dp0.venv\Scripts\python.exe" -c "%PROBE%" >nul 2>&1
if errorlevel 1 goto bootfail
set PY="%~dp0.venv\Scripts\python.exe"
goto run

:bootfail
echo.
echo   [x] Could not prepare .venv automatically. Do it by hand:
echo           uv venv .venv
echo           uv pip install --python .venv\Scripts\python.exe -r %REQ%
echo.
pause >nul
endlocal
exit /b 9009

:missing
echo.
echo   [x] No usable Python found. Tried: .venv, python, py -3, uv
echo.
echo   Install Python 3.10+ (tick "Add python.exe to PATH") or:
echo           winget install --id=astral-sh.uv -e
echo.
pause >nul
endlocal
exit /b 9009

:run
echo.
echo   Python : %PY% %PYARG%
echo   Folder : %CD%
echo.
%PY% %PYARG% %APP% %*

set "RC=%ERRORLEVEL%"
if "%RC%"=="0" goto done
echo.
echo   [x] %APP% exited with code %RC%. Error is in the lines above.
echo       Press any key to close.
pause >nul

:done
endlocal & exit /b %RC%
