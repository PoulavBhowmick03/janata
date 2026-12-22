@echo off
setlocal
rem Creates the Windows scheduled task "Janata Stock Sync".
rem It runs sync.py every 30 minutes while this Windows user is logged in.

set "PYW="
set "PYARGS="
for /f "delims=" %%i in ('where pythonw 2^>nul') do if not defined PYW set "PYW=%%i"
if not defined PYW if exist "%WINDIR%\pyw.exe" (
  set "PYW=%WINDIR%\pyw.exe"
  set "PYARGS=-3.8"
)
if not defined PYW (
  echo Could not find Python. Install Python 3.8.10 with "Add Python 3.8 to PATH" ticked, then run this again.
  pause
  exit /b 1
)

echo Using: %PYW% %PYARGS%
schtasks /Create /F /TN "Janata Stock Sync" /SC MINUTE /MO 30 /TR "\"%PYW%\" %PYARGS% \"%~dp0sync.py\""
if errorlevel 1 (
  echo.
  echo The task was NOT created. Right-click this file and choose "Run as administrator".
) else (
  echo.
  echo Done. Every 30 minutes the PC checks the drop folder and sends the stock to the bot when the export changed.
  echo Results are written to LAST-SYNC.txt in this folder.
)
pause
