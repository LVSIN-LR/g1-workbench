@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
set "WB_NODE=node.exe"
where.exe node.exe >nul 2>&1
if not errorlevel 1 goto check_files
set "WB_NODE=%ProgramFiles%\nodejs\node.exe"
if exist "%WB_NODE%" goto check_files
echo [ERROR] Node.js was not found. Install Node.js, then reopen this launcher.
goto failure

:check_files
if not exist "node_modules\" goto missing_dependencies
if not exist "dist\index.html" goto missing_build
"%WB_NODE%" "scripts\lifecycle.mjs" start --open
if errorlevel 1 goto failure
exit /b 0

:missing_dependencies
echo [ERROR] Dependencies are missing. Run npm ci in this folder.
goto failure

:missing_build
echo [ERROR] The app is not built. Run npm run build in this folder.
goto failure

:failure
echo Workbench was not started. See the message above and runtime\server.log.
pause
exit /b 1
