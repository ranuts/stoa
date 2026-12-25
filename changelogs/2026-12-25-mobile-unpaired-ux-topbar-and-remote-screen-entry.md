# Fix Mobile Unpaired Composer, Detached Model Dropdown, Pairing Hierarchy & Remote Screen Entry

## Highlights

- **Hide dead Composer during mobile unpaired onboarding (`App.tsx`)**: On mobile empty threads when neither a Desktop Companion nor a Cloud API key is configured, hide the bottom `<Composer>` so users are never shown an unusable chat box on the welcome screen. As soon as a desktop is paired or a cloud API key is saved, the floating-pill Composer appears automatically.
- **Fix detached TopBar model dropdown & hide desktop GGUFs on mobile (`TopBar.tsx`, `ComposerPopovers.tsx`)**:
  - Tapping the centered mobile `TopBar` pill previously opened `ComposerPopovers` anchored at the bottom of the screen and displayed 6.9 GB–16.2 GB desktop GGUF download lists.
  - Now, when unpaired & unconfigured, the top pill displays a 1-tap **Connect Computer** (`连接电脑`) action that jumps straight to pairing; when a Cloud API is configured, it opens the Cloud Models tab directly; and `ComposerPopovers` hides local GGUFs completely when `!desktop`.
- **De-clutter Mobile `NetworkTab.tsx` & clarify System Camera QR scanning (`WelcomeStage.tsx`, `NetworkTab.tsx`)**:
  - Because `nsh` does not expose an in-app live camera/QR API while `nsh.json` registers the `stoa://` URL scheme, surface a concise 1-line hint telling users to scan the desktop QR code directly with their phone's built-in Camera to auto-launch and pair Stoa (or paste the pairing link in 1 tap).
  - Remove the duplicate `SettingsPageHeader` (and desktop gateway jargon) and redundant section label on mobile `NetworkTab`, replacing the boxed 3-step wall with a single clean card.
- **Promote UU-style Remote Screen entry (`NetworkTab.tsx`, `SettingsHost.tsx`)**: Add a direct **Open Remote Screen & Control** (`打开远程桌面（看屏与操控）`) CTA inside `NetworkTab` whenever connected, complementing the `TopBar` Remote Screen pill.

## Affected Files

- `App.tsx`
- `src/components/TopBar.tsx`
- `src/components/ComposerPopovers.tsx`
- `src/components/WelcomeStage.tsx`
- `src/components/SettingsHost.tsx`
- `src/components/settings/shared.tsx`
- `src/components/settings/NetworkTab.tsx`
- `locales/en.json`
- `locales/zh-CN.json`

## Verification

- `bun scripts/verify-quality.ts`: all 12 gates pass
- `rm -f .nsh/tsc.tsbuildinfo && nsh check`: 0 errors
- `nsh test`: 77/77 tests pass
- `nsh package --target android --abi arm64-v8a`: rebuilt `.nsh/out/Stoa.apk`
