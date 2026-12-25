# Stoa Web Workbench (`/`) & Monochrome Editorial Download Page (`/download`)

## Summary

Shipped dual-route `stoa.chaxus.com` architecture: `/` hosts the tailored nsh Web Workbench (BYOK Cloud API, 5G Remote Desktop Relay, zero-friction interactive streaming preview, and browser `Storage` persistence), while `/download` serves the `chaxus/atlas`-aligned Monochrome Editorial 5-platform download page with full SSR, JSON-LD, `/llms.txt`, and `/releases.json`.

## Highlights
- **Web Platform Persistence & Cloud-First Defaults** (`src/platform.ts`, `src/keychain.ts`, `src/storage.ts`, `src/store/useAppStore.ts`):
  - Added `isWebPlatform()` and `openDownloadPage()` helpers.
  - Enabled `nsh` `Storage` persistence for Web API keys, 5G pairing configs, and compact chat sessions (`stoa.web.state.v2`).
  - Defaulted Web mode to `routeTarget = "cloud"`, `modelsSubTab = "cloud"`, and disabled desktop-only local tools/auto-route/Chrome MCP.
- **Zero-Friction Interactive Web Preview & Contextual Download Entrypoints** (`src/controllers/turn-controller.ts`, `src/components/TopBar.tsx`, `src/components/Sidebar.tsx`, `src/components/WelcomeStage.tsx`, `src/components/Composer.tsx`, `src/components/EngineDrawer.tsx`, `src/components/settings/ModelsTab.tsx`, `assets/icons/download.svg`, `src/components/Icon.tsx`):
  - First-time browser visitors without an API key get a live streaming preview (collapsible reasoning + formatted Markdown + Homebrew command) instead of a blocking error.
  - Trimmed desktop-only Settings tabs (`Connectors`, `Privacy`, `Runtime`), Scheduled tasks, Local GGUF/HF/CLI sections, and local tool permission controls on Web.
  - Added calm native-app download entrypoints in TopBar (`Get App`), Sidebar footer card, WelcomeStage strip, Composer contextual `Local` lock pill, and ModelsTab local-engine notice banner.
- **Monochrome Editorial `/download` Page & Unified Build** (`site/src/main.ts`, `site/public/index.html`, `site/scripts/build.ts`):
  - Rebuilt `/download` in `chaxus/atlas` & `chaxus/ran` DESIGN.md monochrome editorial craft (`740px` Golden Reading Spine, whisper-quiet borderless header, `ranui` semantic tokens, Ysabeau + Newsreader Italic + Maple Mono, single-icon Moon/Sun toggle, borderless folio download list).
  - Unified `site/scripts/build.ts` to package nsh Web into `site/dist/` (`/`), bundle `/download/` with `< 1 MB` asset guard, inject SEO/OG/JSON-LD into both `/` and `/download`, and generate `/llms.txt`, `/releases.json`, `/robots.txt`, and `/sitemap.xml`.

## Verification
- `cd site && bun run deploy` → live at `https://stoa.chaxus.com/` & `https://stoa.chaxus.com/download`
- `bun scripts/verify-quality.ts`
- `nsh check`
- `nsh test`
