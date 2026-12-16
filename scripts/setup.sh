#!/usr/bin/env bash
# myrelay 首次安装：装依赖 + 生成 config.json（从 example）。
# 用法：./scripts/setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if ! command -v bun >/dev/null 2>&1; then
  echo "缺少 bun。先安装：curl -fsSL https://bun.sh/install | bash"
  exit 1
fi

echo "== 安装依赖 =="
bun install

if [ ! -f config.json ]; then
  cp config.example.json config.json
  echo "已生成 config.json（从 example）。请编辑绑定端口 / token / 各供应商密钥。"
else
  echo "config.json 已存在，跳过。"
fi

echo "下一步：./scripts/start.sh"
