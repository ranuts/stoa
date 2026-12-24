# 2026-12-24 · Ship P1: Multimodal Image OCR, macOS Menu Bar Tray & Global Quick Ask

## Background

Implemented P1 of the Stoa roadmap so users can trigger Stoa from any macOS app without context-switching and leverage 4B/9B/12B `mmproj` offline vision directly via image picker or clipboard screenshots.

## Options & Decisions

- **Global hotkey choice (`mod+shift+k` / `⌘⇧K`)**: Avoided `⌘+Space` (Spotlight) and `⌥+Space` (macOS input source switching) so registration succeeds reliably out of the box.
- **Native multimodal pipeline**: Encodes picked (`Picker.pickImages`) and pasted (`Clipboard.readImage`) images into base64 `data:<mime>;base64,...` URIs in `src/images.ts` and emits standard OpenAI `image_url` content parts in `src/client.ts` for `llama-server`.
- **Floating Quick Ask panel**: Mounted `<QuickAskPanel />` using NSH's `<Window id="quick-ask" kind="panel" level="floating" closeOnEscape>` with independent `AbortController`, image paste, live `tok/s` telemetry, and one-click Copy.

## File-Level Diff

- `src/types.ts`: Added `ImageAttachment` and optional `images` on `ChatMessage`.
- `src/images.ts`: Added `bytesToBase64`, `makeDataUrl`, `pickLocalImages`, and `pasteClipboardImage`.
- `src/client.ts`: Upgraded `streamChat` to serialize multimodal `image_url` content arrays when user messages contain image attachments.
- `src/QuickAsk.tsx`: New floating Quick Ask window component with image paste/pick, streaming output, and Copy.
- `App.tsx`: Wired `Tray.set(...)`, `GlobalShortcut.register("mod+shift+k", ...)`, composer `+ Img` / `Paste` buttons + thumbnail chips, chat bubble thumbnails, and `<QuickAskPanel />`.
- `App.test.tsx`, `README.md`, `changelogs/README.md`: Added base64/dataUrl & P1 UI tests and updated roadmap/changelogs.

## Verification

- `nsh check`: 0 TypeScript errors.
- `nsh test`: 3/3 tests passed.
- `nsh build`: bundled cleanly to `.nsh/out` bytecode.
