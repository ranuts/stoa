# 2027-01-01 — Cache NSH Compiled Binaries and Parallelize CI Pipeline

## Summary
Eliminate redundant ~20–40 minute Rust compilations of `nsh-extra` across GitHub Actions jobs by caching NSH's compiled target binaries alongside `.built` stamps, skipping duplicate test runs during cross-platform packaging, adding concurrency cancellation + docs-only fast paths, and overlapping platform packaging with `verify`.

## Highlights
- **Fix NSH binary cache miss (`nsh-v2-*`)**: Previously `actions/cache` only persisted `~/.nsh/builds` (~1.8 MB of manifests and `.built/*.json` stamps) without `~/.nsh/target/*/nsh-app-*` or `~/.nsh/nshms`, forcing every CI run to recompile `nsh-extra` and its headless test runner from scratch (~22.5 min per Ubuntu run). Caching only the final NSH binaries (`describe`, `debug`, `release`, `runner`, and `aarch64-linux-android` `.so` — excluding multi-GB `deps/`) keeps cache size compact while letting NSH verify `.built` SHA-256 hashes and skip Cargo entirely. Added the same shared cache to `publish-ota.yml`.
- **Skip duplicate `nsh test --release` in desktop packaging**: Added `--skip-tests` / `STOA_SKIP_TESTS=1` to `scripts/package-macos.sh`, `scripts/package.sh`, and `scripts/package-windows.ps1` (local manual packaging still runs tests by default). CI `package-desktop` passes `--skip-tests` so macOS, Linux, and Windows only compile their release app runner instead of compiling a redundant headless test runner.
- **Parallelize fast checks and release jobs**: Split lightweight Bun/TypeScript/Gateway/Relay/Site/E2E checks into a parallel `fast-checks` job (~1 min), added `concurrency` cancellation for non-tag refs, skipped heavy `verify` on docs-only changes, and allowed `package-desktop` + `package-android` to run in parallel with `verify` while keeping `release` strictly gated on `[verify, package-desktop, package-android]`.

## Affected Files
- `.github/workflows/build-all.yml`
- `.github/workflows/publish-ota.yml`
- `scripts/package-macos.sh`
- `scripts/package.sh`
- `scripts/package-windows.ps1`

## Verification
- Verified locally with `target/*/deps` hidden and binary mtime touched that `nsh check` (0.7s) and `nsh test --release` (4.5s) skip Cargo completely using cached binaries + `.built` stamps.
- Ran `bun run verify:all` (all 12 checks passing).
