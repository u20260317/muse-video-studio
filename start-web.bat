@echo off
chcp 65001 >nul
rem Muse Video Studio —— 纯 Web 模式（只启动平台服务，不打开桌面端）
cd /d %~dp0
if "%MVS_DATA_DIR%"=="" set "MVS_DATA_DIR=%~dp0data"
echo Muse Video Studio (Web mode) starting...
echo Open in browser: http://127.0.0.1:8787
node server\index.js
pause
