#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$ROOT_DIR/backend"
PLUGIN_DIR="$ROOT_DIR/baguette-plugin"

HOST="${IOS_H5_DEVTOOLS_HOST:-127.0.0.1}"
PORT="${IOS_H5_DEVTOOLS_PORT:-9333}"

echo "============================================================"
echo "  iOS H5 DevTools Workbench : http://${HOST}:${PORT}"
echo "  Baguette Plugin Command   : baguette serve --plugin-dir ${PLUGIN_DIR}"
echo "============================================================"

cd "$BACKEND_DIR"
exec "$BACKEND_DIR/.venv/bin/python" -m app.main --host "$HOST" --port "$PORT" "$@"
