# Slim Cross-Platform Packages (`27 MB` macOS / `23 MB` Android) & On-Demand Dependency Installer

## Highlights
- **Slim Default Packaging Across All Platforms**:
  - `scripts/package-macos.sh`, `scripts/package.sh` (Linux), `scripts/package-windows.ps1`, and `.github/workflows/build-all.yml` now default to lightweight base bundles without embedding 34 MB of `llama-server` / Metal / CPU libraries (`--standalone` / `-Standalone` still available for air-gapped builds).
  - `/Applications/Stoa.app` shrunk from **61 MB → 27 MB** (-56%), and `Stoa-macos.dmg` shrunk to ~11 MB.
  - Switched Android default packaging (`scripts/package.sh android` & CI `package-android`) to `--abi arm64-v8a`, cutting `Stoa.apk` from **43 MB → 23 MB** (-47%).
  - Resized `assets/logo-mark.png` from 1024×1024 (**212 KB**) to 256×256 (**16 KB**, -92%).
- **Auto-Detect & Step-by-Step On-Demand Dependency Installation**:
  - Already-installed dependencies (`llama-server`, `ffmpeg`, `whisper-cli`, `ggml-base.bin` in `~/.stoa/bin`, Homebrew, or `PATH`) are automatically detected as **Ready** and skipped by `RuntimeInstaller`.
  - Starting a local model when `llama-server` is missing now automatically opens **Settings → Runtime & Engine** with a 1-click notice to install only missing dependencies step-by-step.

## Affected Files
- `assets/logo-mark.png`
- `scripts/package-macos.sh`
- `scripts/package.sh`
- `scripts/package-windows.ps1`
- `.github/workflows/build-all.yml`
- `src/controllers/engine-actions.ts`

## Verification
- `du -sh /Applications/Stoa.app` -> **27M** (down from 61M)
- `ls -lh .nsh/out/Stoa.apk` -> **23M** (down from 43M)
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 52/52 passed
