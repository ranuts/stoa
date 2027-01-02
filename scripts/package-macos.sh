#!/usr/bin/env bash
set -euo pipefail

# macOS bundler for Stoa:
# - Default (thin / on-demand): builds a lightweight base Stoa.app (~26 MB, ~11 MB DMG) with ZERO
#   bundled engine binaries; users install llama-server, ffmpeg, whisper-cli, and models step-by-step
#   on demand via Settings -> Runtime & Engine.
# - --standalone / --bundle-llama: embeds llama-server + @rpath dylibs + Metal/CPU plugins into Stoa.app.
# - --bundle-models: copies cached GGUF weights into Stoa.app (standalone mode).

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="$ROOT_DIR/apps/stoa"
cd "$APP_DIR"

THIN_MODE=true
BUNDLE_MODELS=false
SKIP_TESTS="${STOA_SKIP_TESTS:-false}"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --thin)
      THIN_MODE=true
      shift
      ;;
    --standalone|--bundle-llama)
      THIN_MODE=false
      shift
      ;;
    --bundle-models)
      BUNDLE_MODELS=true
      shift
      ;;
    --skip-tests)
      SKIP_TESTS=true
      shift
      ;;
    --sign)
      STOA_SIGN_ID="${2:-}"
      shift 2
      ;;
    *)
      shift
      ;;
  esac
done

LLAMA_BIN="${LLAMA_SERVER_BIN:-$(command -v llama-server || echo /opt/homebrew/bin/llama-server)}"
if [[ "$THIN_MODE" == false && ! -x "$LLAMA_BIN" ]]; then
  echo "Error: llama-server not found at $LLAMA_BIN (install via 'brew install llama.cpp', set LLAMA_SERVER_BIN, or pass --thin)." >&2
  exit 1
fi

if [[ "$SKIP_TESTS" == true || "$SKIP_TESTS" == "1" ]]; then
  echo "==> Skipping nsh test (--skip-tests); running nsh check"
  nsh check
else
  echo "==> Checking and testing Stoa"
  nsh check
  nsh test --release
fi

# Auto-select a stable signing identity if available (preserves macOS TCC permissions across rebuilds)
if [[ -z "${STOA_SIGN_ID:-}" ]]; then
  AUTO_ID="$(security find-identity -v -p codesigning 2>/dev/null | awk -F'"' '/Developer ID Application:|Apple Development:/ {print $2; exit}')"
  if [[ -z "$AUTO_ID" ]]; then
    AUTO_ID="$(security find-identity -p codesigning 2>/dev/null | awk -F'"' '/Stoa Local Dev|local-dev/ {print $2; exit}')"
  fi
  SIGN_ID="${AUTO_ID:--}"
else
  SIGN_ID="$STOA_SIGN_ID"
fi

echo "==> Packaging Stoa.app with nsh package --target macos (sign: $SIGN_ID)"
rm -rf assets/bin
nsh package --target macos --sign "$SIGN_ID"

APP_BUNDLE=".nsh/out/Stoa.app"
BIN_DIR="$APP_BUNDLE/Contents/Resources/bin"
rm -rf "$BIN_DIR"

if [[ "$THIN_MODE" == false ]]; then
  mkdir -p "$BIN_DIR"
  echo "==> Embedding self-contained llama-server + Metal/CPU backends into $BIN_DIR"
cp -L "$LLAMA_BIN" "$BIN_DIR/llama-server"
chmod 755 "$BIN_DIR/llama-server"

BREW_PREFIX="$(brew --prefix 2>/dev/null || echo /opt/homebrew)"
SEARCH_DIRS=(
  "$BREW_PREFIX/opt/llama.cpp/lib"
  "$BREW_PREFIX/opt/ggml/lib"
  "$BREW_PREFIX/lib"
  "/opt/homebrew/opt/llama.cpp/lib"
  "/opt/homebrew/opt/ggml/lib"
  "/opt/homebrew/lib"
  "/usr/local/lib"
)

# Copy ggml backend plugins (Metal, BLAS, Apple Silicon CPU variants)
for libexec_dir in "$BREW_PREFIX/opt/ggml/libexec" "/opt/homebrew/opt/ggml/libexec" "/usr/local/opt/ggml/libexec"; do
  if [[ -d "$libexec_dir" ]]; then
    for plugin in "$libexec_dir"/libggml-*.so "$libexec_dir"/libggml-*.dylib; do
      [[ -f "$plugin" ]] || continue
      base="$(basename "$plugin")"
      cp -L "$plugin" "$BIN_DIR/$base"
      chmod 755 "$BIN_DIR/$base"
    done
    break
  fi
done

