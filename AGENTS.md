# Stoa Repository Guidelines (`AGENTS.md`)

This file defines mandatory repository conventions for AI agents and contributors working on `ranuts/stoa`.

## 0. Runtime & Tooling: Bun Only (Do NOT Use Node.js / npm)

- This repository is **100% Bun + TypeScript** (with `nsh` for native app checks/tests/builds). **Do NOT use `node`, `npm`, `npx`, `yarn`, or `pnpm`** for scripts, package installs, verification, or tooling.
- `nsh` must be 0.12.0 or newer (`nsh --version`): `nsh-extra` and the source use APIs older versions lack. CI pins the exact version in `.github/workflows/build-all.yml` and `publish-ota.yml`; keep both the same.
- Always use `bun install`, `bun run ...`, and `bun <script.ts>` (and `bun.lock` as the sole lockfile).
- Never create `.js`, `.mjs`, or `.cjs` files, and never introduce Node-specific toolchains or `package-lock.json` (`scripts/verify-quality.ts` mechanically rejects stray JS files).
- For embedded subprocess scripts (e.g. Local Gateway / Neural TTS), always start them with `spawnJsRuntime()` in `apps/stoa/src/platform.ts`, which prefers `bun`.
- The Local Gateway's source is `apps/gateway/`. `apps/stoa/src/gateway-script.ts` is generated from it: run `bun apps/gateway/build.ts` after a change, and never edit the generated file.
- Monorepo layout: deployables live under `apps/` (`apps/stoa`, `apps/gateway`, `apps/relay`, `apps/site`, `apps/ota`) and runtime-agnostic shared packages live under `packages/` (`@stoa/core`, `@stoa/inference`, `@stoa/eval`).

## 1. Changelog Requirement (Mandatory for `feat` / `fix` / `perf` / `refactor`)

Every feature, optimization, security hardening, or non-trivial bugfix commit **MUST** record what changed in `changelogs/`:

1. Create a dated Markdown note: `changelogs/YYYY-MM-DD-<kebab-slug>.md` summarizing highlights, affected files, and verification results.
2. Add a matching entry at the **top** of the table in `changelogs/README.md`.
3. Pure `docs`/`chore`/typo commits may skip creating a new changelog entry.

## 2. Pre-Commit Quality Gate

Before committing or claiming work is complete, always run and confirm passing output for:

```bash
bun run verify:all
```

It type-checks everything and runs every test suite, several at a time, and prints the output of what fails (`scripts/verify-all.ts` has the list; add new suites there). It needs nsh 0.12.0 or newer. The pre-push hook in `.githooks/` runs it before each push; `bun install` turns the hook on. The hook checks the working tree, so push with everything committed.

For release or structural changes, also verify `bun run build`.

`scripts/verify-quality.ts` mechanically enforces:
- Locale key parity between `apps/stoa/locales/en.json` and `apps/stoa/locales/zh-CN.json`
- Version parity between `apps/stoa/nsh.json`, `apps/stoa/package.json`, and root `package.json`
- Valid frontmatter in bundled `apps/stoa/skills/*/SKILL.md`
- Bidirectional parity between `changelogs/*.md` files and `changelogs/README.md` index links
- Zero TypeScript type escapes (`@ts-ignore`, `@ts-expect-error`, `as any`) across `apps/stoa`, `apps/gateway`, `apps/relay`, and `packages/*`
- Zero legacy `.js` / `.mjs` / `.cjs` files (100% Bun + TypeScript)
- Zero Tailwind CSS arbitrary-value JIT syntax (`[...]`) — standard Tailwind design tokens only
- `apps/stoa/src/gateway-script.ts` matching the sources in `apps/gateway/`
- Zero `nsh` / `process` / `apps/` imports inside pure packages (`packages/core`, `packages/inference`)

## 3. Git & Commit Conventions

- Remote is GitHub (`github.com/ranuts/stoa`); treat everything pushed there as readable by anyone: **always write commit messages, PR titles, and changelogs in English**.
- Use Conventional Commits with a single scope: `<type>(<scope>): <description>` (e.g., `feat(stoa): ...`, `fix(voice): ...`, `perf(ui): ...`, `chore(repo): ...`).
- Never stage unrelated untracked or in-progress user files blindly; stage only files belonging to the current task.
- Never bypass hooks with `--no-verify`.

## 4. Architecture & Security Invariants

- **Design System (`DESIGN.md`)**: Always follow `DESIGN.md` for color tokens, Liquid Glass elevation tiers, dynamic `titleBar()` / `safeArea()` insets, 44pt mobile touch targets, and anti-patterns (no heavy opaque fills over `glassEffect`, no ghosting transparent overlays).
- **Zero type escapes**: keep `@ts-ignore`, `@ts-expect-error`, and `as any` at zero.
- **Standard Tailwind CSS tokens only (Zero JIT arbitrary syntax)**: never use Tailwind arbitrary-value bracket syntax (e.g. `text-[13px]`, `rounded-[10px]`, `w-[384px]`, `bg-accent/[0.04]`, `active:scale-[0.96]`). Always use standard Tailwind design tokens (`text-sm`, `text-xs`, `rounded-xl`, `w-96`, `bg-accent/5`, `active:scale-95`, etc.).
- **Fine-grained `nsh` reactivity**: memoize derived row/list signals with `computed()`, always provide stable `key` props on `<Each>`, and batch multi-signal hydration/preset updates with `batch()`.
- **Security boundaries**:
  - Local Gateway (`apps/gateway/` & `apps/stoa/src/gateway.ts`) must never use wildcard CORS (`*`), must validate `Host`/block cross-origin browser `Origin` requests, and must pass secrets via `stdin` (never CLI args).
  - Mutating local & external tools (`chrome__*`, `gmail__*`, `mcp__*`) must be filtered in `readonly` mode and gated by HITL approval in `ask` mode.
  - Filesystem tools must resolve symlinks component-by-component and enforce both sensitive-path and workspace containment checks.
  - All outbound Cloud API requests must pass through centralized secret masking (`packages/core/src/secret-mask.ts`).
