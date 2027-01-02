import * as fs from "fs/promises";
import process, { run } from "process";
import { detectPlatform, escapePsSingle, safeHomedir } from "../../platform";
import {
  AI_STARTUP_DIRS,
  AI_STARTUP_FILES,
  HOME_STARTUP_PATHS,
  resolveSymlinkTarget,
  SENSITIVE_HOME_REL_PATHS,
} from "./sandbox";

export type OsSandboxMode = "readonly" | "workspace-write" | "unrestricted";

/** What the user allowed a command that was shown to need it; everything else stays blocked. */
export interface SandboxExceptions {
  allowAppLaunch?: boolean;
  /** All saved logins, for a program such as `git push` that looks for them itself. */
  allowCredentials?: boolean;
  /** Credential files that the command names, to read only these. */
  readableCredentials?: string[];
}

export interface SandboxedSpawnSpec {
  bin: string;
  args: string[];
  sandboxed: boolean;
  backend: "seatbelt" | "bwrap" | "none";
}

function escapeSeatbeltString(raw: string): string {
  return raw.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function expandMacPrivateAlias(p: string): string[] {
  const clean = p.trim();
  if (!clean) return [];
  if (clean.startsWith("/var/") || clean === "/var") return [clean, `/private${clean}`];
  if (clean.startsWith("/tmp/") || clean === "/tmp") return [clean, `/private${clean}`];
  if (clean.startsWith("/etc/") || clean === "/etc") return [clean, `/private${clean}`];
  return [clean];
}

async function canonicalizePath(p?: string | null): Promise<string | undefined> {
  const trimmed = p?.trim();
  if (!trimmed) return undefined;
  try {
    return (await resolveSymlinkTarget(trimmed)) ?? trimmed;
  } catch {
    return trimmed;
  }
}

/** Temp folder of confined commands: the only one with sockets they may connect to. */
const CONFINED_TMP = "stoa-sh";

const regexOf = (path: string) =>
  path.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replaceAll('"', ".");

/**
 * Converts a POSIX ERE snippet to case-insensitive form (`a` -> `[aA]`) while preserving backslash
 * escapes and bracket expressions, so macOS case-insensitive APFS cannot bypass Seatbelt deny rules.
 */
function caseInsensitiveEre(pattern: string): string {
  let out = "";
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\" && i + 1 < pattern.length) {
      out += ch + pattern[i + 1];
      i++;
      continue;
    }
    if (ch === "[" && !inClass) {
      inClass = true;
      out += ch;
      continue;
    }
    if (ch === "]" && inClass) {
      inClass = false;
      out += ch;
      continue;
    }
    if (!inClass && /[a-zA-Z]/.test(ch)) {
      out += `[${ch.toLowerCase()}${ch.toUpperCase()}]`;
    } else {
      out += ch;
    }
  }
  return out;
}

/** The folders from `root` down to, but without, each of `paths` that lies in it. */
function parentsInside(root: string, paths: string[]): string[] {
  if (!root) return [];
  const parents = new Set<string>();
  for (const p of paths) {
    let dir = p.slice(0, p.lastIndexOf("/"));
    while (dir === root || dir.startsWith(`${root}/`)) {
      parents.add(dir);
      dir = dir.slice(0, dir.lastIndexOf("/"));
    }
  }
  return [...parents];
}

/**
 * Generates a macOS Seatbelt (`sandbox-exec -p`) profile restricting file
 * writes to the bound workspace + temp dirs (`workspace-write`) or to temp dirs
 * alone (`readonly`; a shell needs them for here-documents). Network and reads remain available for normal CLI tools.
 */
