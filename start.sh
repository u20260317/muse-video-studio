#!/usr/bin/env bash
# Muse Video Studio 一键启动（macOS / Linux）
# 不自动打开浏览器：启动后把地址复制好，自己粘到 Chromium 里打开。
set -u
cd "$(dirname "$0")"
ROOT="$(pwd)"
PORT=8787
URL="http://127.0.0.1:${PORT}"

echo "=============================================="
echo "  Muse Video Studio 启动中…"
echo "=============================================="

# 1) 环境检查
if ! command -v node >/dev/null 2>&1; then
  echo "✗ 没找到 Node.js，请先安装 Node.js 20 或更新版本：https://nodejs.org"
  exit 1
fi
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "✗ Node.js 版本太低（当前 $(node -v)），需要 20+"
  exit 1
fi
if ! command -v ffmpeg >/dev/null 2>&1; then
  echo "⚠ 没找到 FFmpeg：一键成片功能不可用。安装：macOS 用 brew install ffmpeg；Ubuntu 用 sudo apt install ffmpeg"
fi
[ -f config.json ] || cp config.example.json config.json

# 2) 可选：连带启动上游 muse2api（如果已放到 upstream/muse2api）
if [ -d upstream/muse2api ]; then
  echo "→ 检测到 upstream/muse2api，正在启动上游…"
  (
    cd upstream/muse2api
    if [ ! -f .env ]; then
      KEY="m2a_studio_$(head -c 12 /dev/urandom | od -An -tx1 | tr -d ' \n')"
      if [ -f .env.example ]; then
        sed "s|^MUSE2API_KEY=.*|MUSE2API_KEY=$KEY|" .env.example > .env
        grep -q "^MUSE2API_KEY=" .env || echo "MUSE2API_KEY=$KEY" >> .env
      else
        echo "MUSE2API_KEY=$KEY" > .env
      fi
      echo "  已生成上游 Key（填到平台右上角 ⚙ 设置里）：$KEY"
    fi
    PY=python3; command -v python3 >/dev/null 2>&1 || PY=python
    [ -d .venv ] || $PY -m venv .venv
    # shellcheck disable=SC1091
    . .venv/bin/activate
    if [ ! -f .deps_done ]; then
      echo "→ 首次运行，安装上游 Python 依赖（要等一会儿）…"
      pip install -q -r requirements.txt && touch .deps_done
    fi
    nohup python -m uvicorn app:app --host 127.0.0.1 --port 18610 > "$ROOT/data/upstream.log" 2>&1 &
    echo $! > "$ROOT/data/upstream.pid"
  )
  echo "  上游面板：http://127.0.0.1:18610/admin（账号在这里导入）"
else
  echo "⚠ 没有 upstream/muse2api，上游需要你另外启动，或执行："
  echo "    git clone https://github.com/czg86389-hub/muse2api.git upstream/muse2api"
  echo "  然后重新运行本脚本，它会自动连带启动上游。"
fi

# 3) 把平台地址复制到剪贴板（能复制就复制，不能就手动抄）
if command -v pbcopy >/dev/null 2>&1; then printf '%s' "$URL" | pbcopy && echo "✓ 平台地址已复制到剪贴板"
elif command -v xclip >/dev/null 2>&1; then printf '%s' "$URL" | xclip -selection clipboard && echo "✓ 平台地址已复制到剪贴板"
elif command -v xsel >/dev/null 2>&1; then printf '%s' "$URL" | xsel --clipboard --input && echo "✓ 平台地址已复制到剪贴板"
fi

echo ""
echo "=============================================="
echo "  平台地址：$URL"
echo "  用法：打开 Chromium（或任意浏览器），粘贴上面的地址"
echo "  停止：运行 ./stop.sh，或按 Ctrl+C"
echo "=============================================="
echo ""
exec node server/index.js