resolve_dep() {
  local dep="$1"
  if [[ "$dep" == @rpath/* ]]; then
    local name="${dep#@rpath/}"
    for d in "${SEARCH_DIRS[@]}"; do
      if [[ -f "$d/$name" ]]; then
        echo "$d/$name"
        return 0
      fi
    done
  elif [[ -f "$dep" ]]; then
    echo "$dep"
    return 0
  fi
  return 1
}

# Fixed-point loop: collect all transitive non-system dylibs and rewrite to @loader_path
changed=1
while [[ "$changed" -eq 1 ]]; do
  changed=0
  for target in "$BIN_DIR/llama-server" "$BIN_DIR"/*.dylib "$BIN_DIR"/*.so; do
    [[ -f "$target" ]] || continue
    while IFS= read -r dep; do
      [[ -z "$dep" ]] && continue
      base="$(basename "$dep")"
      if [[ ! -f "$BIN_DIR/$base" ]]; then
        if resolved="$(resolve_dep "$dep")"; then
          cp -L "$resolved" "$BIN_DIR/$base"
          chmod 755 "$BIN_DIR/$base"
          changed=1
        fi
      fi
      if [[ -f "$BIN_DIR/$base" ]]; then
        install_name_tool -change "$dep" "@loader_path/$base" "$target" 2>/dev/null || true
      fi
    done < <(otool -L "$target" | tail -n +2 | awk '{print $1}' | grep -E '^(/opt/homebrew/|/usr/local/|@rpath/)' || true)
  done
done

# Set install_name id and ensure @loader_path rpath on all bundled Mach-O files
for target in "$BIN_DIR"/*.dylib "$BIN_DIR"/*.so; do
  [[ -f "$target" ]] || continue
  base="$(basename "$target")"
  install_name_tool -id "@loader_path/$base" "$target" 2>/dev/null || true
  install_name_tool -add_rpath "@loader_path" "$target" 2>/dev/null || true
done
install_name_tool -add_rpath "@loader_path" "$BIN_DIR/llama-server" 2>/dev/null || true

# Re-sign embedded binaries and outer app bundle with the resolved identity
echo "==> Signing embedded binaries and $APP_BUNDLE ($SIGN_ID)"
CODESIGN_OPTS=(--force --sign "$SIGN_ID")
if [[ "$SIGN_ID" != "-" ]]; then
  CODESIGN_OPTS=(--force --options runtime --sign "$SIGN_ID")
fi
for target in "$BIN_DIR"/*.dylib "$BIN_DIR"/*.so "$BIN_DIR/llama-server"; do
  [[ -f "$target" ]] || continue
  codesign "${CODESIGN_OPTS[@]}" "$target" 2>/dev/null || true
done

# Verify standalone execution with zero Homebrew links remaining
echo "==> Verifying bundled llama-server runs standalone"
if otool -L "$BIN_DIR/llama-server" | grep -E '/opt/homebrew/|/usr/local/' >/dev/null; then
  echo "Warning: llama-server still references Homebrew paths:" >&2
  otool -L "$BIN_DIR/llama-server" >&2
fi
  DYLD_LIBRARY_PATH="" "$BIN_DIR/llama-server" --version | head -n 3
  DYLD_LIBRARY_PATH="" "$BIN_DIR/llama-server" --list-devices | head -n 6 || true
else
  echo "==> Thin base package mode: skipping embedded llama-server (dependencies install on demand)"
fi

# Ensure macOS TCC usage descriptions exist for both full and thin builds
PLIST="$APP_BUNDLE/Contents/Info.plist"
if [[ -f "$PLIST" ]]; then
  /usr/libexec/PlistBuddy -c "Delete :NSMicrophoneUsageDescription" "$PLIST" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :NSMicrophoneUsageDescription string 'Stoa uses the microphone for local offline voice dictation.'" "$PLIST"
  /usr/libexec/PlistBuddy -c "Delete :NSSpeechRecognitionUsageDescription" "$PLIST" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :NSSpeechRecognitionUsageDescription string 'Stoa uses speech recognition for multilingual voice input.'" "$PLIST"
  /usr/libexec/PlistBuddy -c "Delete :NSLocalNetworkUsageDescription" "$PLIST" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :NSLocalNetworkUsageDescription string 'Stoa discovers and pairs with companion devices over your local Wi-Fi network.'" "$PLIST"
  /usr/libexec/PlistBuddy -c "Delete :NSAppleEventsUsageDescription" "$PLIST" 2>/dev/null || true
  /usr/libexec/PlistBuddy -c "Add :NSAppleEventsUsageDescription string 'Stoa uses Apple Events when you explicitly approve automation or remote keyboard input.'" "$PLIST"
fi
BUNDLE_SIGN_OPTS=(--force --deep --sign "$SIGN_ID")
if [[ "$SIGN_ID" != "-" ]]; then
  BUNDLE_SIGN_OPTS=(--force --deep --options runtime --sign "$SIGN_ID")
fi
if ! codesign "${BUNDLE_SIGN_OPTS[@]}" "$APP_BUNDLE"; then
  if [[ "$SIGN_ID" != "-" ]]; then
    echo "Error: codesign failed for signing identity '$SIGN_ID'" >&2
    exit 1
  fi
  echo "Warning: ad-hoc codesign failed (continuing unsigned)" >&2
fi

if [[ "$BUNDLE_MODELS" == true && "$THIN_MODE" == false ]]; then
  mkdir -p "$APP_BUNDLE/Contents/Resources/models"
  echo "==> Copying cached GGUF models into $APP_BUNDLE/Contents/Resources/models/"
  find "$HOME/.cache/huggingface/hub" -name "*Q6_K*.gguf" -o -name "*Q4_K_M*.gguf" -o -name "*mmproj*.gguf" 2>/dev/null | while IFS= read -r f; do
    cp -L "$f" "$APP_BUNDLE/Contents/Resources/models/"
  done
fi

echo "==> Done! $APP_BUNDLE is ready ($(du -sh "$APP_BUNDLE" | awk '{print $1}'))."
