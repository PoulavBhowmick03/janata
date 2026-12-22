@echo off
setlocal
rem Runs the stock sync once in a window so you can see what happens.
rem Extra words are passed on, for example:  run-now.bat --dry-run   or   run-now.bat --force

set "PY="
set "PYARGS="
for /f "delims=" %%i in ('where python 2^>nul') do if not defined PY set "PY=%%i"
if not defined PY if exist "%WINDIR%\py.exe" (
  set "PY=%WINDIR%\py.exe"
  set "PYARGS=-3.8"
)
if not defined PY (
  echo Could not find Python. Install Python 3.8.10 with "Add Python 3.8 to PATH" ticked.
  pause
  exit /b 1
)

"%PY%" %PYARGS% "%~dp0sync.py" --verbose %*
echo.
pause
