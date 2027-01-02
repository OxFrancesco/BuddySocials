#!/usr/bin/env bash
# Builds the buddysocials-cli command and puts it in ~/.local/bin (or the folder given). It runs on Node 20 or newer.
# The name is long because `buddysocials` is the desktop app.
set -euo pipefail
cd "$(dirname "$0")/.."
target="${1:-$HOME/.local/bin}"
mkdir -p "$target"
bun build cli/index.ts --target=node --outfile "$target/buddysocials-cli"
chmod +x "$target/buddysocials-cli"
echo "Installed $target/buddysocials-cli"
