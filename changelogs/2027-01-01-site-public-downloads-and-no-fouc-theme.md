# Site Download Page Redesign, Public Multi-Platform Releases & Zero-Flash Theme Boot

**Date**: 2027-01-01

## Summary

1. **Public multi-platform downloads & Android APK QR (`apps/site/src/content.ts`, `apps/site/src/main.ts`, `apps/site/scripts/build.ts`, `README.md`, `README.zh-CN.md`)**:
   - Flipped `DOWNLOADS_PUBLIC` to `true` so `stoa.chaxus.com/download/`, `/releases.json`, and `/llms.txt` expose direct download links for `Stoa-android.apk`, `Stoa-macos.dmg`, `Stoa-windows-x64.zip`, and `Stoa-linux-x64.tar.gz`, hydrated live with GitHub Releases metadata and file sizes.
   - Generated a crisp build-time vector QR code (`/download/android-apk-qr.svg`) via Stoa's zero-dependency ISO/IEC 18004 QR encoder (`apps/stoa/src/qr.ts`) pointing directly to the latest Android APK so desktop visitors can scan and install on Android immediately.
   - Removed the obsolete private-repository warning from `README.md` and `README.zh-CN.md`.
2. **Architectural Bento download page redesign (`apps/site/public/index.html`, `apps/site/src/main.ts`)**:
   - Upgraded from a narrow 740px blog column to a 1080px precision architectural layout (Linear × Raycast × Vercel aesthetic): subtle radial ambient lighting, glassmorphic sticky header, grotesque sans + monospace typography, sculptural centered hero with live release pill, OS-detected primary CTA + desktop Android APK quick CTA, and one-click copyable `curl` installer bar.
   - Replaced flat text rows with a 3-column Desktop Bento Grid (`macOS`, `Windows`, `Linux`), an asymmetric Mobile Companion split card (`Android` with capability chips + scannable APK QR, `iOS` Xcode build card), a SHA-256 verification bar, a framed app preview stage with interactive Dark/Light screenshot switcher, a 6-card Architecture Bento grid, and a 2-column FAQ accordion.
3. **Eliminated light-to-dark flash on reload (`apps/site/public/index.html`, `apps/site/public/workbench.html`, `apps/site/scripts/build.ts`)**:
   - Added `<meta name="color-scheme" content="light dark">` and dark/light `theme-color` meta tags at the top of `<head>`.
   - Injected a synchronous pre-paint inline boot script reading `localStorage["ran-theme"]` and `localStorage["stoa-lang"]` before `<style>` and `<body>` paint, authorized via an auto-computed exact `'sha256-...'` hash in `dist/_headers` CSP (preserving strict `script-src` without `'unsafe-inline'`).
   - Moved external font-only stylesheets (`main.css` / `web-app.css`) after the critical inline `<style>`.

## Verification
- Built `apps/site` with `bun run build` (verified `android-apk-qr.svg`, `Stoa-android.apk`, `Stoa-macos.dmg`, theme boot script, `color-scheme`, and CSP hash injection)
- Passed `bun run verify:all` (12/12 checks)
- Deployed live to `https://stoa.chaxus.com` via Wrangler and verified live `/download/` rendering, headers, and zero flash
