# 2026-12-24 · Streamable HTTP MCP Host, Idle Auto-Unload, Eco Mode, Offline TTS & macOS Keychain

## Background

Completed the final desktop-product tier for `chaxus/stoa`: connecting arbitrary external MCP servers safely within small-model tool budgets, preventing background RAM/battery drain on laptops, adding zero-RAM offline voice playback, and migrating Cloud API keys out of plaintext JSON into macOS Keychain.

## File-Level Diff

- `src/mcp.ts`: Standard JSON-RPC 2.0 Streamable HTTP MCP client (`connectMcpServer`, `mcpToolsToOpenAI`, `callMcpTool`) capped at 4 external tools (<= 8 total with built-ins) with automatic `compactToolOutput`.
- `src/keychain.ts`, `src/storage.ts`: Stores/loads Cloud API keys via `/usr/bin/security` (macOS Keychain) and strips `apiKey` from `stoa-state.json`.
- `src/voice.ts`: Zero-RAM offline macOS TTS (`/usr/bin/say`) with clean teardown on app exit.
- `src/engine.ts`, `App.tsx`, `App.test.tsx`: Added `Eco: ON/OFF` (`-b 512 -ub 256`), `Idle: 10m / OFF` (auto-saves KV slot to SSD and stops `llama-server` to free 7–9 GB RAM), MCP URL connect bar, `Speak` action on assistant replies, and 8/8 passing tests.

## Verification

- `nsh check`: 0 TypeScript errors.
- `nsh test`: 8/8 tests passed.
- `nsh build && nsh package --target macos`: verified updated standalone `Stoa.app`.
