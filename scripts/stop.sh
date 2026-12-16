#!/usr/bin/env bash
# 停止 myrelay。优先用 supervisor，否则按进程名 kill。
# 用法：./scripts/stop.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v supervisorctl >/dev/null 2>&1 && supervisorctl status myrelay >/dev/null 2>&1; then
  supervisorctl stop myrelay
else
  if pkill -f "bun run src/index.ts"; then
    echo "myrelay stopped"
  else
    echo "没有在跑的 myrelay"
  fi
fi
