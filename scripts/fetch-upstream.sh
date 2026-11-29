#!/bin/sh
# 拉取 muse2api 引擎到 upstream/muse2api（桌面一体化打包与 start 脚本需要）
set -e
cd "$(dirname "$0")/.."
mkdir -p upstream
if [ -d upstream/muse2api/.git ]; then
  git -C upstream/muse2api pull --ff-only
else
  rm -rf upstream/muse2api
  git clone https://github.com/czg86389-hub/muse2api.git upstream/muse2api
fi
echo "upstream/muse2api 就绪"
