#!/usr/bin/env bash
# Build the zip to upload at https://extensions.gnome.org/upload/ (or to install with
# `gnome-extensions install`). Run test.js first so that a broken build is not packed.
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OUT_DIR="$PROJECT_DIR/dist"

gjs -m "$PROJECT_DIR/test.js"

mkdir -p "$OUT_DIR"
# extension.js, metadata.json, stylesheet.css and schemas/ are included by default.
gnome-extensions pack "$PROJECT_DIR/extension" \
    --extra-source=tfl.js \
    --force \
    --out-dir="$OUT_DIR"

echo "Built:"
ls -1 "$OUT_DIR"/*.zip
unzip -l "$OUT_DIR"/*.shell-extension.zip
