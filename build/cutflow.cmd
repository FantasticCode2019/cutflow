@echo off
setlocal
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\Cutflow.exe" "%~dp0cli\cli.cjs" %*
exit /b %errorlevel%
