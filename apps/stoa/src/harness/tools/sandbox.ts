import * as fs from "fs/promises";
import process from "process";
import { detectPlatform, safeHomedir, sanitizeSlug } from "../../platform";
import { maskSecretsForCloud } from "../../secret-mask";
import { tokenizeTs } from "ranlexer/ts";
import type { RiskReasonCode } from "./registry";

/** A cloud model can follow a long task; a small local one fills its context and starts to go round in circles. */
export const MAX_AGENT_STEPS = { cloud: 40, local: 8 } as const;
export const MAX_TOOL_OUTPUT_CHARS = 2400;
export const DEFAULT_TOOL_TIMEOUT_MS = 20_000;
const DEFAULT_SHELL_TIMEOUT_SEC = 120;
export const MAX_SHELL_TIMEOUT_SEC = 600;

/** How long a command may run: what the model asked for, within bounds. */
export function shellTimeoutSec(requested: unknown): number {
  const sec = Number(requested);
  return sec > 0 ? Math.min(MAX_SHELL_TIMEOUT_SEC, Math.ceil(sec)) : DEFAULT_SHELL_TIMEOUT_SEC;
}

/**
 * Enforces a hard deadline on async tool execution so hanging network/MCP/CLI
 * calls return a structured timeout error instead of stalling the agent loop.
 */
export async function withToolTimeout<T>(
  toolName: string,
  timeoutMs: number,
  fn: () => Promise<T>,
  onTimeout?: () => void,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) throw new Error(`Tool "${toolName}" was stopped by the user`);
  if (timeoutMs <= 0 && !signal) return fn();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((_, reject) => {
        const stop = (reason: string) => {
          // First, as what `onTimeout` ends may fail with words of its own
          reject(new Error(`Tool "${toolName}" ${reason}`));
          try {
            onTimeout?.();
          } catch {
            // The process may already be gone.
          }
        };
        if (timeoutMs > 0) {
          timer = setTimeout(
            () => stop(`timed out after ${Math.round(timeoutMs / 1000)}s`),
            timeoutMs,
          );
        }
        onAbort = () => stop("was stopped by the user");
        // Stopped while `fn` was starting
        if (signal?.aborted) onAbort();
        else signal?.addEventListener("abort", onAbort, { once: true });
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}

export type ApprovalDecision = "allow-once" | "allow-session" | "deny";

export interface ApprovalOutcome {
  decision: ApprovalDecision;
  feedback?: string;
}

export interface ApprovalRequest {
  toolName: string;
  summary: string;
  detail: string;
  riskLevel?: "normal" | "high";
  riskCode?: RiskReasonCode;
  riskReason?: string;
  scopeKey?: string | null;
  scopeLabel?: string;
}

/**
 * Compacts long tool outputs so a 16K–32K local context window never floods.
 */
export function compactToolOutput(raw: string, limit = MAX_TOOL_OUTPUT_CHARS): string {
  if (raw.length <= limit) return raw;
  const head = Math.floor(limit * 0.65);
  const tail = Math.floor(limit * 0.25);
  const omitted = raw.length - head - tail;
  return `${raw.slice(0, head)}\n\n… [compacted ${omitted} chars] …\n\n${raw.slice(raw.length - tail)}`;
}

/**
 * Spills oversized tool outputs (> limit) to `${dataDir}/spills/` before
 * returning a compact excerpt + saved path.
 */
let spillSeq = 0;
const SPILL_LINE_CHARS = 1000;
// Below what read_text_file opens (4 MB), at up to three bytes a character
const SPILL_MAX_CHARS = 1_300_000;

/** Folds long lines, such as JSON in one line: a line is the least that can be read. */
function readableByLines(text: string): string {
  const folded = text
    .slice(0, SPILL_MAX_CHARS)
    .replace(new RegExp(`[^\\n]{${SPILL_LINE_CHARS}}(?=[^\\n])`, "g"), "$&\n");
  return text.length > SPILL_MAX_CHARS
    ? `${folded}\n[${text.length - SPILL_MAX_CHARS} more characters were not saved]`
    : folded;
}

const SPILL_HINT = "[Read the rest with read_text_file on that path, using startLine/endLine. Long lines are folded.]";

export async function spillAndCompactToolOutput(
  toolName: string,
  raw: string,
  limit = MAX_TOOL_OUTPUT_CHARS,
): Promise<string> {
  if (raw.length <= limit) return raw;
  const compact = compactToolOutput(raw, limit);
  if (toolName === "read_text_file") {
    return `${compact}\n\n[Only part of the ${raw.length} characters is shown. Call read_text_file again with startLine/endLine for the rest.]`;
  }
  if (!process.dataDir) return compact;
  try {
    const dir = `${process.dataDir}/spills`;
    await fs.mkdir(dir, { recursive: true });
    const safeName = sanitizeSlug(toolName);
    const suffix = `${Date.now().toString(36)}-${(++spillSeq).toString(36)}`;
    const spillPath = `${dir}/${safeName}-${suffix}.txt`;
    const sanitized = maskSecretsForCloud(raw).text;
    await fs.writeFile(spillPath, readableByLines(sanitized));
    return `${compact}\n\n[Full ${raw.length}-char output spilled to: ${spillPath}]\n${SPILL_HINT}`;
  } catch {
    return compact;
  }
}

/** The line that says where the whole output was saved, if it was. */
export const savedOutputNote = (output: string): string =>
  output.match(/\[Full \d+-char output spilled to: [^\]]+\]/)?.[0] ?? "";

