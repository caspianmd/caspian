@echo off
rem Installed with the Caspian desktop app: runs its bundled caspian CLI on the app's own
rem runtime, so no separate Node.js is needed. This folder (resources\bin) is two levels
rem below Caspian.exe.
setlocal
set "ELECTRON_RUN_AS_NODE=1"
"%~dp0..\..\Caspian.exe" "%~dp0..\cli\dist\src\cli.js" %*
