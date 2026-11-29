@echo off
chcp 65001 >nul
rem Muse Video Studio 一键启动（Windows）
rem 不自动打开默认浏览器：启动后地址会复制到剪贴板，自己粘到 Chromium 里打开。
cd /d "%~dp0"
set URL=http://127.0.0.1:8787

echo ==============================================
echo   Muse Video Studio 启动中…
echo ==============================================

where node >nul 2>nul
if errorlevel 1 (
  echo ✗ 没找到 Node.js，请先安装 Node.js 20 或更新版本：https://nodejs.org
  pause
  exit /b 1
)
where ffmpeg >nul 2>nul
if errorlevel 1 (
  echo ⚠ 没找到 FFmpeg：一键成片功能不可用。请安装 FFmpeg 并加入 PATH：https://ffmpeg.org/download.html
)
if not exist config.json copy config.example.json config.json >nul

if exist upstream\muse2api (
  echo → 检测到 upstream\muse2api，正在启动上游…
  pushd upstream\muse2api
  if not exist .env (
    copy .env.example .env >nul
    echo   已生成 upstream\muse2api\.env：把里面的 MUSE2API_KEY 填到平台右上角设置里
  )
  if not exist .venv (
    python -m venv .venv
  )
  if not exist .deps_done (
    echo → 首次运行，安装上游 Python 依赖（要等一会儿）…
    .venv\Scripts\python.exe -m pip install -r requirements.txt
    echo done> .deps_done
  )
  start "muse2api upstream" /min .venv\Scripts\python.exe -m uvicorn app:app --host 127.0.0.1 --port 18610
  popd
  echo   上游面板：http://127.0.0.1:18610/admin（账号在这里导入）
) else (
  echo ⚠ 没有 upstream\muse2api，上游需要你另外启动，或在项目目录执行：
  echo     git clone https://github.com/czg86389-hub/muse2api.git upstream\muse2api
  echo   然后重新运行本脚本，它会自动连带启动上游。
)

echo|set /p="%URL%"| clip
echo.
echo ==============================================
echo   平台地址：%URL%（已复制到剪贴板）
echo   用法：打开 Chromium（或任意浏览器），粘贴地址即可
echo   停止：运行 stop.bat，或直接关掉这个窗口
echo ==============================================
echo.
node server\index.js
pause
