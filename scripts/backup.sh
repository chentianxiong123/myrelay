#!/usr/bin/env bash
# 备份 config.json + 日志，带时间戳；只保留最近 10 份。
# 用法：./scripts/backup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

TS=$(date +%Y%m%d-%H%M%S)
mkdir -p backup

if [ -d logs ]; then
  tar czf "backup/myrelay-$TS.tgz" config.json logs/
else
  tar czf "backup/myrelay-$TS.tgz" config.json
fi
echo "已备份：backup/myrelay-$TS.tgz"

# 只保留最近 10 份
ls -1t backup/myrelay-*.tgz 2>/dev/null | tail -n +11 | xargs -r rm -f
