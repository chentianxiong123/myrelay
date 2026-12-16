#!/usr/bin/env bash
# 构建：web 前端（web/dist）+ 后端类型检查。
# 用法：./scripts/build.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 构建 web 前端 =="
(cd web && bun run build)

echo "== 后端类型检查 =="
npx tsc --noEmit --skipLibCheck || echo "（类型检查有告警，构建未中断）"

echo "构建完成。"
