# Mobile Flagship Craft Polish: Floating Pill Composer, Editorial Bubbles & Airy Onboarding

**Date**: 2026-12-25  
**Scope**: `polish(mobile)`

## Highlights

1. **Floating Pill Mobile Composer (`src/components/Composer.tsx`)**
   - Tightened mobile padding (`px-3.5 pt-2.5 pb-2`) and hid the redundant bottom AI disclaimer strip on mobile to free 20px of clean thumb-zone breathing room.
2. **Editorial Mobile Reading Typography (`src/components/MessageList.tsx`)**
   - Refined mobile user bubbles to `rounded-3xl rounded-tr-md bg-secondary border border-border/60` alongside `px-4 py-5` mobile reading margins.
3. **Zero-Scroll Airy First-Run Onboarding & Soft OLED Settings (`WelcomeStage.tsx`, `EngineDrawer.tsx`)**
   - Removed nested gray instruction boxes from the mobile onboarding card in favor of generous whitespace, `rounded-3xl` cards, and a full-pill `rounded-full` accent CTA.
   - Softened mobile Settings Home card borders (`border-border/60`) and increased section breathing room (`gap-6`).

## Verification

- `bun scripts/verify-quality.ts`, `nsh check`, `nsh test` (`77/77` tests), `nsh build`, `nsh package --target android --abi arm64-v8a`, `bash scripts/package-macos.sh` — all pass