/**
 * Removes old tool spill files from `${dataDir}/spills/` so disk usage stays bounded.
 */
export async function cleanupOldSpillFiles(maxAgeMs = 7 * 24 * 60 * 60_000): Promise<void> {
  if (!process.dataDir) return;
  const dir = `${process.dataDir}/spills`;
  try {
    const entries = await fs.readdir(dir);
    const cutoff = Date.now() - maxAgeMs;
    for (const name of entries) {
      const full = `${dir}/${name}`;
      const st = await fs.stat(full).catch(() => null);
      if (st && st.mtimeMs < cutoff) {
        await fs.unlink(full).catch(() => undefined);
      }
    }
  } catch {
    // spills dir does not exist yet
  }
}

/**
 * Detects whether the user's prompt expects Chinese (`"zh"`) or English (`"en"`),
 * falling back to the active UI locale when the prompt has no strong script signal.
 */
export function detectPreferredResponseLang(
  userText: string,
  uiLocale: "en" | "zh" = "en",
): "zh" | "en" {
  const cjkCount = (userText.match(/[\u4e00-\u9fff\u3400-\u4dbf]/g) ?? []).length;
  if (cjkCount >= 2) return "zh";
  const latinCount = (userText.match(/[A-Za-z]/g) ?? []).length;
  if (cjkCount === 1 && latinCount < 4) return "zh";
  if (latinCount >= 4 && cjkCount === 0) return "en";
  return uiLocale;
}

const callKey = (name: string, rawArgs: string) => `${name}::${rawArgs.trim()}`;

/**
 * Loop-hygiene guard preventing local 9B/12B models from spinning on identical
 * repeated tool calls. Uses language-matched advisories to prevent cross-lingual
 * context drift (Marchisio et al., 2024).
 */
const REPEATABLE_UI_TOOLS = new Set([
  "sim__swipe",
  "sim__press_button",
  "sim__tap",
  "sim__screenshot",
  "chrome__press_key",
]);
const MAX_REPEATABLE_UI_CALLS = 4;

export class RepeatCallGuard {
  private seen = new Map<string, number>();
  private repeatCount = 0;
  private lang: "zh" | "en";

  constructor(lang: "zh" | "en" = "en") {
    this.lang = lang;
  }

  getRepeatCount(): number {
    return this.repeatCount;
  }

  check(name: string, rawArgs: string): { repeated: boolean; advisory?: string } {
    const key = callKey(name, rawArgs);
    const prevCount = this.seen.get(key) ?? 0;
    const limit = REPEATABLE_UI_TOOLS.has(name) ? MAX_REPEATABLE_UI_CALLS : 1;
    if (prevCount >= limit) {
      this.repeatCount++;
      return {
        repeated: true,
        advisory:
          this.lang === "zh"
            ? `【防循环熔断】本轮已使用相同参数调用过「${name}」，禁止重复调用。若尚未获取到所需的实时数据，请直接如实告知用户未查到，严禁凭日期或常识猜测编造。`
            : `Guard: "${name}" was already called with identical arguments in this turn. Do not repeat it. If the required live data was not retrieved, state clearly that you could not retrieve it—do not guess or fabricate facts.`,
      };
    }
    this.seen.set(key, prevCount + 1);
    return { repeated: false };
  }

