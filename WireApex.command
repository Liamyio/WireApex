#!/bin/zsh
cd -- "$(dirname -- "$0")" || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if ! command -v node >/dev/null; then
  echo "需要 Node.js 22.12 或更高版本，建议使用 Node.js 24。"
  exit 1
fi
exec node scripts/serve.mjs --open