export function buildSeatbeltProfile(
  mode: OsSandboxMode,
  workspaceDir?: string,
  extraWritableDirs: string[] = [],
  canonicalOverrides?: { homeDir?: string; dataDir?: string },
  { allowAppLaunch = false, allowCredentials = false, readableCredentials = [] }: SandboxExceptions = {},
): string {
  if (mode === "unrestricted") return "(version 1)(allow default)";

  const lines: string[] = [
    "(version 1)",
    "(allow default)",
    "(deny file-write*)",
    // Preferences are written by a service, and signals reach every program of the user
    "(deny user-preference-write)",
    "(deny signal)",
    "(allow signal (target same-sandbox))",
    '(allow file-write* (literal "/dev/null") (literal "/dev/tty") (literal "/dev/dtracehelper"))',
  ];
  // An app opened by a script runs outside this profile, with all of the user's rights.
  // Also deny binding/accepting network listeners so a confined command cannot squat localhost ports (e.g. RFB 5900).
  if (!allowAppLaunch) {
    lines.push("(deny lsopen)", "(deny appleevent-send)", "(deny network-bind)", "(deny network-inbound)");
  }

  // Behind a local socket is a program outside this profile: Docker, ssh-agent, tmux
  if (!allowAppLaunch && !allowCredentials) {
    lines.push(
      "(deny network-outbound (remote unix-socket))",
      '(allow network-outbound (literal "/private/var/run/mDNSResponder"))',
      `(allow network-outbound (remote unix-socket (path-regex #"^/private/var/folders/[^/]+/[^/]+/T/${CONFINED_TMP}/")))`,
    );
  }
  // Without this `security` prints saved passwords, although the keychain files are hidden
  if (!allowCredentials) {
    lines.push(
      '(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))',
    );
  }

  // Block reads of sensitive credential containers and Stoa's own dataDir
  const homeDir = canonicalOverrides?.homeDir || safeHomedir();
  const dataDir = canonicalOverrides?.dataDir ?? process.dataDir ?? "";
  const credentialPaths = homeDir ? SENSITIVE_HOME_REL_PATHS.map((rel) => `${homeDir}/${rel}`) : [];
  const deniedReadSubpaths = [...credentialPaths, ...expandMacPrivateAlias(dataDir)];
  const readRule = (action: string, dir: string) =>
    lines.push(`(${action} file-read* (subpath "${escapeSeatbeltString(dir)}"))`);
  if (!allowCredentials) {
    for (const dir of credentialPaths) readRule("deny", dir);
    for (const file of readableCredentials) readRule("allow", file);
  }
  // Last, so that nothing above opens it
  for (const dir of new Set(expandMacPrivateAlias(dataDir))) readRule("deny", dir);

  for (const dir of ["/tmp", "/private/tmp", "/var/folders", "/private/var/folders"]) {
    lines.push(`(allow file-write* (subpath "${dir}"))`);
  }
  if (mode === "workspace-write") {
    const allowedSubpaths = [
      ...(workspaceDir?.trim() ? expandMacPrivateAlias(workspaceDir.trim()) : []),
      ...extraWritableDirs.flatMap(expandMacPrivateAlias),
    ];
    for (const dir of Array.from(new Set(allowedSubpaths))) {
      lines.push(`(allow file-write* (subpath "${escapeSeatbeltString(dir)}"))`);
    }
    if (!allowCredentials) {
      // What is planted there runs at the next `git` command, in a terminal or after an approved push.
      // Case-insensitive EREs protect case-insensitive APFS (`.MCP.json`, `.git/HOOKS`, `.Claude/...`).
      // Emit globally (not just under workspace) so `/tmp` or `/var/folders` cannot stage & rename(2) payloads into workspace.
      const ciGitPath = caseInsensitiveEre("\\.git/((modules|worktrees)/.*/)?(hooks(/|$)|config(\\.lock|\\.worktree)?$|commondir$)");
      const ciGitDir = caseInsensitiveEre("\\.git$");
      const ciStartupFiles = caseInsensitiveEre(AI_STARTUP_FILES);
      const ciStartupDirs = AI_STARTUP_DIRS.map((d) => caseInsensitiveEre(regexOf(d))).join("|");
      lines.push(
        `(deny file-write* (regex #"^.*/${ciGitPath}"))`,
        `(deny file-write-create file-write-unlink (regex #"^.*/${ciGitDir}"))`,
        `(deny file-write* (regex #"^.*/${ciStartupFiles}$"))`,
        `(deny file-write-create file-write-unlink (regex #"^.*/(${ciStartupDirs})$"))`,
      );
      for (const dir of allowedSubpaths) {
        const ciDir = caseInsensitiveEre(regexOf(dir));
        lines.push(
          `(deny file-write* (regex #"^${ciDir}/(.*/)?${ciGitPath}"))`,
          `(deny file-write* (literal "${escapeSeatbeltString(dir)}/.git"))`,
          `(deny file-write* (regex #"^${ciDir}/${ciGitDir}"))`,
          `(deny file-write-create file-write-unlink (regex #"^${ciDir}/(.*/)?${ciGitDir}"))`,
          `(deny file-write* (regex #"^${ciDir}/(.*/)?${ciStartupFiles}$"))`,
          `(deny file-write-create file-write-unlink (regex #"^${ciDir}/(.*/)?(${ciStartupDirs})$"))`,
        );
      }
    }
    for (const rel of homeDir ? HOME_STARTUP_PATHS : []) {
      lines.push(`(deny file-write* (subpath "${escapeSeatbeltString(`${homeDir}/${rel}`)}"))`);
    }
    // Re-deny writes to sensitive credential dirs and Stoa dataDir AFTER workspace-write
    // (Seatbelt is last-match-wins, so binding $HOME as workspace must never allow writing ~/.ssh etc.)
    for (const dir of Array.from(new Set(deniedReadSubpaths))) {
      lines.push(`(deny file-write* (subpath "${escapeSeatbeltString(dir)}"))`);
    }
    // The rules above go by path, so moving a parent folder would leave its credentials unprotected
    for (const dir of parentsInside(homeDir, deniedReadSubpaths)) {
      lines.push(`(deny file-write-unlink (literal "${escapeSeatbeltString(dir)}"))`);
    }
  }

  return lines.join("\n");
}