  /** Something was changed, so asking the same things again can give new answers; only this call cannot. */
  noteChange(name: string, rawArgs: string): void {
    const key = callKey(name, rawArgs);
    const count = REPEATABLE_UI_TOOLS.has(name) ? (this.seen.get(key) ?? 1) : 1;
    this.seen = new Map([[key, count]]);
    this.repeatCount = 0;
  }
}

const ALLOWED_CALC_OPS = new Set(["+", "-", "*", "/", "%", "^", "(", ")"]);

/**
 * Pure recursive-descent arithmetic evaluator backed by `ranlexer/ts` tokenizer
 * (zero eval/Function, zero regex, safe under NSH's hardened QuickJS VM).
 */
export function safeCalculate(expression: string): number {
  const lexed = tokenizeTs(expression);
  const tokens: Array<{ kind: "number" | "punct"; value: string }> = [];
  for (const tok of lexed) {
    if (tok.kind === "eof") break;
    if (tok.kind === "number") {
      tokens.push({ kind: "number", value: tok.value });
    } else if (tok.kind === "punct" && ALLOWED_CALC_OPS.has(tok.value)) {
      tokens.push({ kind: "punct", value: tok.value });
    } else {
      throw new Error("Unsupported characters in expression");
    }
  }
  if (tokens.length === 0) {
    throw new Error("Unsupported characters in expression");
  }
  let pos = 0;

  function parseExpr(): number {
    let left = parseTerm();
    while (tokens[pos]?.value === "+" || tokens[pos]?.value === "-") {
      const op = tokens[pos++].value;
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parsePower();
    while (
      tokens[pos]?.value === "*" ||
      tokens[pos]?.value === "/" ||
      tokens[pos]?.value === "%"
    ) {
      const op = tokens[pos++].value;
      const right = parsePower();
      if (op === "*") left *= right;
      else if (op === "/") {
        if (right === 0) throw new Error("Division by zero");
        left /= right;
      } else {
        left %= right;
      }
    }
    return left;
  }

  function parsePower(): number {
    const base = parseUnary();
    if (tokens[pos]?.value === "^") {
      pos++;
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary(): number {
    if (tokens[pos]?.value === "-") {
      pos++;
      return -parseUnary();
    }
    if (tokens[pos]?.value === "+") {
      pos++;
      return parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = tokens[pos];
    if (tok?.value === "(") {
      pos++;
      const val = parseExpr();
      if (tokens[pos]?.value !== ")") throw new Error("Unclosed parenthesis");
      pos++;
      return val;
    }
    if (tok?.kind === "number") {
      pos++;
      return Number(tok.value);
    }
    throw new Error(`Unexpected token: ${tok?.value ?? "EOF"}`);
  }

  const result = parseExpr();
  if (pos !== tokens.length) throw new Error(`Trailing token: ${tokens[pos].value}`);
  if (!Number.isFinite(result)) throw new Error("Result is not finite");
  return result;
}

export function normalizePosixPath(p: string): string {
  // Strip Windows extended-length / NT object / device prefixes (\\?\, \??\, \\.\) and NTFS Alternate Data Streams (::$DATA)
  let unified = p.replaceAll("\\", "/");
  const hadWindowsDevicePrefix = /^(?:\/\/[?.]|\/\?\?)\//.test(unified);
  if (hadWindowsDevicePrefix) {
    unified = unified.slice(4);
    if (/^UNC\//i.test(unified)) unified = `//${unified.slice(4)}`;
  }
  const drivePrefix = unified.match(/^([A-Za-z]:)(\/.*)?$/);
  if (drivePrefix) {
    const drive = drivePrefix[1].toUpperCase();
    const rest = (drivePrefix[2] ?? "/").replace(/:[^/]*$/, "");
    const parts = rest.split("/");
    const stack: string[] = [];
    for (const part of parts) {
      if (!part || part === ".") continue;
      if (part === "..") {
        if (stack.length > 0) stack.pop();
      } else {
        stack.push(part);
      }
    }
    return `${drive}/${stack.join("/")}`;
  }
  if (detectPlatform() === "windows" || hadWindowsDevicePrefix) {
    unified = unified.replace(/:[^/]*$/, "");
  }
  const isAbs = unified.startsWith("/");
  const parts = unified.split("/");
  const stack: string[] = [];
  for (const part of parts) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (stack.length > 0 && stack[stack.length - 1] !== "..") stack.pop();
      else if (!isAbs) stack.push("..");
    } else {
      stack.push(part);
    }
  }
  return `${isAbs ? "/" : ""}${stack.join("/")}`;
}

export function resolveToolPath(rawPath: string, workspaceDir?: string): string {
  const p = rawPath.trim();
  if (!p) return "";
  if (p.startsWith("~")) {
    const home = safeHomedir();
    return home ? normalizePosixPath(`${home}${p.slice(1)}`) : normalizePosixPath(p);
  }
  if (p.startsWith("/") || p.startsWith("\\")) return normalizePosixPath(p);
  if (p.length >= 3 && p[1] === ":" && (p[2] === "\\" || p[2] === "/")) {
    return normalizePosixPath(p);
  }
  if (workspaceDir) {
    let base = workspaceDir.trim().replaceAll("\\", "/");
    while (base.endsWith("/")) base = base.slice(0, -1);
    return normalizePosixPath(`${base}/${p}`);
  }
  return normalizePosixPath(p);
}

/** Canonical home-relative sensitive paths shared between path checks and macOS Seatbelt profiles. */
export const SENSITIVE_HOME_REL_PATHS = [
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".azure",
  ".docker",
  ".config/gh",
  ".config/gcloud",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".git-credentials",
  ".pgpass",
  ".cargo/credentials",
  ".cargo/credentials.toml",
  ".codex/auth.json",
  ".gemini/oauth_creds.json",
  ".config/op",
  ".config/rclone",
  ".vault-token",
  ".terraform.d/credentials.tfrc.json",
  ".config/google-chrome",
  ".config/chromium",
  ".config/BraveSoftware",
  ".config/microsoft-edge",
  ".mozilla",
  "AppData/Roaming/Microsoft/Credentials",
  "AppData/Local/Google/Chrome/User Data",
  "AppData/Local/Microsoft/Edge/User Data",
  "AppData/Roaming/Mozilla/Firefox",
  ".local/share/keyrings",
  ".claude/.credentials.json",
  ".claude.json",
  ".zsh_history",
  ".bash_history",
  "Library/Keychains",
  "Library/Application Support/Google/Chrome",
  "Library/Application Support/Arc",
  "Library/Application Support/BraveSoftware",
  "Library/Application Support/Microsoft Edge",
  "Library/Application Support/Firefox",
  "Library/Application Support/Chromium",
  "Library/Application Support/Vivaldi",
  "Library/Application Support/com.operasoftware.Opera",
  "Library/Safari",
  "Library/Cookies",
  "Library/Mail",
  "Library/Messages",
] as const;

interface HiddenHomeCache {
  home: string;
  foldedHomePrefix: string;
  entries: Array<{ root: string; foldedRoot: string; rootSegCount: number }>;
}
let cachedHiddenHome: HiddenHomeCache | null = null;

function hiddenHomeEntries(home: string): HiddenHomeCache {
  if (cachedHiddenHome && cachedHiddenHome.home === home) return cachedHiddenHome;
  const homeDir = normalizePosixPath(home);
  const foldedHome = foldPath(homeDir);
  const entries = SENSITIVE_HOME_REL_PATHS.map((rel) => {
    const root = `${homeDir}/${rel}`;
    return {
      root,
      foldedRoot: foldPath(root),
      rootSegCount: root.split("/").length,
    };
  });
  cachedHiddenHome = {
    home,
    foldedHomePrefix: `${foldedHome}/`,
    entries,
  };
  return cachedHiddenHome;
}

/** The path as the sandbox writes it if it hides it from commands, else null. */
export function hiddenCredentialPath(filePath: string, home = safeHomedir()): string | null {
  if (!home) return null;
  const cache = hiddenHomeEntries(home);
  const foldedFile = foldPath(filePath);
  if (!foldedFile.startsWith(cache.foldedHomePrefix)) return null;
  for (const entry of cache.entries) {
    if (foldedFile === entry.foldedRoot || foldedFile.startsWith(`${entry.foldedRoot}/`)) {
      const segments = normalizePosixPath(filePath).split("/");
      return [entry.root, ...segments.slice(entry.rootSegCount)].join("/");
    }
  }
  return null;
}

/** Read when a shell or git starts or the user logs in, so a change there would run outside the sandbox later. */
export const HOME_STARTUP_PATHS = [
  ".zshrc",
  ".zshenv",
  ".zprofile",
  ".zlogin",
  ".bashrc",
  ".bash_profile",
  ".profile",
  ".config/fish",
  ".config/git",
  ".gitconfig",
  "Library/LaunchAgents",
];

/**
 * What Claude Code, Codex, Gemini, Cursor and VS Code run by themselves in a project: hooks, tool servers and
 * tasks. A pattern both for JavaScript and for the macOS sandbox, matched after a `/`.
 */
export const AI_STARTUP_FILES =
  "(\\.mcp\\.json|\\.claude/(settings[^/]*\\.json|hooks(/.*)?)|\\.codex/(config\\.toml|hooks\\.json)|\\.gemini/settings\\.json|\\.cursor/(mcp|hooks)\\.json|\\.vscode/tasks\\.json)";
const AI_STARTUP_RE = new RegExp(`/${AI_STARTUP_FILES}$`);
/** Their folders: one prepared under another name could be moved there. */
export const AI_STARTUP_DIRS = [".claude", ".codex", ".gemini", ".cursor", ".vscode"];

/** Whether git, a shell, an AI program or the login runs or obeys the file later, outside the sandbox. */
export function runsLater(filePath: string): boolean {
  const path = foldPath(normalizePosixPath(filePath));
  if (/(?:^|\/)\.git(?:\/|$)/.test(path) || AI_STARTUP_RE.test(path)) return true;
  const rawHome = safeHomedir();
  if (!rawHome) return false;
  const home = foldPath(normalizePosixPath(rawHome));
  return HOME_STARTUP_PATHS.some((rel) => {
    const startup = `${home}/${foldPath(rel)}`;
    return path === startup || path.startsWith(`${startup}/`);
  });
}

/** A link with a harmless name to such a file: the user was asked about, or not asked because of, the name. */
export function isHiddenRunsLater(givenPath: string, realPath: string): boolean {
  return runsLater(realPath) && !runsLater(givenPath);
}

const SENSITIVE_DIR_SEGMENTS = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  ".azure",
  "keychains",
]);

const SENSITIVE_SUBPATHS = [
  "/library/application support/google/chrome",
  "/library/application support/arc",
  "/library/application support/bravesoftware",
  "/library/application support/microsoft edge",
  "/library/application support/firefox",
  "/library/application support/chromium",
  "/library/application support/vivaldi",
  "/library/application support/com.operasoftware.opera",
  "/library/safari",
  "/library/mail",
  "/library/messages",
  "/library/cookies",
  "/library/keychains",
  "/.docker/config.json",
  "/.config/gh/",
  "/.config/gcloud",
  "/.config/op",
  "/.config/rclone",
  "/.config/google-chrome",
  "/.config/chromium",
  "/.config/bravesoftware",
  "/.config/microsoft-edge",
  "/.mozilla",
  "/.local/share/keyrings",
  "/.claude/.credentials.json",
  "/.codex/auth.json",
  "/.gemini/oauth_creds.json",
  "/.terraform.d/credentials.tfrc.json",
  "/.cargo/credentials",
  "/appdata/roaming/microsoft/credentials",
  "/appdata/local/google/chrome/user data",
  "/appdata/local/microsoft/edge/user data",
  "/appdata/roaming/mozilla/firefox",
];

const SENSITIVE_FILENAMES = new Set([
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".envrc",
  ".netrc",
  ".npmrc",
  ".pypirc",
  ".pgpass",
  ".my.cnf",
  ".git-credentials",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "credentials.json",
  "devtoolsactiveport",
]);

const SENSITIVE_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".keystore", ".dpapi"];

