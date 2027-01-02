import * as fs from "fs/promises";
import os from "os";
import process, { type ChildProcess, run, spawn } from "process";
import { sha256Hex } from "./gateway-credentials";
import { getRuntimeBinDir } from "./runtime-installer";

export type StoaPlatform = "macos" | "windows" | "linux" | "ios" | "android";

export function detectPlatform(): StoaPlatform {
  const p = (process.platform || "").toLowerCase();
  if (p === "macos" || p === "windows" || p === "linux" || p === "ios" || p === "android") {
    return p;
  }
  // An unknown system gets the version without programs, files or a menu bar
  return "android";
}

export function isDesktopPlatform(p: StoaPlatform = detectPlatform()): boolean {
  return p === "macos" || p === "windows" || p === "linux";
}

export function isMobilePlatform(p: StoaPlatform = detectPlatform()): boolean {
  return p === "ios" || p === "android";
}

/**
 * Returns the OS home directory, or `""` on platforms without one (such as Android,
 * where NSH's `os.homedir()` throws when no native home directory is configured).
 */
export function safeHomedir(): string {
  try {
    return os.homedir();
  } catch {
    return process.env.HOME ?? "";
  }
}

/** PowerShell treats ASCII `'` and Unicode curly single quotes (`\u2018`–`\u201B`) as single-quote delimiters. */
export function escapePsSingle(val: string): string {
  return val
    .replaceAll("\0", "")
    .replaceAll("'", "''")
    .replaceAll("\u2018", "\u2018\u2018")
    .replaceAll("\u2019", "\u2019\u2019")
    .replaceAll("\u201A", "\u201A\u201A")
    .replaceAll("\u201B", "\u201B\u201B");
}

/** Replaces any character outside `[A-Za-z0-9_-]` with `_` for safe filename slugs. */
export function sanitizeSlug(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const c = raw.charCodeAt(i);
    const ok =
      (c >= 48 && c <= 57) ||
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      c === 95 ||
      c === 45;
    out += ok ? raw[i] : "_";
  }
  return out;
}

/** Normalizes slashes, trims trailing slashes, and canonicalizes Windows drive-letter casing. */
export function normalizeFsPath(p: string): string {
  const s = p.trim().replaceAll("\\", "/").replace(/\/+$/, "");
  if (/^[a-zA-Z]:(?:\/|$)/.test(s)) {
    return `${s[0].toUpperCase()}${s.slice(1)}`;
  }
  return s;
}

/** True when folder `a` equals `b` or either lies inside the other (Windows slash/case safe). */
export function pathsOverlap(a: string, b: string): boolean {
  const na = normalizeFsPath(a);
  const nb = normalizeFsPath(b);
  if (!na || !nb) return false;
  const win = /^[A-Z]:(?:\/|$)/.test(na) && /^[A-Z]:(?:\/|$)/.test(nb);
  const x = `${win ? na.toLowerCase() : na}/`;
  const y = `${win ? nb.toLowerCase() : nb}/`;
  return x.startsWith(y) || y.startsWith(x);
}

export function quickAskShortcutLabel(p: StoaPlatform = detectPlatform()): string {
  return formatShortcut("⌘⇧K", p);
}

/**
 * Formats a macOS-canonical shortcut string (using `⌘`, `⌃`, `⇧`, `⌫`) for the
 * target OS (`Ctrl+`, `Shift+`, `Backspace` on Windows/Linux).
 */
export function formatShortcut(combo: string, p: StoaPlatform = detectPlatform()): string {
  if (p === "macos") return combo;
  return combo
    .replaceAll("⌘", "Ctrl+")
    .replaceAll("⌃", "Ctrl+")
    .replaceAll("⇧", "Shift+")
    .replaceAll("⌫", "Backspace");
}

/**
 * Formats an inline environment-prefixed CLI command for the host shell
 * (POSIX `K=V cmd` on macOS/Linux, PowerShell `$env:K='V'; cmd` on Windows).
 */
