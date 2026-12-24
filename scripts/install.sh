#!/usr/bin/env bash
set -euo pipefail

# One-line macOS installer for Stoa:
#   curl -fsSL https://raw.githubusercontent.com/chaxus/stoa/main/scripts/install.sh | bash

REPO="chaxus/stoa"
APP_NAME="Stoa.app"
DMG_URL="https://github.com/${REPO}/releases/latest/download/Stoa-macos.dmg"
TMP_DIR="$(mktemp -d)"
DMG_PATH="${TMP_DIR}/Stoa-macos.dmg"
MOUNT_DIR="${TMP_DIR}/mnt"

cleanup() {
  if [ -d "${MOUNT_DIR}" ]; then
    hdiutil detach "${MOUNT_DIR}" -quiet 2>/dev/null || true
  fi
  rm -rf "${TMP_DIR}"
}
trap cleanup EXIT

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Stoa quick installer currently targets macOS."
  echo "For Windows/Linux, see: https://github.com/${REPO}#multi-platform-support--packaging"
  exit 1
fi

echo "==> Downloading latest Stoa for macOS..."
if curl -fsSL --retry 2 -o "${DMG_PATH}" "${DMG_URL}"; then
  echo "==> Mounting Stoa-macos.dmg..."
  mkdir -p "${MOUNT_DIR}"
  hdiutil attach "${DMG_PATH}" -mountpoint "${MOUNT_DIR}" -nobrowse -quiet

  echo "==> Installing ${APP_NAME} to /Applications..."
  osascript -e 'tell application "Stoa" to quit' 2>/dev/null || true
  sleep 1
  rm -rf "/Applications/${APP_NAME}"
  cp -R "${MOUNT_DIR}/${APP_NAME}" "/Applications/${APP_NAME}"

  # Remove unsigned quarantine attribute for ad-hoc signed builds
  xattr -cr "/Applications/${APP_NAME}" 2>/dev/null || true

  echo "==> Installed! Launching Stoa..."
  open -a "/Applications/${APP_NAME}"
else
  echo "==> No prebuilt GitHub Release DMG found yet. Falling back to local source build..."
  if ! command -v nsh >/dev/null 2>&1; then
    echo "Installing NSH CLI via Homebrew..."
    brew install longbridge/tap/nsh
  fi
  if ! command -v llama-server >/dev/null 2>&1; then
    echo "Installing llama.cpp via Homebrew..."
    brew install llama.cpp
  fi
  git clone --depth 1 "https://github.com/${REPO}.git" "${TMP_DIR}/stoa"
  cd "${TMP_DIR}/stoa"
  bash scripts/package-macos.sh
  rm -rf "/Applications/${APP_NAME}"
  cp -R ".nsh/out/${APP_NAME}" "/Applications/${APP_NAME}"
  xattr -cr "/Applications/${APP_NAME}" 2>/dev/null || true
  echo "==> Built and installed! Launching Stoa..."
  open -a "/Applications/${APP_NAME}"
fi
