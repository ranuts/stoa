# Mobile-Native UX Overhaul & Dark-Mode Input Contrast Fix

**Date**: 2026-12-25  
**Scope**: `feat(mobile)` / `fix(ui)`

## Highlights

1. **Dark-Mode Input Placeholder & Surface Contrast Fix**
   - Added explicit `placeholder:text-muted-foreground` across all 30 `<Input>` elements in 17 components so Android/iOS native dark-mode placeholders remain crisp and legible instead of falling back to near-black hint text.
   - Raised disabled Send button contrast (`bg-secondary border border-border`) in `Composer.tsx`.

2. **Mobile-Native Chat Shell, Centered TopBar Pill & Bottom-Pinned Composer**
   - Pinned `Composer` to the bottom thumb zone on mobile even on empty threads (`App.tsx` + `WelcomeStage.tsx`), eliminating the giant dark void above the keyboard.
   - Rebuilt mobile `TopBar.tsx` with `[Sidebar]`, centered interactive **Model / Desktop Status Pill**, and right-aligned `[New Chat]` + `[Notifications Bell]`.
   - Decluttered mobile `Composer.tsx` with concise `Message Stoa…` / `发消息…` placeholder, a single `+` button opening a thumb-friendly sheet containing Web Search, Deep Thinking, Permission Mode, Images, and Files (`ComposerPopovers.tsx`), and active-only mode chips.

3. **Mobile-Native Master-Detail Settings & Bottom-Sheet HITL Modals**
   - Replaced the truncated horizontal scrolling tab strip in `EngineDrawer.tsx` on mobile with an iOS / Material 3 **Inset Grouped Master-Detail** navigation (Settings Home with 48px rows & live summaries → Push Detail screen with `< Settings` back button), automatically hiding desktop-only tabs.
   - Converted `ApprovalModal.tsx` and `AskUserModal.tsx` on mobile into bottom-anchored native **Bottom Sheets** with drag handles and safe-area / keyboard avoidance.

## Verification

- `bun scripts/verify-quality.ts` — pass (zero Tailwind arbitrary JIT tokens, full locale & changelog parity)
- `nsh check` & `nsh test` — pass (77/77 tests)
- `nsh build` & `bash scripts/package-macos.sh` — pass
