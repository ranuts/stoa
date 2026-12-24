# 2026-12-24 · DeepSeek Harness Inspired Resilience, Secret Masking, Slash Commands & Lucide UI

## Background
After auditing `deepseek-harness` (`dsh-v0.4.0-alpha.1`), we adopted its highest-leverage runtime resilience and client UX patterns while keeping Stoa's zero-Electron 25 MB native NSH shell.

## Changes Made
1. **Runtime Resilience Triad (`src/harness.ts`, `src/secret-mask.ts`, `App.tsx`)**:
   - **Two-Phase Context Overflow Auto-Retry**: Detects canonical `exceeds the available context size` / `context_length_exceeded` errors, aggressively compacts conversation history in-place, notifies the user, and retries automatically.
   - **Tool Output Spill (`spillAndCompactToolOutput`)**: Oversized tool outputs (`> 2,400` chars) spill their full raw payload to `${dataDir}/spills/` while returning a compact excerpt + path so local 16K–32K contexts never flood.
   - **Repeat-Call Guard (`RepeatCallGuard`)**: Stops local 9B/12B models from spinning on identical repeated `(tool, args)` calls with a clean advisory directive.
2. **Cloud Secret Masking (`src/secret-mask.ts`)**:
   - Automatically redacts OpenAI/GitHub/Google/AWS/PEM private keys before outbound Cloud API requests (100% local turns remain untouched).
3. **Inline `/` Slash Command Palette (`src/commands.ts`, `App.tsx`)**:
   - Typing `/` opens a floating `R12` command menu (`/new`, `/compact`, `/thinking`, `/models`, `/export`, `/clear`, `/stop`) with Lucide icons and instant execution.
4. **Lucide Monochrome Icon Set & Native Craft (`assets/icons/*.svg`, `src/components/Icon.tsx`)**:
   - Replaced all inconsistent Unicode/Emoji glyphs with 20 official Lucide monochrome SVGs tinted dynamically via `ranui` Light/Dark tokens, adopted `font-weight <= 500`, `R8–R24` radius scale, native Apple `<Switch>` controls, multiline `Shift+Return` Composer, hover/press transitions, floating overlay Toast, and a subtle top-right Context Occupancy indicator.

## Verification
- `nsh check`: 0 errors.
- `nsh test`: `9/9` passed (including `RepeatCallGuard`, `maskSecretsForCloud`, `isContextOverflowError`, and `matchSlashCommands`).
- `scripts/package-macos.sh` + `scripts/package-dmg.sh`: Rebuilt `/Applications/Stoa.app` and `.nsh/out/Stoa-macos.dmg`.