export interface ReadPathSecurityCheck {
  allowed: boolean;
  requiresApproval: boolean;
  isSensitive: boolean;
  resolvedPath: string;
  reason?: string;
}

/** A saved tool output: the one thing in the app's own folder that the model may read. */
export function isSpillFile(resolvedPath: string, dataDir = process.dataDir): boolean {
  if (!dataDir) return false;
  const dir = `${normalizePosixPath(dataDir)}/spills/`;
  const norm = normalizePosixPath(resolvedPath);
  const caseFold = detectPlatform() === "windows";
  const prefix = caseFold ? dir.toLowerCase() : dir;
  const target = caseFold ? norm.toLowerCase() : norm;
  return target.startsWith(prefix) && /^[\w-]+\.txt$/i.test(norm.slice(dir.length));
}

/**
 * A path the way a case-insensitive disk compares names: `.\u017fsh` opens `.ssh` on macOS, which
 * lower case alone does not see. Characters that some disks ignore are dropped too.
 */
function foldPath(p: string): string {
  const norm = normalizePosixPath(p);
  const isWin = detectPlatform() === "windows" || /^[A-Za-z]:\//.test(norm);
  const cleaned = isWin
    ? norm
        .split("/")
        .map((seg, i) => {
          if ((i === 0 && /^[A-Za-z]:$/.test(seg)) || !seg || seg === "." || seg === "..") return seg;
          // Win32 silently strips trailing ASCII dots/spaces and intermediate NTFS ADS (:stream)
          return seg.replace(/:[^/]*$/, "").replace(/[ .]+$/, "");
        })
        .join("/")
    : norm;
  return cleaned
    .replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, "")
    .normalize("NFKC")
    .toUpperCase()
    .toLowerCase();
}

