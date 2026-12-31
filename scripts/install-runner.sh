#!/usr/bin/env bash
# 安装名为 myrelay 的运行时链接（symlink -> bun），进程名显示 myrelay 而不是 bun。
# Linux/macOS 通用。用法：./scripts/install-runner.sh
# 可用环境变量：BIN_DIR（默认 /usr/local/bin）、MYRELAY_BIN_NAME（默认 myrelay）、BUN_BIN
set -euo pipefail

BIN_DIR="${BIN_DIR:-/usr/local/bin}"
NAME="${MYRELAY_BIN_NAME:-myrelay}"
BUN_BIN="${BUN_BIN:-$(command -v bun || true)}"
if [ -z "$BUN_BIN" ]; then
  echo "找不到 bun。先安装 bun：curl -fsSL https://bun.sh/install | bash" >&2
  exit 1
fi

# 解析 symlink 链，拿到真实二进制（macOS 没有 readlink -f）
REAL="$BUN_BIN"
while [ -L "$REAL" ]; do
  DIR="$(cd -P "$(dirname "$REAL")" && pwd)"
  TARGET="$(readlink "$REAL")"
  case "$TARGET" in
    /*) REAL="$TARGET" ;;
    *) REAL="$DIR/$TARGET" ;;
  esac
done

mkdir -p "$BIN_DIR"
ln -sfn "$REAL" "$BIN_DIR/$NAME"
echo "已创建 $BIN_DIR/$NAME -> $REAL"
echo "用它启动：$BIN_DIR/$NAME run src/index.ts"
