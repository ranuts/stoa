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
    echo "==> Packaging Linux app with nsh package --target linux"
    nsh package --target linux

    OUT_DIR=".nsh/out"
    if command -v llama-server >/dev/null 2>&1; then
      LLAMA_BIN="$(command -v llama-server)"
      BIN_DIR="$OUT_DIR/bin"
      mkdir -p "$BIN_DIR"
      echo "==> Embedding llama-server and shared libraries into $BIN_DIR"
      cp -L "$LLAMA_BIN" "$BIN_DIR/llama-server"
      chmod 755 "$BIN_DIR/llama-server"
      ldd "$LLAMA_BIN" 2>/dev/null | awk '/=> \// {print $3}' | grep -E 'lib(llama|ggml|mtmd)' | while IFS= read -r lib; do
        [[ -f "$lib" ]] || continue
        cp -L "$lib" "$BIN_DIR/$(basename "$lib")"
      done
      if command -v patchelf >/dev/null 2>&1; then
        patchelf --set-rpath '$ORIGIN' "$BIN_DIR/llama-server" 2>/dev/null || true
      fi
    else
      echo "==> llama-server not on PATH; packaged Linux shell (install llama.cpp or connect to remote/cloud server)"
    fi

    if [[ -d "$OUT_DIR" ]]; then
      TAR_PATH="$OUT_DIR/Stoa-linux-x64.tar.gz"
      TMP_TAR="/tmp/Stoa-linux-x64.tar.gz"
      rm -f "$TAR_PATH" "$TMP_TAR"
      tar -czf "$TMP_TAR" -C "$OUT_DIR" .
      mv "$TMP_TAR" "$TAR_PATH"
      echo "==> Ready: $TAR_PATH"
    fi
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
