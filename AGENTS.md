# Stoa Repository Guidelines (`AGENTS.md`)

This file defines mandatory repository conventions for AI agents and contributors working on `chaxus/stoa`.

## 0. Runtime & Tooling: Bun Only (Do NOT Use Node.js / npm)

- This repository is **100% Bun + TypeScript** (with `nsh` for native app checks/tests/builds). **Do NOT use `node`, `npm`, `npx`, `yarn`, or `pnpm`** for scripts, package installs, verification, or tooling.
- `nsh` must be 0.11.0 or newer (`nsh --version`): the source uses APIs older versions lack. CI pins the exact version in `.github/workflows/build-all.yml` and `publish-ota.yml`; keep both the same.
- Always use `bun install`, `bun run ...`, and `bun <script.ts>` (and `bun.lock` as the sole lockfile).
- Never create `.js`, `.mjs`, or `.cjs` files, and never introduce Node-specific toolchains or `package-lock.json` (`scripts/verify-quality.ts` mechanically rejects stray JS files).
- For embedded subprocess scripts (e.g. Local Gateway / Neural TTS), always start them with `spawnJsRuntime()` in `src/platform.ts`, which prefers `bun`.
- The Local Gateway's source is `gateway/`. `src/gateway-script.ts` is generated from it: run `bun gateway/build.ts` after a change, and never edit the generated file.

## 1. Changelog Requirement (Mandatory for `feat` / `fix` / `perf` / `refactor`)

Every feature, optimization, security hardening, or non-trivial bugfix commit **MUST** record what changed in `changelogs/`:

1. Create a dated Markdown note: `changelogs/YYYY-MM-DD-<kebab-slug>.md` summarizing highlights, affected files, and verification results.
2. Add a matching entry at the **top** of the table in `changelogs/README.md`.
3. Pure `docs`/`chore`/typo commits may skip creating a new changelog entry.

## 2. Pre-Commit Quality Gate

Before committing or claiming work is complete, always run and confirm passing output for:

```bash
bun scripts/verify-quality.ts
nsh check
nsh test
```

For release or structural changes, also verify `nsh build`.

`scripts/verify-quality.ts` mechanically enforces:
- Locale key parity between `locales/en.json` and `locales/zh-CN.json`
- Version parity between `nsh.json` and `package.json`
- Valid frontmatter in bundled `skills/*/SKILL.md`
- Bidirectional parity between `changelogs/*.md` files and `changelogs/README.md` index links
- Zero TypeScript type escapes (`@ts-ignore`, `@ts-expect-error`, `as any`)
- Zero legacy `.js` / `.mjs` / `.cjs` files (100% Bun + TypeScript)
- Zero Tailwind CSS arbitrary-value JIT syntax (`[...]`) — standard Tailwind design tokens only

## 3. Git & Commit Conventions

- Remote is GitHub (`github.com/chaxus/stoa`); treat everything pushed there as readable by anyone: **always write commit messages, PR titles, and changelogs in English**.
- Use Conventional Commits with a single scope: `<type>(<scope>): <description>` (e.g., `feat(stoa): ...`, `fix(voice): ...`, `perf(ui): ...`, `chore(repo): ...`).
- Never stage unrelated untracked or in-progress user files blindly; stage only files belonging to the current task.
- Never bypass hooks with `--no-verify`.

## 4. Architecture & Security Invariants

- **Zero type escapes**: keep `@ts-ignore`, `@ts-expect-error`, and `as any` at zero.
- **Standard Tailwind CSS tokens only (Zero JIT arbitrary syntax)**: never use Tailwind arbitrary-value bracket syntax (e.g. `text-[13px]`, `rounded-[10px]`, `w-[384px]`, `bg-accent/[0.04]`, `active:scale-[0.96]`). Always use standard Tailwind design tokens (`text-sm`, `text-xs`, `rounded-xl`, `w-96`, `bg-accent/5`, `active:scale-95`, etc.).
- **Fine-grained `nsh` reactivity**: memoize derived row/list signals with `computed()`, always provide stable `key` props on `<Each>`, and batch multi-signal hydration/preset updates with `batch()`.
- **Security boundaries**:
  - Local Gateway (`src/gateway.ts`) must never use wildcard CORS (`*`), must validate `Host`/block cross-origin browser `Origin` requests, and must pass secrets via `stdin` (never CLI args).
  - Mutating local & external tools (`chrome__*`, `gmail__*`, `mcp__*`) must be filtered in `readonly` mode and gated by HITL approval in `ask` mode.
  - Filesystem tools must resolve symlinks component-by-component and enforce both sensitive-path and workspace containment checks.
  - All outbound Cloud API requests must pass through centralized secret masking (`src/secret-mask.ts`).
