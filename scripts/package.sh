#!/usr/bin/env bash
set -euo pipefail

# Unified cross-platform bundler for Stoa using Longbridge NSH.
# Usage:
#   bash scripts/package.sh macos [--bundle-models]
#   bash scripts/package.sh linux
#   bash scripts/package.sh windows
#   bash scripts/package.sh ios
#   bash scripts/package.sh android
#   bash scripts/package.sh web

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

TARGET="${1:-macos}"
shift || true

case "$TARGET" in
  macos)
    exec bash scripts/package-macos.sh "$@"
    ;;
  linux)
    echo "==> Checking and testing Stoa"
    nsh check
    nsh test
    rm -rf assets/bin
    if command -v llama-server >/dev/null 2>&1; then
      mkdir -p assets/bin
      cp "$(command -v llama-server)" assets/bin/llama-server
      chmod +x assets/bin/llama-server
    fi
    echo "==> Packaging Linux app with nsh package --target linux"
    nsh package --target linux
    ;;
  windows)
    echo "==> Checking and testing Stoa"
    nsh check
    nsh test
    echo "==> Packaging Windows app with nsh package --target windows"
    nsh package --target windows
    ;;
  ios|android|web)
    echo "==> Checking and testing Stoa"
    nsh check
    nsh test
    rm -rf assets/bin
    echo "==> Packaging $TARGET app with nsh package --target $TARGET"
    nsh package --target "$TARGET"
    ;;
  *)
    echo "Unsupported target: $TARGET (expected: macos | linux | windows | ios | android | web)" >&2
    exit 1
    ;;
esac
