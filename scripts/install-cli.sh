#!/usr/bin/env bash
# Builds the buddysocials command and puts it in ~/.local/bin (or the folder given). It runs on Node 20 or newer.
set -euo pipefail
cd "$(dirname "$0")/.."
target="${1:-$HOME/.local/bin}"
mkdir -p "$target"
bun build cli/index.ts --target=node --outfile "$target/buddysocials"
chmod +x "$target/buddysocials"
echo "Installed $target/buddysocials"