const SEATBELT_BIN = "/usr/bin/sandbox-exec";
const BWRAP_BIN = "/usr/bin/bwrap";
/** Holds the session bus, through which a command could start programs outside the sandbox. */
const USER_RUNTIME_DIR = "/run/user";
let seatbeltUsable: Promise<boolean> | null = null;
let bwrapUsable: Promise<boolean> | null = null;
let bwrapPidNsUsable: Promise<boolean> | null = null;
let runtimeDirHideable: Promise<boolean> | null = null;

/** Tries it, because the app may run this program but not look at files in `/usr/bin`. */
export async function seatbeltStarts(runProgram: typeof run = run): Promise<boolean> {
  try {
    const res = await runProgram(SEATBELT_BIN, ["-p", "(version 1)(allow default)", "/usr/bin/true"]);
    return res.code === 0;
  } catch {
    return false;
  }
}

function canUseSeatbelt(): Promise<boolean> {
  seatbeltUsable ??= seatbeltStarts();
  return seatbeltUsable;
}

/**
 * Package managers keep their downloads in the home folder, where a confined command cannot write.
 * They get a folder of their own instead of write access there, which would let a command change
 * packages that other projects install later.
 */
const PACKAGE_CACHES = {
  npm_config_cache: "npm",
  BUN_INSTALL_CACHE_DIR: "bun",
  YARN_CACHE_FOLDER: "yarn",
  PIP_CACHE_DIR: "pip",
  GOCACHE: "go-build",
  GOMODCACHE: "go-mod",
};
// Checking out a remote branch would record what it tracks in the git config, which is protected, and fail
const CONFINED_SHELL = [
  "/bin/sh",
  "-c",
  `${Object.entries(PACKAGE_CACHES)
    .map(([name, dir]) => `export ${name}="\${TMPDIR:-/tmp}/stoa-package-cache/${dir}"`)
    .join("; ")}; export GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=branch.autoSetupMerge GIT_CONFIG_VALUE_0=false; case "$1" in *pnpm*) export npm_config_store_dir="\${TMPDIR:-/tmp}/stoa-package-cache/pnpm";; esac; if [ -n "$TMPDIR" ] && mkdir -p "\${TMPDIR%/}/${CONFINED_TMP}" 2>/dev/null; then export TMPDIR="\${TMPDIR%/}/${CONFINED_TMP}/"; fi; exec /bin/sh -c "$1"`,
  "sh",
];

/** bubblewrap may be installed yet refused by the kernel, so it has to be tried once. */
function canUseBwrap(): Promise<boolean> {
  bwrapUsable ??= run(BWRAP_BIN, ["--ro-bind", "/", "/", "--dev", "/dev", "--tmpfs", "/tmp", "--new-session", "/bin/true"])
    .then((res) => res.code === 0)
    .catch(() => false);
  return bwrapUsable;
}

/** Systems without the folder have no such bus, and bubblewrap would refuse to start. */
function canHideRuntimeDir(): Promise<boolean> {
  runtimeDirHideable ??= run(BWRAP_BIN, ["--ro-bind", "/", "/", "--tmpfs", USER_RUNTIME_DIR, "/bin/true"])
    .then((res) => res.code === 0)
    .catch(() => false);
  return runtimeDirHideable;
}

