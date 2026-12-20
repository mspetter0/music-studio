#!/usr/bin/env bash
# STUDIO 4 unit tests: bundle with esbuild (pure TS, no DOM) and run in Node.
set -euo pipefail
cd "$(dirname "$0")/.."
NODE_DIR="${NODE_DIR:-/workspace/tools/node/node-v20.18.0-linux-x64/bin}"
export PATH="$NODE_DIR:$PATH"
mkdir -p test/.unit-build
./node_modules/.bin/esbuild test/unit/run.ts --bundle --format=esm --platform=node --target=node20 \
  --outfile=test/.unit-build/run.mjs --log-level=warning
node test/.unit-build/run.mjs
