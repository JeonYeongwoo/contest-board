@echo off
cd /d "%~dp0"
title contest-board
set "NODE_EXE=node"
node -v >nul 2>&1
if errorlevel 1 set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
"%NODE_EXE%" -v >nul 2>&1
if errorlevel 1 goto nonode
"%NODE_EXE%" server.mjs %*
if errorlevel 1 pause
exit /b
:nonode
echo.
echo   Node.js (LTS) is required: https://nodejs.org
echo   Install it, then run this file again.
echo.
start "" "https://nodejs.org/ko/download"
pause
exit /b 1
