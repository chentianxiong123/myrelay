#!/usr/bin/env bash
# 启动 myrelay。优先用 supervisor（服务已注册时），否则直接 bun 后台跑。
# 用法：./scripts/start.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if command -v supervisorctl >/dev/null 2>&1 && supervisorctl status myrelay >/dev/null 2>&1; then
  supervisorctl start myrelay
else
  mkdir -p logs
  nohup bun run src/index.ts >> logs/runtime.log 2>&1 &
  echo "myrelay started, pid $!（日志：logs/runtime.log）"
fi
