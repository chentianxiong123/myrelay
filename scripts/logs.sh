#!/usr/bin/env bash
# 查看日志。用法：./scripts/logs.sh [requests|system|errors|runtime] [行数]
set -euo pipefail
cd "$(dirname "$0")/.."

F="${1:-system}"
N="${2:-100}"

case "$F" in
  requests) f="logs/requests.log" ;;
  system)   f="logs/system.log" ;;
  errors)   f="logs/errors.log" ;;
  runtime)  f="logs/runtime.log" ;;
  *) echo "未知日志类型：$F（可选 requests / system / errors / runtime）"; exit 1 ;;
esac

if [ -f "$f" ]; then
  tail -n "$N" "$f"
else
  echo "无日志文件：$f"
fi
