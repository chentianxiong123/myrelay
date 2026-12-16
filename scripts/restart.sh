#!/usr/bin/env bash
# 重启 myrelay。优先用 supervisor，否则 stop + start。
# 用法：./scripts/restart.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v supervisorctl >/dev/null 2>&1 && supervisorctl status myrelay >/dev/null 2>&1; then
  supervisorctl restart myrelay
else
  ./scripts/stop.sh
  sleep 1
  ./scripts/start.sh
fi
