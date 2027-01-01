#!/usr/bin/env bash
set -euo pipefail

# Packages .nsh/out/Stoa.app into a distributable macOS DMG with optional
# Developer ID code signing and Apple notarization.
#
# Usage:
#   bash scripts/package-dmg.sh [--sign "<Developer ID Application: ...>"] [--notarize "<keychain-profile>"]

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT_DIR/apps/stoa"

SIGN_ID=""
NOTARIZE_PROFILE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --sign)
      SIGN_ID="${2:-}"
      shift 2
      ;;
    --notarize)
      NOTARIZE_PROFILE="${2:-}"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

APP_PATH=".nsh/out/Stoa.app"
DMG_PATH=".nsh/out/Stoa-macos.dmg"
STAGE_DIR=".nsh/out/dmg-stage"

if [[ ! -d "$APP_PATH" ]]; then
  echo "==> Building Stoa.app first..."
  if [[ -n "$SIGN_ID" ]]; then
    STOA_SIGN_ID="$SIGN_ID" bash "$ROOT_DIR/scripts/package-macos.sh" --thin
  else
    bash "$ROOT_DIR/scripts/package-macos.sh" --thin
  fi
elif [[ -n "$SIGN_ID" ]]; then
  echo "==> Signing $APP_PATH with $SIGN_ID"
  codesign --deep --force --options runtime --sign "$SIGN_ID" "$APP_PATH"
fi

echo "==> Creating DMG staging directory"
rm -rf "$STAGE_DIR" "$DMG_PATH"
mkdir -p "$STAGE_DIR"
ditto "$APP_PATH" "$STAGE_DIR/Stoa.app"
ln -s /Applications "$STAGE_DIR/Applications"

echo "==> Building $DMG_PATH"
hdiutil create -volname "Stoa" -srcfolder "$STAGE_DIR" -ov -format UDZO "$DMG_PATH"
rm -rf "$STAGE_DIR"

if [[ -n "$SIGN_ID" ]]; then
  echo "==> Signing $DMG_PATH with $SIGN_ID"
  codesign --force --sign "$SIGN_ID" "$DMG_PATH"
fi

if [[ -n "$NOTARIZE_PROFILE" ]]; then
  echo "==> Submitting $DMG_PATH for Apple notarization (profile: $NOTARIZE_PROFILE)"
  xcrun notarytool submit "$DMG_PATH" --keychain-profile "$NOTARIZE_PROFILE" --wait
  xcrun stapler staple "$DMG_PATH"
fi

echo "==> Ready: $DMG_PATH"
ls -lh "$DMG_PATH"
