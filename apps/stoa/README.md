# `@stoa/app` (`apps/stoa`)

Native 5-platform AI workbench built with [Longbridge NSH](https://github.com/longbridge/nsh) (Rust host runtime + native OS widgets across macOS, Windows, Linux, iOS, and Android — zero Electron, zero WebView).

## Architecture Inside `apps/stoa/`

| Directory / File | Responsibility |
| --- | --- |
| `App.tsx`, `App.test.tsx` | Top-level application shell, reactive workbench hydration, and end-to-end UI tests |
| `nsh.json` & `nsh.lock` | Native capabilities manifest (filesystem scope, process execution allowlist, pre-bundled `nsh-extra` modules `camera`/`photos`/`share`/`speech`/`push`, OTA updater root key, theme tokens) |
| `src/harness/` | Agent execution loop (`agent-runner.ts`, `tool-loop.ts`), sandboxed tools (`tools/`), macOS Seatbelt & Linux bubblewrap OS sandboxes, Git working copies (`work-copy.ts`), HITL approvals, local hybrid RAG & history compaction (`rag.ts`), implicit memory (`memory.ts`), and JSONL turn traces (`trace.ts`) |
| `src/inference/` | Thin `nsh` OS adapters (`engine.ts` child-process lifecycle, `fit.ts` `sysctl`/`/proc/meminfo` probe, `model-file-download.ts`, `provider-pool.ts` reactive signals) plus backwards-compatible re-exports from `@stoa/inference` |
| `src/components/` | Native UI components using standard Tailwind design tokens only (zero arbitrary JIT `[...]` syntax) and keyed `<Each>` lists |
| `src/controllers/` & `src/store/` | Fine-grained `nsh` signal stores, batched hydration, scheduled task runner, and session/engine actions |
| `locales/` | Bilingual UI copy (`en.json`, `zh-CN.json`) enforced for 100% key parity |
| `skills/` | Bundled `SKILL.md` skills loaded into the agent prompt |
| `src/gateway-script.ts` | Generated artifact from `apps/gateway/` — **never edit by hand**; run `bun apps/gateway/build.ts` |

## Commands

Run from repository root (recommended) or inside `apps/stoa/`:

```bash
# Type check (TS7 native compiler via nsh)
bun run check

# Full headless native test suite
bun run test

# Bundle & compile QuickJS bytecode into apps/stoa/.nsh/out
bun run build

# Launch native dev host with hot reload
bun run dev

# Package slim native installers (run from repository root)
bash scripts/package-macos.sh && bash scripts/package-dmg.sh
bash scripts/package.sh linux
pwsh scripts/package-windows.ps1
```

## Dependencies

- Workspace packages: `@stoa/core`, `@stoa/inference`
- Runtime dependencies: `ranlexer`, `nsh-extra` (`^0.11.1`)
- Minimum `nsh` runtime: `>= 0.11.1`
