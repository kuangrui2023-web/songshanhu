@echo off
chcp 65001 >nul
setlocal
cd /d "%~dp0"
title Revisit Data Helper

where node >nul 2>nul
if errorlevel 1 goto nonode
if not exist ".env.local" goto noenv
if not exist "scripts\revisit-worker.mjs" goto noscript

node "scripts\revisit-worker.mjs" %*
if errorlevel 1 goto failed
exit /b 0

:nonode
echo.
echo [ERROR] Node.js was not found. Please install Node.js and try again.
echo.
pause
exit /b 1

:noenv
echo.
echo [ERROR] .env.local is missing in this folder.
echo.
pause
exit /b 1

:noscript
echo.
echo [ERROR] scripts\revisit-worker.mjs is missing.
echo.
pause
exit /b 1

:failed
echo.
echo [ERROR] The helper exited with an error. Please send the text above for help.
echo.
pause
exit /b 1
