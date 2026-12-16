#!/usr/bin/env bash
# 健康检查：GET /health。退出码 0 = 正常。
# 用法：./scripts/healthcheck.sh
set -euo pipefail
cd "$(dirname "$0")/.."

PORT=$(python3 -c "import json;print(json.load(open('config.json')).get('port',8787))" 2>/dev/null || echo 8787)
URL="http://127.0.0.1:$PORT/health"

if curl -sf --max-time 5 "$URL" >/dev/null; then
  echo "OK：$URL"
else
  echo "FAIL：$URL"
  exit 1
fi