/** Confines `/proc`, IPC, UTS, and process signaling when the kernel allows namespaces. */
function canUnsharePid(): Promise<boolean> {
  bwrapPidNsUsable ??= run(BWRAP_BIN, [
    "--ro-bind", "/", "/",
    "--dev", "/dev",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--proc", "/proc",
    "/bin/true",
  ])
    .then((res) => res.code === 0)
    .catch(() => false);
  return bwrapPidNsUsable;
}

/** Whether shell commands can be confined on this machine. */
export async function isOsSandboxAvailable(platform = detectPlatform()): Promise<boolean> {
  if (platform === "macos") return canUseSeatbelt();
  if (platform === "linux") return canUseBwrap();
  return false;
}

/** Of the workspace itself: bubblewrap goes by path, so it cannot protect other or missing ones. */
const LATER_RUN_FILES = [
  ".git/hooks",
  ".git/config",
  ".git/config.worktree",
  ".git/commondir",
  ".mcp.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".claude/hooks",
  ".codex/config.toml",
  ".codex/hooks.json",
  ".gemini/settings.json",
  ".cursor/mcp.json",
  ".cursor/hooks.json",
  ".vscode/tasks.json",
];

/**
 * Builds bubblewrap arguments close to the rules of the Seatbelt profile: the
 * filesystem is read-only except the workspace and an isolated `/tmp`, credentials are hidden.
 */
export function buildBwrapArgs(
  fullCmd: string,
  mode: Exclude<OsSandboxMode, "unrestricted">,
  workspaceDir: string | undefined,
  hidden: Array<{ path: string; isDirectory: boolean }>,
  readable: string[] = [],
  opts: { unsharePid?: boolean; readonlyPaths?: string[] } = {},
): string[] {
  const args = ["--die-with-parent", "--new-session", "--ro-bind", "/", "/", "--dev", "/dev"];
  if (opts.unsharePid) args.push("--unshare-pid", "--unshare-ipc", "--unshare-uts", "--proc", "/proc");
  args.push("--tmpfs", "/tmp");
  if (mode === "workspace-write" && workspaceDir?.trim()) {
    const root = workspaceDir.trim();
    args.push("--bind", root, root);
    // A mount of its own cannot be renamed to make room for another `.git`
    args.push("--bind-try", `${root}/.git`, `${root}/.git`);
    for (const file of LATER_RUN_FILES) args.push("--ro-bind-try", `${root}/${file}`, `${root}/${file}`);
    for (const ro of opts.readonlyPaths ?? []) args.push("--ro-bind-try", ro, ro);
  }
  for (const entry of hidden) {
    if (entry.isDirectory) args.push("--tmpfs", entry.path);
    else args.push("--ro-bind", "/dev/null", entry.path);
  }
  for (const file of readable) args.push("--ro-bind-try", file, file);
  if (workspaceDir?.trim()) args.push("--chdir", workspaceDir.trim());
  return [...args, ...CONFINED_SHELL, fullCmd];
}

async function existingCredentialPaths(
  homeDir: string,
  dataDir: string,
): Promise<Array<{ path: string; isDirectory: boolean }>> {
  const candidates = [
    ...(homeDir ? SENSITIVE_HOME_REL_PATHS.map((rel) => `${homeDir}/${rel}`) : []),
    ...(dataDir ? [dataDir] : []),
  ];
  const found: Array<{ path: string; isDirectory: boolean }> = [];
  for (const candidate of candidates) {
    const st = await fs.stat(candidate).catch(() => null);
    if (st) found.push({ path: candidate, isDirectory: st.isDirectory() });
  }
  return found;
}

/** Only the home folder's own links are followed: a link further down is not what the user was shown. */
function underRealHome(files: string[] = [], rawHome: string, realHome = rawHome): string[] {
  return files.map((file) => (file.startsWith(`${rawHome}/`) ? `${realHome}${file.slice(rawHome.length)}` : file));
}

/** `command` run inside `dir`, written for the platform's shell. */
export function shellCommandIn(dir: string, command: string, platform = detectPlatform()): string {
  // Windows PowerShell 5 has no `&&`
  return platform === "windows"
    ? `Set-Location -LiteralPath '${escapePsSingle(dir)}' -ErrorAction Stop; ${command}`
    : `cd '${dir.replaceAll("'", "'\\''")}' && ${command}`;
}

