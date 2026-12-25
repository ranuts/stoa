# 2026-12-24 — Deterministic `ranlexer` AST Scanners, Chrome MCP + macOS TCC Hardening, and Workbench UX Polish

## 1. Context

Following the `v0.1.3` UI overhaul, real-world macOS testing surfaced a cluster of subtle runtime, protocol, layout, and OS-permission pitfalls that static typechecking and unit tests alone had missed:

1. **Chrome MCP live search returning `No web results found`** due to four stacked root causes across JSON serialization, URL filtering, MCP tab selection, and macOS TCC permissions.
2. **Keyboard & focus regressions** (`⌘,` blocked when `<Input>` held focus, double-`Esc` required in Command Palette, double-triggered shortcuts from duplicate `onKeyDown` + `keymap.bind`, inline rename `<Input>` staying stuck on blur/Escape).
3. **Layout & interaction jitter** (WelcomeStage popovers clipped at top window edge, sidebar hover row height jump when `···` mounted conditionally, newly sent messages partially tucked behind the Composer, hardcoded `min-h-[340px]` pushing user bubbles off-screen on short windows).
4. **Fragile regex-based parsers** across Markdown rendering, syntax highlighting, XML `<tool_call>` stripping, HTML extraction, and MCP JSON output parsing.

## 2. Thinking and Evaluation

| Area | Option Considered | Decision | Rationale |
| --- | --- | --- | --- |
| Markdown / Tag / JSON / Code parsing | Patch existing regexes incrementally | Rejected | Regular expressions cannot reliably parse nested/context-sensitive structures (code fences containing `<tool_call>`, brackets inside JSON strings, `$100` vs `$x^2$`). |
| Markdown / Tag / JSON / Code parsing | Build zero-regex O(n) state machines in `chaxus/ranlexer` (`ranlexer/markdown`, `ranlexer/stream`) and vendor into `stoa` | **Chosen** | Deterministic O(n) scanning, zero catastrophic backtracking, reuses `ranlexer/ts` native lexer, stays 100% zero-`node_modules` and 5-platform CI safe. |
| Chrome MCP child-process TCC `EPERM` | Ask user to keep granting Full Disk Access on every ad-hoc rebuild | Rejected | Ad-hoc (`-`) signing changes CDHash every build and child `node` processes still hit TCC container isolation. |
| Chrome MCP child-process TCC `EPERM` | Read `DevToolsActivePort` in Stoa's main process and pass `--wsEndpoint` + auto-detect stable macOS signing identity (`Developer ID` / `local-dev`) | **Chosen** | Child `chrome-devtools-mcp` connects over localhost WebSocket without touching Chrome's filesystem container; stable signing identity preserves macOS TCC grants across rebuilds. |
| Turn progress indicators | Top-center floating toast pills (`Searching in Chrome…`) | Rejected | Visually disconnected from the active reply and leaves no inspectable trace. |
| Turn progress indicators | Unified inline collapsible call chain (`ToolActivityTimeline`) | **Chosen** | Proactive Chrome search, Local RAG, Secret Masking, and agent tool calls all appear chronologically inside the assistant message and collapse cleanly once complete. |

## 3. File-Level Approach

- **Deterministic `ranlexer` integration**:
  - `src/vendor/ranlexer/{markdown,stream,ts}/*`: Synced zero-regex `ranlexer/markdown` (Block + Inline AST, streaming unclosed fence/bold tolerance, deterministic LaTeX beautifier) and `ranlexer/stream` (fenced-aware tag scanner, balanced JSON extractor, multi-language code tokenizer).
  - `src/markdown.ts`, `src/syntax.ts`, `src/agent-runner.ts`, `src/mcp-stdio.ts`, `src/web.ts`, `src/gateway.ts`: Replaced fragile regexes with `ranlexer` scanners and standard `URL` / string operations.
- **Chrome MCP & macOS TCC Diagnostics**:
  - `src/mcp-stdio.ts`: Read Chrome's `DevToolsActivePort` in Stoa main process and pass `--wsEndpoint "ws://127.0.0.1:<port><path>"`; explicitly call `chrome__select_page` before `chrome__evaluate_script` (with `pageId`); decode Bing `ck/a` `u=a1...` Base64 URLs instead of dropping them; surface `getLastChromeSearchDiagnostic()` instead of swallowing errors.
  - `src/permissions.ts` & `src/components/settings/GeneralTab.tsx`: Added live macOS System Permissions card (`Chrome Browser Data`, `Files & Folders`, `Automation`) with 3-state UX (quiet green `Granted`, high-contrast `Grant Access ↗`, subtle `Manage ↗`), `/usr/bin/open` deep links to `x-apple.systempreferences:`, and live `Checking… → ✓ Updated` micro-feedback.
  - `src/storage.ts`, `src/store/useAppStore.ts`, `src/controllers/engine-actions.ts`: Persisted `chromeMcpAutoConnect` so authorized sessions auto-reconnect silently.
  - `scripts/package-macos.sh`: Auto-detect stable signing identities (`Developer ID Application:` / `Apple Development:` / `Stoa Local Dev` / `local-dev`) before falling back to ad-hoc `-`.