let cachedRawDataDir: string | undefined;
let cachedFoldedDataDir = "";

export function isSensitivePath(resolvedPath: string): boolean {
  if (hiddenCredentialPath(resolvedPath) !== null) return true;
  const lower = foldPath(resolvedPath);
  if (process.dataDir) {
    if (process.dataDir !== cachedRawDataDir) {
      cachedRawDataDir = process.dataDir;
      cachedFoldedDataDir = foldPath(process.dataDir);
    }
    if (cachedFoldedDataDir && (lower === cachedFoldedDataDir || lower.startsWith(`${cachedFoldedDataDir}/`))) {
      return true;
    }
  }
  const segments = lower.split("/").filter(Boolean);
  const fileName = segments[segments.length - 1] ?? "";
  return (
    segments.some((seg) => SENSITIVE_DIR_SEGMENTS.has(seg)) ||
    SENSITIVE_SUBPATHS.some((sub) => lower.includes(sub)) ||
    SENSITIVE_FILENAMES.has(fileName) ||
    fileName.startsWith(".env.") ||
    SENSITIVE_EXTENSIONS.some((ext) => fileName.endsWith(ext))
  );
}

/** Compared step by step: a pattern of many `*` would keep a regular expression busy for minutes. */
function globMatches(pattern: string[], name: string): boolean {
  let ends = new Set([0]);
  for (const part of pattern) {
    const next = new Set<number>();
    for (const at of ends) {
      if (part === "*") for (let i = at; i <= name.length; i++) next.add(i);
      else if (at < name.length && (part === "?" || part.startsWith("[") || part === name[at])) next.add(at + 1);
    }
    if (next.size === 0) return false;
    ends = next;
  }
  return ends.has(name.length);
}

