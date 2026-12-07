@echo off
setlocal
chcp 65001 >nul
title FileScope - Real-time Disk File Monitor
cd /d "%~dp0"

rem ---- Locate a Node.js runtime (portable copy first) ----
set "NODE="
if exist "%~dp0runtime\node.exe" set "NODE=%~dp0runtime\node.exe"

if not defined NODE for %%P in ("%ProgramFiles%\nodejs\node.exe" "%ProgramFiles(x86)%\nodejs\node.exe" "%LOCALAPPDATA%\Programs\nodejs\node.exe") do (
  if not defined NODE if exist %%P set "NODE=%%~P"
)

if not defined NODE (
  where node >nul 2>nul
  if not errorlevel 1 set "NODE=node"
)

if not defined NODE (
  echo.
  echo   [ERROR] Node.js runtime was not found.
  echo   Keep the "runtime" folder next to this file, or install Node.js 18+.
  echo   https://nodejs.org
  echo.
  pause
  exit /b 1
)

set "UV_THREADPOOL_SIZE=64"
set "FILE_SCOPE_PORT=4780"

echo.
echo   Starting FileScope...
echo   The browser will open automatically. Close this window to stop.
echo.

"%NODE%" "%~dp0server.js" --open

if errorlevel 1 (
  echo.
  echo   FileScope stopped with an error.
  pause
)