export function formatEnvCommand(
  env: Record<string, string>,
  command: string,
  p: StoaPlatform = detectPlatform(),
): string {
  const entries = Object.entries(env);
  if (p === "windows") {
    const assigns = entries
      .map(([k, v]) => `$env:${k}='${escapePsSingle(v)}'`)
      .join("; ");
    return assigns ? `${assigns}; ${command}` : command;
  }
  const assigns = entries.map(([k, v]) => `${k}=${v}`).join(" ");
  return assigns ? `${assigns} ${command}` : command;
}

export type SystemAppKind = "file-manager" | "terminal" | "editor" | "browser";

/** Builds a safe Windows PowerShell `-Command` string for opening a path in a system app. */
export function buildWindowsOpenCommand(kind: SystemAppKind, targetPath: string): string {
  const escaped = escapePsSingle(targetPath);
  if (kind === "terminal") return `Start-Process powershell -WorkingDirectory '${escaped}'`;
  if (kind === "editor") return `Start-Process code -ArgumentList '${escaped}'`;
  return `Start-Process -FilePath '${escaped}'`;
}

/** Wraps non-granted absolute Unix binary paths via `/usr/bin/env` so nsh process allowlist permits them. */
export function toUnixExecCommand(
  bin: string,
  args: string[],
  grantedPaths?: ReadonlySet<string>,
): { cmd: string; args: string[] } {
  if (bin.startsWith("/") && (!grantedPaths || !grantedPaths.has(bin))) {
    return { cmd: "/usr/bin/env", args: [bin, ...args] };
  }
  return { cmd: bin, args };
}

/** Opens a directory or file in the host OS file manager, terminal, editor, or browser. */
export function openInSystemApp(
  kind: SystemAppKind,
  targetPath: string,
  p: StoaPlatform = detectPlatform(),
): void {
  try {
    if (p === "macos") {
      if (kind === "terminal") spawn("/usr/bin/open", ["-a", "Terminal", targetPath], { lines: true });
      else if (kind === "editor") spawn("/usr/bin/open", ["-a", "Visual Studio Code", targetPath], { lines: true });
      else spawn("/usr/bin/open", [targetPath], { lines: true });
      return;
    }
    if (p === "windows") {
      spawn("powershell.exe", ["-NoProfile", "-Command", buildWindowsOpenCommand(kind, targetPath)], {
        lines: true,
      });
      return;
    }
    if (p === "linux") {
      if (kind === "editor") spawn("code", [targetPath], { lines: true });
      else if (kind === "terminal") spawn("x-terminal-emulator", ["--working-directory", targetPath], { lines: true });
      else spawn("xdg-open", [targetPath], { lines: true });
    }
  } catch {
    // ignore if helper app is not installed
  }
}

/** The runtimes nsh.json lets the app start by this exact name; any other path goes through `env`. */
const GRANTED_RUNTIMES = {
  unix: [
    "/opt/homebrew/bin/bun",
    "/usr/local/bin/bun",
    "/usr/bin/bun",
    "bun",
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node",
    "node",
  ],
  windows: ["bun.exe", "node.exe"],
};
const grantedRuntimes = (platform: StoaPlatform) =>
  GRANTED_RUNTIMES[platform === "windows" ? "windows" : "unix"];

const isBun = (bin: string) => /(^|[\\/])bun(\.exe)?$/i.test(bin);

/**
 * Starts a program Windows does not let the app start by its own path, or one that is a `.cmd` file.
 * `cmd.exe` reads the whole line as a command, and `call` and a `.cmd` file read it again, each with
 * its own rules for escaping, so text that would mean something to them is refused.
 * When `program` itself contains whitespace (e.g. `C:\Users\First Last\...`), delegates to PowerShell
 * single-quoted literals (`& 'program' 'arg'...`) so `cmd.exe /c call` does not split the executable path.
 */