/** Whether a shell pattern such as `.env*` can stand for a file that usually holds credentials. */
export function globMatchesSensitiveName(word: string): boolean {
  const name = foldPath(word).split("/").pop() ?? "";
  const literal = name.replace(/\[[^\]]*\]|[*?]/g, "");
  // `*` and `*.json` match nearly everything, so they say nothing about credentials
  if (literal === name || /^\*\.\w+$/.test(name)) return false;
  if (!name.startsWith(".") && literal.length < 3) return false;
  const pattern = name.match(/\[[^\]]+\]|[\s\S]/g) ?? [];
  return [...SENSITIVE_FILENAMES, ...SENSITIVE_DIR_SEGMENTS].some((known) => globMatches(pattern, known));
}

/**
 * Resolves symlinks component-by-component (including intermediate directory
 * symlinks, up to 16 total hops) so symlinks like `workspace/link -> ~/.ssh`
 * cannot bypass `isSensitivePath` or workspace containment checks.
 * Fails closed (throws) if a symlink chain exceeds 16 hops.
 */
export async function resolveSymlinkTarget(resolvedPath: string): Promise<string> {
  const norm = normalizePosixPath(resolvedPath);
  const splitRoot = (p: string): { root: string; rest: string[] } => {
    const drive = /^([A-Za-z]:)(?:\/|$)/.exec(p);
    if (drive) {
      const rest = p.slice(drive[1].length).split("/").filter(Boolean);
      return { root: drive[1], rest };
    }
    if (p.startsWith("/")) {
      return { root: "/", rest: p.split("/").filter(Boolean) };
    }
    return { root: "", rest: p.split("/").filter(Boolean) };
  };

  const initial = splitRoot(norm);
  let current = initial.root;
  const queue = [...initial.rest];
  let hops = 0;

  while (queue.length > 0) {
    const seg = queue.shift()!;
    const next = current === "/" ? `/${seg}` : current ? `${current}/${seg}` : seg;
    const st = await fs.lstat(next).catch(() => null);
    if (st && st.isSymbolicLink()) {
      if (hops >= 16) {
        throw new Error("Symlink hop limit exceeded (possible symlink loop or escape)");
      }
      const target = await fs.readlink(next).catch(() => null);
      if (target) {
        hops++;
        const normTarget = normalizePosixPath(target);
        const isTargetAbs = normTarget.startsWith("/") || /^[A-Za-z]:\//.test(normTarget);
        const expanded = isTargetAbs
          ? normTarget
          : normalizePosixPath(`${current === "/" ? "" : current}/${target}`);
        const remaining = queue.join("/");
        const combined = remaining ? `${expanded}/${remaining}` : expanded;
        const nextNorm = normalizePosixPath(combined);
        const nextSplit = splitRoot(nextNorm);
        current = nextSplit.root;
        queue.length = 0;
        queue.push(...nextSplit.rest);
        continue;
      }
    }
    current = next;
  }
  return current || norm;
}

