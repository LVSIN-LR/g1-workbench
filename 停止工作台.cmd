@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "WB_NODE=node.exe"
where.exe node.exe >nul 2>&1
if not errorlevel 1 goto stop_workbench
set "WB_NODE=%ProgramFiles%\nodejs\node.exe"
if exist "%WB_NODE%" goto stop_workbench
echo [ERROR] Node.js was not found. No process was stopped.
pause
exit /b 1

:stop_workbench
"%WB_NODE%" "scripts\lifecycle.mjs" stop
set "WB_EXIT=%ERRORLEVEL%"
pause
exit /b %WB_EXIT%
