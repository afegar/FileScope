@echo off
chcp 65001 >nul
title FileScope Updater
set "FILE_SCOPE_UPDATE_DIR=%~dp0"
echo.
echo  FileScope Updater
echo  =================
echo  This will stop the old version, download the latest and restart.
echo  Your scan history will be kept.
echo.
powershell -NoProfile -ExecutionPolicy Bypass -Command "$u='https://api.github.com/repos/afegar/FileScope/contents/build/update-filescope.ps1'; $f=Join-Path $env:TEMP 'FileScope-update.ps1'; try { Invoke-WebRequest -Uri $u -Headers @{Accept='application/vnd.github.raw';'User-Agent'='FileScope-Updater'} -OutFile $f -UseBasicParsing -TimeoutSec 60; & $f } catch { Write-Host ('Updater download failed: ' + $_.Exception.Message) -ForegroundColor Red }"
echo.
pause
