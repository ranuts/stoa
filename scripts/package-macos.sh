#!/usr/bin/env bash
set -euo pipefail

# Standard Edition macOS bundler for Stoa:
# Embeds llama-server (+ dynamic libraries) inside assets/bin/ so `nsh package`
# produces a self-contained Stoa.app (~60 MB) with zero Homebrew dependency.
# Pass --bundle-models to also copy cached GGUF weights (~16 GB offline edition).

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR"

BUNDLE_MODELS=false
for arg in "$@"; do
  if [[ "$arg" == "--bundle-models" ]]; then
    BUNDLE_MODELS=true
  fi
done

LLAMA_BIN="${LLAMA_SERVER_BIN:-$(command -v llama-server || echo /opt/homebrew/bin/llama-server)}"
if [[ ! -x "$LLAMA_BIN" ]]; then
  echo "Error: llama-server not found at $LLAMA_BIN (install via 'brew install llama.cpp' or set LLAMA_SERVER_BIN)." >&2
  exit 1
fi

echo "==> Checking and testing Stoa"
nsh check
nsh test

echo "==> Staging llama-server into assets/bin/"
rm -rf assets/bin
mkdir -p assets/bin
cp "$LLAMA_BIN" assets/bin/llama-server
chmod +x assets/bin/llama-server

# Copy any Homebrew-linked dylibs next to llama-server and rewrite rpaths so
# the bundled binary runs on Macs without Homebrew installed.
while IFS= read -r dep; do
  base="$(basename "$dep")"
  if [[ -f "$dep" && ! -f "assets/bin/$base" ]]; then
    cp "$dep" "assets/bin/$base"
    chmod +w "assets/bin/$base"
  fi
  install_name_tool -change "$dep" "@loader_path/$base" assets/bin/llama-server 2>/dev/null || true
done < <(otool -L assets/bin/llama-server | awk '/\/opt\/homebrew\/|\/usr\/local\// {print $1}')

for dylib in assets/bin/*.dylib; do
  [[ -f "$dylib" ]] || continue
  while IFS= read -r dep; do
    base="$(basename "$dep")"
    if [[ -f "$dep" && ! -f "assets/bin/$base" ]]; then
      cp "$dep" "assets/bin/$base"
      chmod +w "assets/bin/$base"
    fi
    install_name_tool -change "$dep" "@loader_path/$base" "$dylib" 2>/dev/null || true
  done < <(otool -L "$dylib" | awk '/\/opt\/homebrew\/|\/usr\/local\// {print $1}')
done

echo "==> Packaging Stoa.app with nsh package --target macos"
nsh package --target macos --sign "${STOA_SIGN_ID:--}"

if [[ "$BUNDLE_MODELS" == true ]]; then
  APP_BUNDLE="$(find .nsh dist -maxdepth 3 -name "*.app" 2>/dev/null | head -n 1 || true)"
  if [[ -n "$APP_BUNDLE" ]]; then
    mkdir -p "$APP_BUNDLE/Contents/Resources/models"
    echo "==> Copying cached GGUF models into $APP_BUNDLE/Contents/Resources/models/"
    find "$HOME/.cache/huggingface/hub" -name "*Q6_K*.gguf" -o -name "*Q4_K_M*.gguf" -o -name "*mmproj*.gguf" 2>/dev/null | while IFS= read -r f; do
      cp -L "$f" "$APP_BUNDLE/Contents/Resources/models/"
    done
  fi
fi

echo "==> Done! Packaged macOS app is ready."
