#!/bin/zsh
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
SCRIPT_DIR="${0:A:h}"
cd "$SCRIPT_DIR"

if ! command -v node >/dev/null 2>&1; then
  /usr/bin/osascript -e 'display alert "无法启动 BJUT Network" message "未找到 Node.js 22 或更高版本。" as critical'
  exit 1
fi

node bin/bjut-network.mjs web
