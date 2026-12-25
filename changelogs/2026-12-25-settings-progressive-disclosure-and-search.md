# Settings Progressive Disclosure, Live Rail Badges & Expanded Global Search

## Highlights
- **Progressive Disclosure in `Runtime & Engine` (`src/components/settings/AdvancedTab.tsx`)**:
  - Kept the 2 primary everyday cards (**Runtime Dependencies** & **Core Engine / Context**) immediately visible while folding 7 low-level pro knobs (`Speculative Decode`, `MoE Offload`, `macOS GPU Wired Limit`, `Eco Mode`, `Strict JSON`, `KV Snapshots`, `Local Server URL`, `Engine Log`) into a clean collapsible **Advanced Engine Tuning & KV Snapshots** card displaying a live 1-line summary (`N-gram · Eco ON · JSON ON · MoE Offload`) when collapsed.
- **Expanded `⌘F` Settings Search & Live Rail Status (`src/components/EngineDrawer.tsx`)**:
  - Added dedicated searchable entries for **Official CLI Backends (`claude`/`codex`/`gemini`)**, **Failover Priority Chain**, **Localhost Service Scanner**, **Anthropic `/v1/messages` Gateway**, and **5G Remote Relay / Multi-Desktop / Remote Screen** with bilingual synonym keywords.
  - Added a live green status dot on the **Privacy & Access** left-rail tab whenever the Local AI Gateway or Mobile Remote Bridge is active.

## Affected Files
- `src/components/settings/AdvancedTab.tsx`
- `src/components/EngineDrawer.tsx`

## Verification
- `node scripts/verify-quality.mjs` -> passed
- `nsh check` -> 0 type errors
- `nsh test` -> 53/53 passed
- Repackaged and relaunched `/Applications/Stoa.app`
