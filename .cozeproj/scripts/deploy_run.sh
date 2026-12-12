#!/bin/bash
set -Eeuo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
PROJECT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$PROJECT_DIR"

PORT="${DEPLOY_RUN_PORT:-5000}"
export PORT
export NODE_ENV=production

# `pnpm run` costs ~19s on a cold FaaS container and trips the 30s listen timeout.
NEXT_BIN="$PROJECT_DIR/node_modules/next/dist/bin/next"

start_service() {
  echo "Starting HTTP service on port ${PORT} for deploy..."
  if [ -f "$NEXT_BIN" ]; then
    exec node "$NEXT_BIN" start --hostname 0.0.0.0 --port "${PORT}"
  fi
  exec pnpm run start --port "${PORT}"
}

start_service
