#!/usr/bin/env bash
# 停止 Muse Video Studio（平台 + 连带启动的上游）
cd "$(dirname "$0")"
for f in data/server.pid data/upstream.pid; do
  if [ -f "$f" ]; then
    pid="$(cat "$f")"
    if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
      kill "$pid" 2>/dev/null && echo "已停止进程 $pid（$f）"
    fi
    rm -f "$f"
  fi
done
echo "完成。若窗口还开着，直接关掉也可以。"
