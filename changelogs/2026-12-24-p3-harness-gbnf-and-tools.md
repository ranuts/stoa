# 2026-12-24 · Ship P3: Lightweight Harness (GBNF Structured JSON + Curated 4-Tool Loop)

## Background

Completed P3 of the Stoa roadmap by bringing the two highest-ROI local harness controls directly into the client: sampler-level JSON grammar constraints (`response_format: { type: "json_object" }`) and a curated 4-tool local execution loop with automatic output compaction.

## Options & Decisions

- **Curated 4-tool cap (`src/harness.ts`)**: Kept the active tool set to 4 read-only/pure functions (`get_system_info`, `calculate`, `list_directory`, `read_text_file`) to stay well under the 3–8 tool reliability ceiling for 9B/12B local models.
- **Zero-`eval` math evaluator**: Implemented `safeCalculate` as a pure recursive-descent parser so it works reliably under NSH's hardened release QuickJS VM (where `eval` and `Function` are disabled).
- **Automatic output compaction**: `compactToolOutput` caps tool responses at 2,400 chars (65% head + 25% tail) so reading large files never overflows a 16K context window.

## File-Level Diff

- `src/harness.ts`: Added `CURATED_TOOLS`, `safeCalculate`, `compactToolOutput`, and `executeLocalTool`.
- `src/client.ts`: Extended `streamChat` to pass `response_format` and `tools`, accumulate streamed `delta.tool_calls`, and return `{ metrics, toolCalls }`.
- `src/types.ts`, `src/storage.ts`, `src/QuickAsk.tsx`: Added `ToolCallRecord` and persisted `strictJson` / `toolsEnabled`.
- `App.tsx`, `App.test.tsx`, `README.md`, `changelogs/README.md`: Added `JSON: ON/OFF` and `Tools (4): ON/OFF` toggles, 4-hop tool execution loop, inline `Local Tools` trace cards, 5/5 tests, and marked P3 Done.

## Verification

- `nsh check`: 0 TypeScript errors.
- `nsh test`: 5/5 tests passed.
- `nsh build`: bundled cleanly to `.nsh/out` bytecode.
