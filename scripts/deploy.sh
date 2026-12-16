#!/usr/bin/env bash
# 部署：拉最新代码 + 装依赖 + 构建 + 重启。
# 用法：./scripts/deploy.sh
set -euo pipefail
cd "$(dirname "$0")/.."

echo "== 拉取最新代码 =="
git pull --ff-only origin main

echo "== 安装依赖 =="
bun install

echo "== 构建 =="
./scripts/build.sh

echo "== 重启 =="
./scripts/restart.sh

echo "部署完成：$(git log --oneline -1)"
