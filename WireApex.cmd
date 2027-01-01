@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>&1 || (echo Node.js 22.12+ required. Please install Node.js 24. & pause & exit /b 1)
node scripts\serve.mjs --open
if errorlevel 1 pause
