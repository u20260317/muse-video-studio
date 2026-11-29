@echo off
chcp 65001 >nul
rem 停止 Muse Video Studio（平台 + 连带启动的上游）
cd /d "%~dp0"
for %%P in (8787 18610) do (
  for /f "tokens=5" %%A in ('netstat -ano ^| findstr LISTENING ^| findstr :%%P') do (
    taskkill /PID %%A /F >nul 2>nul
    echo 已停止监听 %%P 端口的进程 %%A
  )
)
if exist data\server.pid del data\server.pid
if exist data\upstream.pid del data\upstream.pid
echo 完成。
pause
