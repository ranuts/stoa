#!/usr/bin/env bash
set -euo pipefail

# Unified cross-platform bundler for Stoa using Longbridge NSH.
# Windows has its own script: pwsh scripts/package-windows.ps1
# Usage:
#   bash scripts/package.sh macos [--standalone [--bundle-models]]
#   bash scripts/package.sh linux [--standalone]
#   bash scripts/package.sh ios
#   bash scripts/package.sh android

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT_DIR/apps/stoa"
cd "$APP_DIR"

TARGET="${1:-macos}"
shift || true

case "$TARGET" in
  macos)
    exec bash "$ROOT_DIR/scripts/package-macos.sh" "$@"
    ;;
  linux)
    STANDALONE=false
    SKIP_TESTS="${STOA_SKIP_TESTS:-false}"
    for arg in "$@"; do
      if [[ "$arg" == "--standalone" || "$arg" == "--bundle-llama" ]]; then
        STANDALONE=true
      elif [[ "$arg" == "--skip-tests" ]]; then
        SKIP_TESTS=true
      fi
    done
    if [[ "$SKIP_TESTS" == true || "$SKIP_TESTS" == "1" ]]; then
      echo "==> Skipping nsh test (--skip-tests); running nsh check"
      nsh check
    else
      echo "==> Checking and testing Stoa"
      nsh check
      nsh test --release
    fi
    rm -rf assets/bin
    echo "==> Packaging Linux app with nsh package --target linux"
    nsh package --target linux

    OUT_DIR=".nsh/out"
    BUNDLE_DIR="$OUT_DIR/Stoa"
    if [[ "$STANDALONE" == true ]] && command -v llama-server >/dev/null 2>&1; then
      LLAMA_BIN="$(command -v llama-server)"
      BIN_DIR="$BUNDLE_DIR/bin"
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
      echo "==> Packaged lightweight Linux shell (users install llama-server on demand via Settings -> Runtime)"
    fi

    TAR_PATH="$OUT_DIR/Stoa-linux-x64.tar.gz"
    tar -czf "$TAR_PATH" -C "$OUT_DIR" Stoa
    echo "==> Ready: $TAR_PATH"
    ;;
  android)
    echo "==> Checking and testing Stoa"
    nsh check
    nsh test --release
    rm -rf assets/bin
    echo "==> Packaging slim Android APK (arm64-v8a) with nsh package --target android --abi arm64-v8a"
    nsh package --target android --abi arm64-v8a "$@"
    ;;
  ios)
    echo "==> Checking and testing Stoa"
    nsh check
    nsh test --release
    rm -rf assets/bin
    echo "==> Packaging iOS app with nsh package --target ios"
    nsh package --target ios "$@"
    ;;
  *)
    echo "Unsupported target: $TARGET (expected: macos | linux | ios | android; for Windows run scripts/package-windows.ps1)" >&2
    exit 1
    ;;
esac
