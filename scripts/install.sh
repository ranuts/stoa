#!/usr/bin/env bash
set -euo pipefail

# One-line macOS installer for Stoa:
#   curl -fsSL https://raw.githubusercontent.com/ranuts/stoa/main/scripts/install.sh | bash

REPO="ranuts/stoa"
APP_NAME="Stoa.app"
DMG_NAME="Stoa-macos.dmg"
INSTALL_DIR="/Applications"
MIN_NSH_VERSION="0.12.0"

TMP_DIR=""
MOUNT_DIR=""
SWAP_DIR=""
SWAP_TARGET=""

die() {
  echo "Error: $*" >&2
  exit 1
}

# Puts the previous app back when a swap stopped halfway, then removes the staging directory.
# The previous app is never deleted while nothing is installed in its place.
finish_swap() {
  [[ -n "${SWAP_DIR}" && -d "${SWAP_DIR}" ]] || return 0
  if [[ -e "${SWAP_DIR}/old/${APP_NAME}" && ! -e "${SWAP_TARGET}" ]]; then
    if mv "${SWAP_DIR}/old/${APP_NAME}" "${SWAP_TARGET}"; then
      echo "==> Restored the previous ${APP_NAME}." >&2
    else
      echo "Error: could not restore the previous app. It is kept at ${SWAP_DIR}/old/${APP_NAME}" >&2
      return 0
    fi
  fi
  rm -rf "${SWAP_DIR}"
  SWAP_DIR=""
}

cleanup() {
  finish_swap
  if [[ -n "${MOUNT_DIR}" && -d "${MOUNT_DIR}" ]]; then
    hdiutil detach "${MOUNT_DIR}" -quiet 2>/dev/null || true
  fi
  if [[ -n "${TMP_DIR}" ]]; then
    rm -rf "${TMP_DIR}"
  fi
}

quit_app() {
  if ! pgrep -x "Stoa" >/dev/null 2>&1; then
    return 0
  fi
  osascript -e 'tell application "Stoa" to quit' 2>/dev/null || true
  local i
  for i in 1 2 3 4 5 6 7 8 9 10; do
    if ! pgrep -x "Stoa" >/dev/null 2>&1; then
      return 0
    fi
    sleep 0.3
  done
  pkill -TERM -x "Stoa" 2>/dev/null || true
  sleep 0.5
}

# install_app <new app> <install directory>
# Copies the new app next to the installed one, so the swap itself is two renames on one volume.
install_app() {
  local source="$1" dir="$2"
  [[ -d "${source}/Contents/MacOS" ]] || die "${source} is not a complete app."
  SWAP_TARGET="${dir}/${APP_NAME}"
  SWAP_DIR="$(mktemp -d "${dir}/.stoa-install.XXXXXX")" || die "cannot write to ${dir}."
  mkdir "${SWAP_DIR}/new" "${SWAP_DIR}/old"
  cp -R "${source}" "${SWAP_DIR}/new/${APP_NAME}" || die "could not copy the new app; the installed one is unchanged."

  # The build is ad-hoc signed, not notarized: without this Gatekeeper refuses to open it.
  xattr -cr "${SWAP_DIR}/new/${APP_NAME}" 2>/dev/null || true

  quit_app
  if [[ -e "${SWAP_TARGET}" ]]; then
    mv "${SWAP_TARGET}" "${SWAP_DIR}/old/${APP_NAME}" || die "could not move the installed app aside."
  fi
  mv "${SWAP_DIR}/new/${APP_NAME}" "${SWAP_TARGET}" || die "could not put the new app in place."
  finish_swap
}

# read_release <release.json> prints "<tag> <sha256, or - without one>" for the DMG,
# or nothing when the release has no DMG.
read_release() {
  osascript -l JavaScript - "$1" "${DMG_NAME}" <<'JXA'
function run(argv) {
  ObjC.import("Foundation");
  const text = $.NSString.stringWithContentsOfFileEncodingError(argv[0], $.NSUTF8StringEncoding, null).js;
  const release = JSON.parse(text);
  const asset = (release.assets || []).find((a) => a.name === argv[1]);
  if (!asset) return "";
  const digest = /^sha256:([0-9a-f]{64})$/i.exec(asset.digest || "");
  return `${release.tag_name} ${digest ? digest[1].toLowerCase() : "-"}`;
}
JXA
}

# read_sums <SHA256SUMS> prints the DMG's checksum, or nothing.
read_sums() {
  awk -v name="${DMG_NAME}" '($2 == name || $2 == "*" name) && $1 ~ /^[0-9a-fA-F]+$/ && length($1) == 64 { print tolower($1); exit }' "$1"
}

# verify_checksum <file> <expected sha256>
verify_checksum() {
  local actual
  actual="$(shasum -a 256 "$1" | awk '{print $1}')"
  [[ -n "$2" && "${actual}" == "$2" ]] ||
    die "checksum mismatch for ${DMG_NAME}: expected ${2:-none}, got ${actual}. Nothing was installed."
}

# version_at_least <version> <minimum>, both MAJOR.MINOR.PATCH
version_at_least() {
  awk -v have="$1" -v want="$2" 'BEGIN {
    split(have, h, "."); split(want, w, ".")
    for (i = 1; i <= 3; i++) {
      if (h[i] + 0 > w[i] + 0) exit 0
      if (h[i] + 0 < w[i] + 0) exit 1
    }
    exit 0
  }'
}

