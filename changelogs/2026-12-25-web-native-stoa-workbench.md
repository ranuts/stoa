# 2026-12-25 — Web-Native Stoa Workbench at `/` (Replacing 7.4 MB `nsh.wasm`)

## Why

Compiling the native NSH workbench with `nsh package --target web` shipped a ~7.4 MB QuickJS WASM + binary payload (`nsh.wasm` 5.35 MB + `syntaxes.bin` 921 KB + `math.bin` 230 KB + `app.js` 895 KB) with three concrete Web UX regressions:
1. Clicking download buttons called `openUrl()` asynchronously across the WASM bridge into `window.open(..., "_blank")`, which browsers blocked as popups instead of performing real `<a href="/download">` navigation.
2. Desktop model fallback displayed local `Qwen3.5-9B` with a green dot even though local GGUF inference cannot run in a browser, alongside 4 duplicate download banners on a single viewport.
3. Zero-JS SSR, native `<textarea>` CJK IME, native text selection, drag-and-drop/paste attachments, and `<a href>` link ergonomics were emulated rather than browser-native.

## Highlights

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
