@echo off
title Claude Pacer
where node >nul 2>nul || (echo. & echo   Claude Pacer needs Node.js. Get it free from https://nodejs.org and try again. & echo. & pause & exit /b 1)
node "%~dp0pacer.mjs" status
pause
