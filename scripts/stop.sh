#!/usr/bin/env bash
# 停止 myrelay：优先 supervisor，其次 systemd，否则按 logs/myrelay.pid 精确 kill。
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v supervisorctl >/dev/null 2>&1 && supervisorctl status myrelay >/dev/null 2>&1; then
  supervisorctl stop myrelay
elif command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q '^myrelay\.service'; then
  systemctl stop myrelay
elif [ -f logs/myrelay.pid ]; then
  PID="$(cat logs/myrelay.pid)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill "$PID"
    rm -f logs/myrelay.pid
    echo "myrelay stopped (pid $PID)"
  else
    rm -f logs/myrelay.pid
    echo "没有在跑的 myrelay"
  fi
else
  echo "没有在跑的 myrelay（找不到 logs/myrelay.pid）"
fi
