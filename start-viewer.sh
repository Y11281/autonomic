#!/usr/bin/env sh
set -eu
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
cd "$SCRIPT_DIR/Industry-Project/digital-twin-migration/viewer"
if ! command -v node >/dev/null 2>&1; then
  printf '%s\n' 'Node.js 22.6+ is required. Install Node.js and retry.' >&2
  exit 1
fi
node -e "const v=process.versions.node.split('.').map(Number);if(v[0]<22||(v[0]===22&&v[1]<6)){console.error('Node.js 22.6+ is required (current '+process.versions.node+'). serve.mjs imports .ts directly, which older Node cannot strip.');process.exit(1)}" || exit 1
if [ "${1-}" = "--static" ]; then
  printf '%s\n' '--static 已移除：静态模式曾指向不存在的 serve-public.mjs，且会绕过协议环。' >&2
  printf '%s\n' '请直接运行：node serve.mjs [--auto] [--port 4174]' >&2
  exit 2
fi
exec node serve.mjs "$@"
