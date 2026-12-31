#!/usr/bin/env bash
# 启动 myrelay：优先 supervisor，其次 systemd，否则后台运行（写 logs/myrelay.pid）。
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v supervisorctl >/dev/null 2>&1 && supervisorctl status myrelay >/dev/null 2>&1; then
  supervisorctl start myrelay
elif command -v systemctl >/dev/null 2>&1 && systemctl list-unit-files 2>/dev/null | grep -q '^myrelay\.service'; then
  systemctl start myrelay
else
  mkdir -p logs
  BIN="${MYRELAY_BIN:-$(command -v myrelay || command -v bun)}"
  nohup "$BIN" run src/index.ts >> logs/runtime.log 2>&1 &
  echo $! > logs/myrelay.pid
  echo "myrelay started, pid $!（日志：logs/runtime.log；BIN=$BIN）"
fi