require_nsh() {
  if ! command -v nsh >/dev/null 2>&1; then
    echo "Installing NSH CLI via Homebrew..."
    brew install longbridge/tap/nsh
  fi
  local version
  version="$(nsh --version | awk '{print $2; exit}')"
  version_at_least "${version}" "${MIN_NSH_VERSION}" ||
    die "building Stoa needs nsh ${MIN_NSH_VERSION} or newer, found ${version:-none} at $(command -v nsh). Update it (https://nsh.dev/docs/installation), then run this again."
}

# install_from_dmg <tag> <sha256, or - to read it from the release's SHA256SUMS>
install_from_dmg() {
  local tag="$1" expected="$2"
  local base="https://github.com/${REPO}/releases/download/${tag}"

  if [[ "${expected}" == "-" ]]; then
    curl -fsSL --retry 2 -o "${TMP_DIR}/SHA256SUMS" "${base}/SHA256SUMS" ||
      die "could not get a checksum for ${DMG_NAME} ${tag}, so it cannot be verified. Nothing was installed. Try again later."
    expected="$(read_sums "${TMP_DIR}/SHA256SUMS")"
  fi

  echo "==> Downloading Stoa ${tag} for macOS..."
  curl -fsSL --retry 2 -o "${TMP_DIR}/${DMG_NAME}" "${base}/${DMG_NAME}" || die "could not download ${base}/${DMG_NAME}"
  verify_checksum "${TMP_DIR}/${DMG_NAME}" "${expected}"
  echo "==> Checksum verified (SHA-256 ${expected})"

  echo "==> Mounting ${DMG_NAME}..."
  MOUNT_DIR="${TMP_DIR}/mnt"
  mkdir -p "${MOUNT_DIR}"
  hdiutil attach "${TMP_DIR}/${DMG_NAME}" -mountpoint "${MOUNT_DIR}" -nobrowse -readonly -quiet

  echo "==> Installing ${APP_NAME} to ${INSTALL_DIR}..."
  install_app "${MOUNT_DIR}/${APP_NAME}" "${INSTALL_DIR}"
}

install_from_source() {
  echo "==> No matching prebuilt GitHub Release DMG available. Falling back to local source build..."
  command -v git >/dev/null 2>&1 || die "git is required to build from source."
  command -v bun >/dev/null 2>&1 || die "Bun is required to build from source (https://bun.sh)."
  command -v cargo >/dev/null 2>&1 || die "Rust/Cargo is required to build from source (https://rustup.rs)."
  if ! command -v nsh >/dev/null 2>&1; then
    command -v brew >/dev/null 2>&1 || die "Homebrew (or nsh >= ${MIN_NSH_VERSION}) is required to build from source."
  fi
  require_nsh
  git clone --depth 1 "https://github.com/${REPO}.git" "${TMP_DIR}/stoa"
  (cd "${TMP_DIR}/stoa" && bun install --frozen-lockfile && bash scripts/package-macos.sh --thin --skip-tests)
  echo "==> Installing ${APP_NAME} to ${INSTALL_DIR}..."
  install_app "${TMP_DIR}/stoa/apps/stoa/.nsh/out/${APP_NAME}" "${INSTALL_DIR}"
}

main() {
  if [[ "$(uname -s)" != "Darwin" ]]; then
    echo "Stoa quick installer currently targets macOS."
    echo "For Windows/Linux, see: https://github.com/${REPO}#multi-platform-support--packaging"
    exit 1
  fi
  local arch
  arch="$(uname -m)"

  TMP_DIR="$(mktemp -d)"
  trap cleanup EXIT

  local status release="" tag="" expected="" location
  status="$(curl -sSL --retry 2 -o "${TMP_DIR}/release.json" -w '%{http_code}' "https://api.github.com/repos/${REPO}/releases/latest")" || status="000"
  case "${status}" in
    200)
      release="$(read_release "${TMP_DIR}/release.json")" || die "could not read the release information from GitHub."
      read -r tag expected <<<"${release}" || true
      ;;
    404) ;;
    *)
      # The API is rate limited per IP address; the release page is not.
      location="$(curl -fsSI -o /dev/null -w '%{redirect_url}' "https://github.com/${REPO}/releases/latest")" ||
        die "could not reach GitHub (API status ${status}). Try again later."
      case "${location}" in
        */releases/tag/?*) tag="${location##*/releases/tag/}" ;;
        *) die "could not find the latest release (API status ${status}). Try again later." ;;
      esac
      expected="-"
      ;;
  esac

  if [[ "${arch}" == "arm64" && -n "${tag}" ]]; then
    install_from_dmg "${tag}" "${expected}"
  else
    if [[ "${arch}" != "arm64" ]]; then
      echo "==> Prebuilt macOS DMG targets Apple Silicon (arm64); detected ${arch}."
    fi
    install_from_source
  fi

  echo "==> Installed! Launching Stoa..."
  open -a "${INSTALL_DIR}/${APP_NAME}"
}

# Runs when executed or piped into bash, not when sourced.
if [[ "${BASH_SOURCE[0]:-$0}" == "$0" ]]; then
  main "$@"
fi
