#!/bin/sh
# Build the page once, then run the Rust server (it starts VieNeu itself).
set -e
cd "$(dirname "$0")"
if [ ! -f web/dist/index.html ]; then
  (cd web && npm ci && npm run build)
fi
exec cargo run --release --manifest-path server/Cargo.toml
