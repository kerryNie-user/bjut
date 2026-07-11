#!/bin/zsh
set -euo pipefail

export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
SCRIPT_DIR="${0:A:h}"
cd "$SCRIPT_DIR"
node bin/bjut-network.mjs login
print ""
read "?按回车键关闭..."
