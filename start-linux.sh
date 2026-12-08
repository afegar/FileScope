#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if ! command -v node >/dev/null 2>&1; then
  echo "FileScope 需要 Node.js 20 或更高版本。"
  echo "请先安装 Node.js，然后重新运行：./start-linux.sh"
  exit 1
fi

export FILE_SCOPE_STATE_DIR="${FILE_SCOPE_STATE_DIR:-$HOME/.filescope}"
export FILE_SCOPE_DATA_DIR="${FILE_SCOPE_DATA_DIR:-$FILE_SCOPE_STATE_DIR}"
export FILE_SCOPE_NO_OPEN="${FILE_SCOPE_NO_OPEN:-0}"

echo "FileScope Linux 模式（浏览器界面）"
echo "扫描目录：${FILE_SCOPE_DRIVES:-/}"
node server.js --open
