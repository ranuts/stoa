# Settings Anti-Nesting, Curated MCP Presets, Mobile Remote Polish & `/unslop` Skill

## Highlights

- **Flat Hairline Settings Architecture (Desktop & Mobile)**:
  - Removed floating `pr-2 pb-2` card gutters and glass pill chrome from desktop `EngineDrawer`, adding a crisp `border-r border-border bg-sidebar` left rail and flush `bg-background` content canvas.
  - Added reusable `SettingsGroup` and right-slot `SectionLabel` primitives in `apps/stoa/src/components/settings/shared.tsx`: pure flat hairline sections on desktop (`border-b border-border` section headers + flush `px-0 py-3.5` rows) and clean single-layer inset groups on mobile (zero card-inside-card nesting while preserving mobile 32px choice alignment and 44pt touch targets).
  - Flattened `GeneralTab`, `AlertsCard`, `PrivacyTab`, `PermissionsCard`, `ShortcutsCard`, `DoctorCard`, `StorageCard`, `AdvancedTab`, `MemoryTab`, `ConnectorsTab`, `ModelsTab`, `CliBackendsCard`, `FailoverChainCard`, `HfHubSearchCard`, and `NetworkTab` while preserving all desktop/mobile navigation groups and keyboard shortcuts.
- **Curated One-Click MCP Extension Presets**: Added `Linear`, `Notion`, `Figma`, and `Slack` official OAuth/HTTP MCP presets to `CONNECTOR_CATALOG` (`apps/stoa/src/connectors.ts`), governed by Stoa's existing `Read-only / Ask / Auto` permission model.
- **Mobile Remote & PIN Polish**:
  - Added a synced 6-digit visual PIN slot strip to `PairComputerForm.tsx`.
  - Flattened `MobileRemoteHub.tsx` to eliminate nested cards inside the active computer card and converted the cross-thread waiting banner to a Ranui left-rail amber band.
- **Distilled `/unslop` UI Craft (`yasirnoori/unslop-dashboard` × Ranui)**:
  - Added bundled `/unslop` skill (`apps/stoa/skills/unslop-ui/SKILL.md`) capturing the Content Inventory Contract, 9 AI-Slop Diagnostics, strict 5-layer redesign order (Space → Color → Icons → Type → Micro-Charts), 4px non-button status tag grammar, and pre-delivery audit checklist.
  - Extended `buildArtifactThemeStyleTag()` in `apps/stoa/src/artifact-skill.ts` with WCAG AA semantic status tokens (`--ok-bg`/`--ok-fg`, `--wait-bg`/`--wait-fg`, `--bad-bg`/`--bad-fg`) and zero-dependency micro-UI classes (`.stoa-stat-num`, `.stoa-pill`, `.stoa-bar`, `.stoa-bar-lg`), updated `visual-artifacts/SKILL.md` and `DESIGN.md`.

## Affected Files

- `DESIGN.md`
- `apps/stoa/skills/unslop-ui/SKILL.md`
- `apps/stoa/skills/visual-artifacts/SKILL.md`
- `apps/stoa/src/artifact-skill.ts`
- `apps/stoa/src/connectors.ts`
- `apps/stoa/src/components/EngineDrawer.tsx`
- `apps/stoa/src/components/PairComputerForm.tsx`
- `apps/stoa/src/components/MobileRemoteHub.tsx`
- `apps/stoa/src/components/settings/*.tsx`

## Verification

- `bun run verify:all` (typecheck, quality gate, all unit/component/gateway/e2e suites)
- `bun run build` (full production bundle verification)