- **Keyboard, Layout & Modularity**:
  - `src/controllers/shortcuts.ts` & `App.tsx`: Migrated all global shortcuts (`⌘,`, `⌘K`, `⌘N`, `⌘L`, `⌘/`, `⌘\`, `⌘⇧M`, `⌘⇧C`, `⌘⌫`, `Esc`) to native `keymap.bind(..., { when: "always", overFocused: true })` and removed duplicate root/palette `onKeyDown` handlers.
  - `src/components/Composer.tsx` & `src/components/ComposerPopovers.tsx`: Added `popoverPlacement="down"` on WelcomeStage with `<Scroll>` caps, `↑`/`↓`/`Tab`/`Enter` keyboard navigation for `/` commands & `@` mentions, auto-focus on `⌘N`, amber loading state dot, and 75% context compact banner.
  - `src/components/MessageList.tsx` & `src/components/ToolActivityTimeline.tsx`: Extracted `ToolActivityTimeline`, replaced hardcoded `min-h-[340px]` with responsive `viewportHeight`-derived spacing (`onLayout` `e.bounds.size.height`), eliminated version-switch scroll jitter, and standardized Tailwind scale tokens.
  - `src/components/Sidebar.tsx` & `src/components/TopBar.tsx`: Fixed row height (`h-9`), stable `w-6 h-6` `···` action slot, double-click inline rename with `onBlur` auto-commit and `keymap.bind("escape")` cancel, and native `<Tooltip>` for truncated titles.
  - `src/controllers/session-actions.ts`: Extracted session deletion and drag-drop URI handling from `App.tsx`.
  - `locales/{en,zh-CN}.json`: Migrated all remaining tool, permission, shortcut, and hybrid local+cloud copy into JSON catalogs; removed unused `mic.svg` and `volume-2.svg`.

## 4. Pitfalls, Root Causes, and Fixes

1. **`chrome-devtools-mcp` `evaluate_script` double-encoded JSON**: Returning `JSON.stringify(items)` inside `evaluate_script` caused MCP to double-encode the string (`"\"[{...}]\""`), making `JSON.parse` throw every time and `catch { return []; }` hide it. **Fix**: Return raw `items` array and parse with `ranlexer/stream`'s `extractJsonArray` (handles both direct and double-encoded JSON).
2. **`evaluate_script` missing `pageId` & `background: true` tab mismatch**: Default `chrome-devtools-mcp` runs without `--pageIdRouting`, so `evaluate_script` targets `context.getSelectedMcpPage()` — opening with `background: true` left selection on the user's previous tab. **Fix**: Explicitly call `chrome__select_page({ pageId })` and pass `{ pageId, function }` to `chrome__evaluate_script`.
3. **Bing organic results dropped by URL filter**: Modern Bing wraps all organic links in `bing.com/ck/a?u=a1...`, which our earlier `bing\.com\/(ck|aclick)` regex discarded 100% of. **Fix**: Decode `u=a1...` Base64 target URLs via `new URL()` and only filter `/aclick` ads.
4. **macOS TCC `EPERM` on `DevToolsActivePort` & repeated permission prompts**: Ad-hoc `-` signing changed CDHash on every rebuild, resetting macOS TCC grants; child `node` process also hit TCC isolation; and probing `~/Desktop` on Settings open triggered unprompted Desktop dialogs. **Fix**: Read `DevToolsActivePort` in Stoa main process and pass `--wsEndpoint`, never probe `~/Desktop` unprompted, and auto-sign with a stable Keychain certificate (`local-dev` / Developer ID).
5. **NSH `openUrl()` blocked `x-apple.systempreferences:`**: `openUrl` restricts to `http`/`https`. **Fix**: Spawn whitelisted `/usr/bin/open` for macOS System Settings deep links.
6. **Native `<Input>` swallowing `⌘,` and `Esc` + double-fire with `onKeyDown`**: Native macOS text fields consume `Escape` and modifier combos before parent `onKeyDown`. **Fix**: Use `keymap.bind(..., { when: "always", overFocused: true })` exclusively and remove duplicate `onKeyDown` handlers.
7. **Sidebar hover jitter & meaningless marquee**: Conditionally mounting `···` altered row height on hover, and `translateX` on an already-truncated `numberOfLines: 1` text slid the ellipsis off-screen without revealing hidden text. **Fix**: Fixed `h-9` row height + always-mounted `opacity` action slot + native `<Tooltip>`.
8. **Gateway URL regex typo**: `src/gateway.ts` had double-escaped `.replace(/\\/+$/, "")`. **Fix**: Replaced with a plain `while (r.endsWith("/"))` helper.

## 5. Verification

- `ranlexer`: `npm run format && npm run test && npm run lint && npm run build && npm run build:playground` → **21/21 files, 166/166 Vitest tests passed**, 0 oxlint/prettier errors (`dist/markdown.js` 3.33 kB gzip, `dist/stream.js` 3.99 kB gzip). Pushed to `chaxus/ranlexer@main` (`3acce36`).
- `stoa`: `nsh check && nsh test` → **0 type errors, 0 warnings, 11/11 tests passed** (including `stripLeakedToolCalls` and `parseChromeSearchEvalOutput` regression assertions + 100% `en.json`/`zh-CN.json` key parity).
- Packaging & signing: `bash scripts/package-macos.sh && bash scripts/package-dmg.sh` → `.nsh/out/Stoa.app` (58 MB, verified `Identifier=com.chaxus.stoa`, `Authority=local-dev`, standalone Metal `llama-server` OK) and `.nsh/out/Stoa-macos.dmg` (27 MB).

## 6. Leftovers

- When ready for public macOS distribution without Gatekeeper warnings, enroll in Apple Developer Program (`Developer ID Application`) and add `xcrun notarytool submit` notarization to `.github/workflows/build-all.yml`.
- Optional: publish `ranlexer@0.3.0` to npm so downstream repos can also import `ranlexer/markdown` and `ranlexer/stream` directly.

## Follow-up Polish (2026-12-25)

1. **Upstream `ranlexer` Sync**: Synced truncated streaming `**bold` graceful closing + unit test back to `chaxus/ranlexer` (`706a324`).
2. **i18n Cleanup & Silent Chrome Pre-connect**: Migrated the final hardcoded locale ternaries in `MessageList.tsx`, `engine-actions.ts`, `slash-actions.ts`, and `App.tsx` into `locales/{en,zh-CN}.json`, and added silent background Chrome MCP pre-connect on launch when previously enabled.
3. **Optional Cloud Search API Channel (Tavily / Brave Search)**: Added Keychain-backed `saveSearchApiKeySecure` / `loadSearchApiKeySecure`, `searchViaCloudApi` in `src/web.ts`, fallback grounding in `src/agent-runner.ts`, and a Cloud Search API card in `ConnectorsTab.tsx` for users who prefer zero macOS Full Disk Access / zero Chrome connection.
4. **Modularity Slimming**: Extracted `src/controllers/turn-controller.ts` out of `App.tsx` and split `PermissionsCard.tsx` + `ShortcutsCard.tsx` out of `GeneralTab.tsx`.
5. **Turn Process, Borderless Reasoning, Compact Metrics & Native `<Link>` Cursor**:
   - Added `src/components/TurnProcessView.tsx` unifying model reasoning and tool steps under a hairline-separated collapsible process header (`Thought for 4.2s · 1 search ›`, auto-collapsed once settled, live-expanded while streaming).
   - Replaced the heavy gray thinking box with a borderless single-line reasoning row showing a live paragraph summary while streaming and full `MarkdownBlocks` rendering when expanded.
   - Added `interrupted` state + quiet `Stopped` marker for user-aborted partial replies; changed historical message footer actions to hover-reveal (`group-hover:opacity-100`) and collapsed verbose 5-part metrics into a clickable compact pill (`53.8 tok/s · 4.2s ›`).
   - Migrated Markdown hyperlinks and reference source items to native `nsh/base` `<Link>` so only links display the macOS pointing-hand cursor and URL hover hints while native buttons keep the standard arrow cursor.
6. **Verification**: `nsh check && nsh test` passed (`0` errors, `11/11` tests).

## Milestone Extensions (2026-12-25)

1. **Per-Session Workspaces, Sidebar Status Dots & Model Attribution**: Persisted per-session `workspaceDir` in `index.json`, auto-synced active workspace on thread switch, added sidebar attention dots (generating / approval / unread) + folder indicators, and recorded `modelName` on every assistant message and version.
2. **Proactive Scoped Memory**: Added `src/memory.ts` (`selectRelevantMemories`, `extractExplicitMemory`, `workspaceScopeName`), `/remember` slash command, explicit `"记住：..."` / `"remember that ..."` auto-capture, and `@scope` badges in `MemoryTab.tsx`.
3. **Live Artifact Preview**: Added `Code | Preview` toggle in `WorkspacePanel.tsx` using native `nsh` `<WebView>` (with browser fallback) for `html`, `svg`, and `mermaid` artifacts.
4. **Stoa MCP Server (`:11435/mcp`) + GitHub & Gmail MCP**: Upgraded `src/gateway.ts` to expose `POST /mcp` (JSON-RPC 2.0 `stoa_list_memories`, `stoa_add_memory`, `stoa_search_threads`), added Bearer auth + SSE response handling to `src/mcp.ts`, and added **GitHub** (`https://api.githubcopilot.com/mcp/`) and **Gmail** MCP connectors with Keychain-stored tokens in `ConnectorsTab.tsx`.
