#!/usr/bin/env bash
# 构建：web 前端（web/dist）+ 后端类型检查。
# 用法：./scripts/build.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 构建 web 前端 =="
(cd web && bun run build)

echo "== 后端类型检查 =="
# 类型检查不过就构建失败。以前是 `|| echo "（有告警，构建未中断）"` ——
# 等于「检查了，但检查结果不影响任何东西」，部署照样往下走。
bun run typecheck

echo "构建完成。"
