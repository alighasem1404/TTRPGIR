@echo off
setlocal
cd /d "%~dp0"
echo Bookmaker AI - Git workspace setup
powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "%~dp0scripts\setup-bookmaker-ai.ps1" %*
if errorlevel 1 echo Setup stopped. Review the message above, then retry this command.
pause
