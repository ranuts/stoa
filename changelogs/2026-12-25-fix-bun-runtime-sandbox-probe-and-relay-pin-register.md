# Fix macOS Bun Runtime Sandbox Probe & Unconditional Relay PIN Registration

## Highlights

- **Fix `resolveJsRuntimeBinary()` falling back to Node v20 (`src/platform.ts`)**:
  - `nsh.json` restricts `fs.read` to `["${homeDir}", "${dataDir}"]`, causing `fs.exists("/opt/homebrew/bin/bun")` to throw `ERR_ACCESS_DENIED` inside the packaged macOS app and fall back to `~/.nvm/.../node` v20 (which lacks `globalThis.WebSocket`).
  - Now probes system `bun` paths (`/opt/homebrew/bin/bun`, `/usr/local/bin/bun`, `bun`) via `spawn(bin, ["--version"])` (granted by `capabilities.process.execute`), ensuring the embedded gateway runs on Bun 1.3+ with native WebSocket + E2EE support.
- **Unconditional Relay 6-Digit PIN Registration (`src/gateway-script.ts`)**:
  - Moved `registerRelayPin()` and its 8-minute refresh timer outside the `WebSocket` branch (reading `os.hostname()` directly to avoid `cleanHostName` TDZ) so 6-digit code registration and HTTP fallback state pushes fire immediately on startup regardless of JS runtime.

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `bun scripts/test-gateway-e2e.ts`: live Gateway E2E passes
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass
- Rebuilt and launched `/Applications/Stoa.app`
