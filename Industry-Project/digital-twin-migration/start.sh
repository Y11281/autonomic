#!/usr/bin/env bash
# 智能仓储数字孪生 · 启动脚本（Linux / macOS）
# 所有路径相对于本脚本所在目录解析，克隆到任意机器可直接运行。
set -e

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VIEWER="$ROOT/viewer"

echo "========================================"
echo "  智能仓储数字孪生 · 本地服务"
echo "========================================"

# 1) 检查 Node
if ! command -v node >/dev/null 2>&1; then
  echo "[错误] 未找到 Node.js，请安装 Node 20 或更高版本后重试。"
  exit 1
fi
NODE_V="$(node -v)"
MAJOR="$(echo "$NODE_V" | sed 's/^v\([0-9]*\).*/\1/')"
if [ "$MAJOR" -lt 20 ]; then
  echo "[错误] Node 版本过低：$NODE_V（需要 >= 20）"
  exit 1
fi
echo "[信息] Node $NODE_V"

# 2) 检查依赖
if [ ! -d "$VIEWER/node_modules" ]; then
  echo "[提示] 首次运行需要安装依赖：cd viewer && npm install"
  printf "现在安装吗？(y/N): "
  read -r ANS
  if [ "$ANS" = "y" ] || [ "$ANS" = "Y" ]; then
    (cd "$VIEWER" && npm install)
  else
    exit 1
  fi
fi

# 3) 端口与监听地址（环境变量可覆盖）
PORT="${DT_PORT:-4174}"
HOST="${DT_HOST:-127.0.0.1}"

echo "[信息] 监听 ${HOST}:${PORT}"
echo "[信息] 打开 http://127.0.0.1:${PORT}  (Ctrl+C 停止)"
echo

cd "$VIEWER"
exec node serve.mjs --port "$PORT" --host "$HOST"