/** Returns home startup paths that overlap `realWorkspace` so Linux `bwrap` re-binds them read-only. */
export function selectBwrapReadonlyPaths(
  realHome: string | undefined,
  realWorkspace: string | undefined,
): string[] {
  if (!realHome) return [];
  return HOME_STARTUP_PATHS.map((rel) => `${realHome}/${rel}`).filter(
    (p) => !realWorkspace || realWorkspace === p || realWorkspace.startsWith(`${p}/`) || p.startsWith(`${realWorkspace}/`),
  );
}

/**
 * Wraps a shell command invocation in an OS-level sandbox when supported:
 * - macOS: `/usr/bin/sandbox-exec -p <profile> sh -c <cmd>`
 * - Linux: `bwrap`, when installed and permitted by the kernel
 * - otherwise: the system's shell directly, which `tool-loop` treats as high risk
 */
export async function wrapCommandWithOsSandbox(
  fullCmd: string,
  mode: OsSandboxMode,
  workspaceDir?: string,
  platform = detectPlatform(),
  exceptions: SandboxExceptions = {},
): Promise<SandboxedSpawnSpec> {
  const unconfined: SandboxedSpawnSpec = {
    ...(platform === "windows"
      ? { bin: "powershell.exe", args: ["-NoProfile", "-NonInteractive", "-Command", fullCmd] }
      : { bin: "sh", args: ["-c", fullCmd] }),
    sandboxed: false,
    backend: "none",
  };
  if (mode === "unrestricted") return unconfined;

  if (platform === "macos") {
    if (await canUseSeatbelt()) {
      const rawHome = safeHomedir();
      const [realWorkspace, realHome, realDataDir] = await Promise.all([
        canonicalizePath(workspaceDir),
        canonicalizePath(rawHome),
        canonicalizePath(process.dataDir),
      ]);
      const extraWritable =
        workspaceDir?.trim() && realWorkspace && realWorkspace !== workspaceDir.trim()
          ? [workspaceDir.trim()]
          : [];
      const profile = buildSeatbeltProfile(
        mode,
        realWorkspace ?? workspaceDir,
        extraWritable,
        { homeDir: realHome, dataDir: realDataDir },
        { ...exceptions, readableCredentials: underRealHome(exceptions.readableCredentials, rawHome, realHome) },
      );
      return {
        bin: SEATBELT_BIN,
        args: ["-p", profile, ...CONFINED_SHELL, fullCmd],
        sandboxed: true,
        backend: "seatbelt",
      };
    }
  }

  if (platform === "linux" && (await canUseBwrap())) {
    const rawHome = safeHomedir();
    const [realWorkspace, realHome, realDataDir] = await Promise.all([
      canonicalizePath(workspaceDir),
      canonicalizePath(rawHome),
      canonicalizePath(process.dataDir),
    ]);
    const hidden = await existingCredentialPaths(
      exceptions.allowCredentials ? "" : (realHome ?? ""),
      realDataDir ?? "",
    );
    if (!exceptions.allowAppLaunch && (await canHideRuntimeDir())) {
      hidden.push({ path: USER_RUNTIME_DIR, isDirectory: true });
    }
    // Binding follows links, which would open what the user was not shown
    const readable: string[] = [];
    for (const file of underRealHome(exceptions.readableCredentials, rawHome, realHome)) {
      if ((await canonicalizePath(file)) === file) readable.push(file);
    }
    const unsharePid = await canUnsharePid();
    const readonlyPaths = selectBwrapReadonlyPaths(realHome, realWorkspace);
    return {
      bin: BWRAP_BIN,
      args: buildBwrapArgs(fullCmd, mode, realWorkspace, hidden, readable, { unsharePid, readonlyPaths }),
      sandboxed: true,
      backend: "bwrap",
    };
  }

  return unconfined;
}

/**
 * Detects whether a shell command failure was caused by OS sandbox write denial
 * so the agent or user can decide to retry with elevated approval.
 */
export function isSandboxPermissionDenied(output: string): boolean {
  const lower = output.toLowerCase();
  return (
    lower.includes("operation not permitted") ||
    lower.includes("read-only file system") ||
    lower.includes("sandbox-exec")
  );
}
