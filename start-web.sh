#!/usr/bin/env bash
# Muse Video Studio —— 纯 Web 模式（只启动平台服务，不打开桌面端）
# 启动后用浏览器打开 http://127.0.0.1:8787 即可使用全功能 Web 界面。
set -u
cd "$(dirname "$0")"
export MVS_DATA_DIR="${MVS_DATA_DIR:-$(pwd)/data}"
echo "Muse Video Studio（Web 模式）启动中…"
echo "浏览器打开：http://127.0.0.1:8787"
node server/index.js
