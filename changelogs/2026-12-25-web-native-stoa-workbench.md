# 2026-12-25 — Web-Native Stoa Workbench at `/` & Cross-Platform Architecture Decision (`nsh` vs. Native Web)

## Architectural Decision Record (ADR): `nsh --target web` vs. Pure Native Web

After building, deploying, and testing both approaches live on `stoa.chaxus.com`, we established a clear **hybrid multi-platform technical boundary** for Stoa:

- **Use Longbridge `nsh` for the 5 native OS clients (`macOS`, `Windows`, `Linux`, `iOS`, `Android`)**: `nsh` excels here — ~14 MB slim native bundles (`AppKit` / `Win32` / `GTK4` / `UIKit` / Android Views), zero Electron memory tax, a single TypeScript codebase across 5 native platforms, and direct host integration (`llama-server`, Apple MLX, macOS Seatbelt sandbox, Keychain, local AI gateway).
- **Use Pure Native Web (`ranui` + `ranuts` + TypeScript) for `stoa.chaxus.com` (`/` and `/download`)**: Public-facing web workbenches, landing/download pages, and SEO/GEO/Agent surfaces require native browser semantics and minimal first-paint budgets that a QuickJS-in-WASM shell cannot match.

### Measured Comparison (`site/dist/` on `stoa.chaxus.com`)

| Dimension | `nsh package --target web` (Previous) | Pure Native Web (`ranui` + TS, Current) | Root Cause |
| --- | --- | --- | --- |
| **Initial Payload** | **~7.4 MB** (`nsh.wasm` 5.35 MB + `syntaxes.bin` 921 KB + `math.bin` 230 KB + `app.js` 895 KB + `nsh.js` 290 KB; **177 files**) | **52.6 KB JS + 448 KB CSS** (**18 files total**; instant first paint) | `nsh` Web embeds QuickJS inside WebAssembly to run app logic |
| **Links & Navigation** | Clicking download buttons invoked `openUrl()` asynchronously across the WASM bridge into `window.open(..., "_blank")`, which browsers blocked as popups; no `⌘+Click`, right-click copy link, or URL hover preview | Native `<a href="/download">` links with instant in-tab navigation, `⌘+Click`, middle-click, right-click menu, and browser Back/Forward | Native HTML semantics vs. bridged runtime events |
| **Input, Selection & Web APIs** | Emulated input/scroll layer; weaker CJK IME, cross-message text selection, clipboard image paste, drag-and-drop, and file export ergonomics | Native `<textarea>` (`isComposing` guard, `Enter`/`Shift+Enter`), native text selection, clipboard image paste, drag-and-drop files, and `Blob` `.md`/`.json` downloads | Direct DOM & Web Platform APIs |
| **SEO / GEO / AI Agents** | Empty client shell requiring ad-hoc `<noscript>` patches; crawlers cannot index real page structure without JS | Full semantic zero-JS SSR HTML + `SoftwareApplication` & `FAQPage` JSON-LD + `/llms.txt` + `/releases.json` + `/sitemap.xml` | Static pre-rendering vs. WASM client mount |
| **Capability Honesty** | Desktop-only defaults leaked onto Web (e.g., green-dot local `Qwen3.5-9B`, clipped desktop notification icon, 4 redundant download banners on one viewport) | Strictly Web-capable providers & 5G Desktop Relay only; honest `Preview Mode` before API keys are added | Purpose-built Web boundary prevents desktop leakage |

**When `nsh --target web` still makes sense**: Internal tools with no SEO/GEO needs where reusing a complex desktop UI verbatim outweighs bundle size and native browser link/DOM ergonomics.

## Implementation Highlights

- **Pure Web-Native Stoa Workbench (`/`, 52.6 KB JS + 448 KB CSS, 18 total dist files)**:
  - `site/public/workbench.html`: Monochrome Editorial shell aligned 1:1 with `/download` (`ranui` semantic tokens, `Ysabeau Variable` + `Newsreader` italic + `Maple Mono`, zero-flash `data-ran-theme`, whisper-quiet topbar, responsive desktop sidebar + mobile slide-over drawer, full zero-JS SSR HTML + `SoftwareApplication` & `FAQPage` JSON-LD).
  - `site/src/web-providers.ts`: Direct browser SSE streaming for Cloud BYOK providers (`OpenRouter` with 1-click browser OAuth PKCE, `OpenAI`, `Anthropic` via official `anthropic-dangerous-direct-browser-access` header, `Google Gemini`, `DeepSeek` with reasoning stream, `Custom`), 5G Desktop Relay (`stoa://pair?...` link parser), and an honest `Preview Mode` (never displaying fake local `Qwen3.5-9B`).
  - `site/src/web-markdown.ts`: Zero-dependency safe Markdown renderer with fenced code block language headers, 1-click Copy buttons, and collapsible `<details>` reasoning blocks.
  - `site/src/web-app.ts`: Full Web-native interactions — real `<a href="/download">` links, `⌘K` Command & Thread Search palette, `⌘N` / `⌘\` / `⌘,` / `Esc` shortcuts, native `<textarea>` with `isComposing` IME handling, drag-and-drop & clipboard image/file attachments, `.md` & `.json` browser downloads, and shared `ranui/theme` + `stoa-lang` persistence with `/download`.
- **Unified Build (`site/scripts/build.ts`)**:
  - Builds `/` (`web-app.ts`) and `/download/` (`main.ts`) purely with Bun + TypeScript and enforces `< 1 MB` single-bundle size limits on both routes.

## Verification

- `cd site && bun run deploy` succeeded (`stoa.chaxus.com`, Version `cee2cd08-829d-409d-84d2-1c5e2ca5ecef`, 18 files uploaded).
- Live verified in Chrome DevTools MCP: zero console errors, honest `Preview · Add API Key` model switcher, model popover opens cleanly, and clicking `Download / 下载客户端` navigates natively to `https://stoa.chaxus.com/download/`.
- `bun scripts/verify-quality.ts`, `nsh check`, and `nsh test` all passed.