/**
 * Checks whether a canonicalized `realPath` remains inside the canonicalized
 * `workspaceDir` (preventing symlink escapes outside the bound workspace).
 */
export async function isRealPathInsideWorkspace(
  realPath: string,
  workspaceDir?: string,
): Promise<boolean> {
  const bound = workspaceDir?.trim();
  if (!bound) return true;
  const realWs = await resolveSymlinkTarget(bound);
  const normWs = normalizePosixPath(realWs);
  const normTarget = normalizePosixPath(realPath);
  const isWindowsDrive = /^[A-Z]:\//.test(normWs) || /^[A-Z]:\//.test(normTarget);
  const caseFold = isWindowsDrive || detectPlatform() === "macos";
  const a = caseFold ? normTarget.toLowerCase() : normTarget;
  const b = caseFold ? normWs.toLowerCase() : normWs;
  return a === b || a.startsWith(`${b}/`);
}

/**
 * Evaluates whether a local read (`read_text_file` / `list_directory` /
 * `search_workspace` / `glob_files`) is safe to run automatically inside the
 * bound workspace or must prompt the user for explicit approval.
 */
export function checkReadPathSecurity(
  rawPath: string,
  workspaceDir?: string,
): ReadPathSecurityCheck {
  const resolved = resolveToolPath(rawPath, workspaceDir);
  if (!resolved) {
    return { allowed: false, requiresApproval: false, isSensitive: false, resolvedPath: "" };
  }

  if (isSpillFile(resolved)) {
    return { allowed: true, requiresApproval: false, isSensitive: false, resolvedPath: resolved };
  }

  if (isSensitivePath(resolved)) {
    return {
      allowed: false,
      requiresApproval: true,
      isSensitive: true,
      resolvedPath: resolved,
      reason: "Sensitive credential or system container path — requires explicit approval",
    };
  }

  const bound = workspaceDir?.trim();
  if (!bound) {
    return {
      allowed: false,
      requiresApproval: true,
      isSensitive: false,
      resolvedPath: resolved,
      reason: "No workspace folder bound — approve local filesystem read",
    };
  }

  const normWs = normalizePosixPath(bound);
  const isWindowsDrive = /^[A-Za-z]:\//.test(normWs) || /^[A-Za-z]:\//.test(resolved);
  const caseFold = isWindowsDrive || detectPlatform() === "macos";
  const targetCmp = caseFold ? resolved.toLowerCase() : resolved;
  const wsCmp = caseFold ? normWs.toLowerCase() : normWs;
  const insideWorkspace = targetCmp === wsCmp || targetCmp.startsWith(`${wsCmp}/`);
  if (!insideWorkspace) {
    return {
      allowed: false,
      requiresApproval: true,
      isSensitive: false,
      resolvedPath: resolved,
      reason: "Path is outside the bound workspace folder",
    };
  }

  return {
    allowed: true,
    requiresApproval: false,
    isSensitive: false,
    resolvedPath: resolved,
  };
}