export function windowsLauncher(program: string, args: string[]): { cmd: string; args: string[] } {
  const special = [program, ...args].join(" ").match(/[&|<>^%!"\r\n\0]/)?.[0];
  if (special) {
    // The argument itself may be a secret
    const shown = /[\r\n\0]/.test(special) ? "a line break" : special;
    throw new Error(`On Windows, a command and its arguments cannot contain ${shown}`);
  }
  const normalizedProgram = program.replaceAll("/", "\\");
  if (/\s/.test(normalizedProgram)) {
    const quoted = [normalizedProgram, ...args].map((a) => `'${escapePsSingle(a)}'`).join(" ");
    return { cmd: "powershell.exe", args: ["-NoProfile", "-Command", `& ${quoted}`] };
  }
  return { cmd: "cmd.exe", args: ["/d", "/c", "call", normalizedProgram, ...args] };
}

/**
 * Safely invokes a Windows program with arbitrary arguments (including `&`, `%`, spaces,
 * or query URLs) via PowerShell single-quoted literals so `cmd.exe` never parses them.
 */
export function windowsPsExec(program: string, args: string[]): { cmd: string; args: string[] } {
  for (const part of [program, ...args]) {
    if (part.includes("\0")) {
      throw new Error("On Windows, a command and its arguments cannot contain NUL bytes");
    }
  }
  const normalizedProgram = program.replaceAll("/", "\\");
  const quoted = [normalizedProgram, ...args].map((a) => `'${escapePsSingle(a)}'`).join(" ");
  return {
    cmd: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-Command", `& ${quoted}`],
  };
}

/**
 * How to run a script in Bun or Node. `script` is its inline source unless `asFile` is true
 * (always on Windows, and on Unix for large bundles that would exceed Linux's 128 KiB `MAX_ARG_STRLEN`).
 */
export function jsRuntimeCommand(
  bin: string,
  script: string,
  platform: StoaPlatform = detectPlatform(),
  asFile = platform === "windows",
): { cmd: string; args: string[] } {
  const isGranted = grantedRuntimes(platform).includes(bin);
  if (platform === "windows") {
    return isGranted ? { cmd: bin, args: [script] } : windowsLauncher(bin, [script]);
  }
  const args = asFile ? [script] : isBun(bin) ? ["-e", script] : ["--input-type=module", "-e", script];
  return isGranted ? { cmd: bin, args } : { cmd: "/usr/bin/env", args: [bin, ...args] };
}

/** Newest first. */
export function compareVersionsDesc(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/i, "").split(".").map((n) => Number.parseInt(n, 10) || 0);
  const [pa, pb] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** The `bin` folders of the Node versions nvm installed, newest first. */
export async function nvmBinDirs(): Promise<string[]> {
  const home = safeHomedir();
  if (!home) return [];
  const dir = `${home}/.nvm/versions/node`;
  const versions = await fs.readdir(dir).catch((): string[] => []);
  return versions.sort(compareVersionsDesc).map((v) => `${dir}/${v}/bin`);
}

/** PATH for programs the user installed; an app started from the desktop does not get theirs. */
export async function userProgramPath(): Promise<string> {
  const hostPath = process.env.PATH ?? "";
  if (detectPlatform() === "windows") {
    const home = safeHomedir();
    const appData = process.env.APPDATA ?? (home ? `${home}\\AppData\\Roaming` : "");
    const extra = [
      ...(home ? [`${home}\\.bun\\bin`, `${home}\\.local\\bin`, `${home}\\.cargo\\bin`] : []),
      ...(appData ? [`${appData}\\npm`] : []),
    ];
    return [...extra, ...(hostPath ? [hostPath] : [])].join(";");
  }
  const home = safeHomedir();
  return [
    ...(await nvmBinDirs()).slice(0, 1),
    ...(home
      ? [`${home}/.local/bin`, `${home}/.npm-global/bin`, `${home}/.bun/bin`, `${home}/.cargo/bin`]
      : []),
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    ...(hostPath ? [hostPath] : []),
  ].join(":");
}

let knownUserName = "";

/** The account name; NSH does not pass `USER` on, and the home folder may be named differently. */
async function lookUpUserName(): Promise<string> {
  if (!knownUserName) {
    const res = await run("/usr/bin/env", ["id", "-un"], { timeoutMs: 1500 }).catch(() => null);
    if (res?.code === 0) knownUserName = res.stdout.trim();
  }
  return knownUserName;
}

/**
 * What `/usr/bin/env` sets for programs the user installed. Without `USER`, Claude Code cannot
 * find its login in the macOS keychain and reports that nobody is signed in.
 */
export async function userProgramEnv(
  userName = lookUpUserName,
  platform: StoaPlatform = detectPlatform(),
): Promise<string[]> {
  if (platform === "windows") return [];
  const [path, user] = await Promise.all([userProgramPath(), userName()]);
  return [`PATH=${path}`, ...(user ? [`USER=${user}`] : [])];
}

interface RuntimeHost {
  platform: StoaPlatform;
  /** Whether a program that may be started by its name answers. */
  answers: (bin: string) => Promise<boolean>;
  exists: (path: string) => Promise<boolean>;
}

const thisHost = (): RuntimeHost => ({
  platform: detectPlatform(),
  answers: async (bin) => {
    try {
      return (await run(bin, ["--version"], { timeoutMs: 1500 })).code === 0;
    } catch {
      return false; // not installed
    }
  },
  exists: (path) => fs.exists(path).catch(() => false),
});

const JS_RUNTIME_CACHE_TTL_MS = 5 * 60_000;
let cachedJsRuntime: { bin: string; at: number } | null = null;

/** Bun or Node: one already on this computer, else the Bun that Stoa installed. */
export async function findJsRuntime(host?: ReturnType<typeof thisHost>): Promise<string | null> {
  const useCache = host === undefined;
  if (useCache && cachedJsRuntime && Date.now() - cachedJsRuntime.at < JS_RUNTIME_CACHE_TTL_MS) {
    return cachedJsRuntime.bin;
  }
  const activeHost = host ?? thisHost();
  const isWindows = activeHost.platform === "windows";
  // Only the home and data folders can be looked into; the others show by answering
  const granted = grantedRuntimes(activeHost.platform);
  const home = safeHomedir();
  const candidates = [
    ...granted.filter(isBun),
    ...(isWindows || !home ? [] : [`${home}/.bun/bin/bun`]),
    ...granted.filter((bin) => !isBun(bin)),
    ...(isWindows ? [] : (await nvmBinDirs()).map((dir) => `${dir}/node`)),
    `${getRuntimeBinDir()}/bun${isWindows ? ".exe" : ""}`,
  ];
  for (const bin of candidates) {
    if (await (granted.includes(bin) ? activeHost.answers(bin) : activeHost.exists(bin))) {
      if (useCache) cachedJsRuntime = { bin, at: Date.now() };
      return bin;
    }
  }
  return null;
}

export function invalidateJsRuntimeCache(): void {
  cachedJsRuntime = null;
}

let describeMissingRuntime = () => "Bun is not installed. Install it in Settings, under Engine.";

/** Lets the app offer the install; the returned text becomes the error the user reads. */
export function onJsRuntimeMissing(describe: () => string): void {
  describeMissingRuntime = describe;
}

/** Runs a script in Bun or Node with its input open. */
export async function spawnJsRuntime(script: string, find = findJsRuntime): Promise<ChildProcess> {
  const bin = await find();
  if (!bin) throw new Error(describeMissingRuntime());
  const platform = detectPlatform();
  // Linux caps a single argv entry at 128 KiB (MAX_ARG_STRLEN); run large scripts via a hashed .mjs file.
  const useFile = platform === "windows" || script.length > 65_536;
  let source = script;
  if (useFile) {
    const dir = `${getRuntimeBinDir()}/scripts`;
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    source = `${dir}/${(await sha256Hex(script)).slice(0, 16)}.mjs`;
    if (!(await fs.exists(source).catch(() => false))) {
      const rand = new Uint8Array(6);
      crypto.getRandomValues(rand);
      const suffix = Array.from(rand, (b) => b.toString(16).padStart(2, "0")).join("");
      const tmp = `${source}.${suffix}.tmp`;
      await fs.writeFile(tmp, script);
      try {
        await fs.rename(tmp, source);
      } catch (err) {
        await fs.unlink(tmp).catch(() => undefined);
        if (!(await fs.exists(source).catch(() => false))) throw err;
      }
    }
  }
  const { cmd, args } = jsRuntimeCommand(bin, source, platform, useFile);
  return spawn(cmd, args, { lines: true, stdin: "pipe" });
}
