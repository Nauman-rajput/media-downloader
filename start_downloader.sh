#!/usr/bin/env bash
# Media Downloader - Launcher (Linux / macOS)
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

if ! command -v node >/dev/null 2>&1; then
  echo "[ERROR] Node.js 22 or newer is required. Run ./setup.sh first."
  exit 1
fi

NODE_MAJOR=$(node -e "console.log(process.versions.node.split('.')[0])")
if [ "$NODE_MAJOR" -lt 22 ]; then
  echo "[ERROR] Node.js 22 or newer is required (found $(node -v))."
  exit 1
fi

CONFIG_PATH="${DOWNLOADER_CONFIG_PATH:-}"
if [ -z "$CONFIG_PATH" ]; then
  if [ -f "$SCRIPT_DIR/config.linux.json" ]; then
    CONFIG_PATH="$SCRIPT_DIR/config.linux.json"
  else
    CONFIG_PATH="$SCRIPT_DIR/config.json"
  fi
fi

if [ ! -f "$CONFIG_PATH" ] && [ -f "$SCRIPT_DIR/config.example.json" ]; then
  cp "$SCRIPT_DIR/config.example.json" "$CONFIG_PATH"
fi
export DOWNLOADER_CONFIG_PATH="$CONFIG_PATH"

exec node "$SCRIPT_DIR/server.js" "$@"
