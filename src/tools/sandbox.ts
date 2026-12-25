import * as fs from "fs/promises";
import os from "os";
import process from "process";

export const MAX_AGENT_STEPS = 8;
export const MAX_TOOL_OUTPUT_CHARS = 2400;
export const DEFAULT_TOOL_TIMEOUT_MS = 20_000;
export const DEFAULT_SHELL_TIMEOUT_MS = 60_000;

/**
 * Enforces a hard deadline on async tool execution so hanging network/MCP/CLI
 * calls return a structured timeout error instead of stalling the agent loop.
 */
export async function withToolTimeout<T>(
  toolName: string,
  timeoutMs: number,
  fn: () => Promise<T>,
  onTimeout?: () => void,
): Promise<T> {
  if (timeoutMs <= 0) return fn();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      fn(),
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          try {
            onTimeout?.();
          } catch {
            // ignore cleanup error on timeout
          }
          reject(new Error(`Tool "${toolName}" timed out after ${Math.round(timeoutMs / 1000)}s`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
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
export async function spillAndCompactToolOutput(
  toolName: string,
  raw: string,
  limit = MAX_TOOL_OUTPUT_CHARS,
): Promise<string> {
  if (raw.length <= limit) return raw;
  const compact = compactToolOutput(raw, limit);
  if (!process.dataDir) return compact;
  try {
    const dir = `${process.dataDir}/spills`;
    await fs.mkdir(dir, { recursive: true });
    const safeName = toolName.replace(/[^a-zA-Z0-9_-]/g, "_");
    const spillPath = `${dir}/${safeName}-${Date.now().toString(36)}.txt`;
    await fs.writeFile(spillPath, raw);
    return `${compact}\n\n[Full ${raw.length}-char output spilled to: ${spillPath}]`;
  } catch {
    return compact;
  }
}

/**
 * Loop-hygiene guard preventing local 9B/12B models from spinning on identical
 * repeated tool calls.
 */
export class RepeatCallGuard {
  private seen = new Set<string>();

  check(name: string, rawArgs: string): { repeated: boolean; advisory?: string } {
    const key = `${name}::${rawArgs.trim()}`;
    if (this.seen.has(key)) {
      return {
        repeated: true,
        advisory: `Guard: "${name}" was already called with identical arguments in this turn. Do not repeat it; synthesize your final answer now.`,
      };
    }
    this.seen.add(key);
    return { repeated: false };
  }
}

/**
 * Pure recursive-descent arithmetic evaluator (zero eval/Function, safe under
 * NSH's hardened release QuickJS VM). Supports +, -, *, /, %, ^ and ().
 */
export function safeCalculate(expression: string): number {
  const tokens = expression.match(/\d+(?:\.\d+)?|[+\-*/%^()]/g);
  if (!tokens || tokens.join("") !== expression.replace(/\s+/g, "")) {
    throw new Error("Unsupported characters in expression");
  }
  let pos = 0;

  function parseExpr(): number {
    let left = parseTerm();
    while (tokens![pos] === "+" || tokens![pos] === "-") {
      const op = tokens![pos++];
      const right = parseTerm();
      left = op === "+" ? left + right : left - right;
    }
    return left;
  }

  function parseTerm(): number {
    let left = parsePower();
    while (tokens![pos] === "*" || tokens![pos] === "/" || tokens![pos] === "%") {
      const op = tokens![pos++];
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
    if (tokens![pos] === "^") {
      pos++;
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  }

  function parseUnary(): number {
    if (tokens![pos] === "-") {
      pos++;
      return -parseUnary();
    }
    if (tokens![pos] === "+") {
      pos++;
      return parseUnary();
    }
    return parsePrimary();
  }

  function parsePrimary(): number {
    const tok = tokens![pos];
    if (tok === "(") {
      pos++;
      const val = parseExpr();
      if (tokens![pos] !== ")") throw new Error("Unclosed parenthesis");
      pos++;
      return val;
    }
    if (tok !== undefined && /^\d/.test(tok)) {
      pos++;
      return Number(tok);
    }
    throw new Error(`Unexpected token: ${tok ?? "EOF"}`);
  }

  const result = parseExpr();
  if (pos !== tokens.length) throw new Error(`Trailing token: ${tokens[pos]}`);
  if (!Number.isFinite(result)) throw new Error("Result is not finite");
  return result;
}

export function normalizePosixPath(p: string): string {
  const isAbs = p.startsWith("/");
  const parts = p.split("/");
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
    const home = os.homedir();
    return normalizePosixPath(`${home}${p.slice(1)}`);
  }
  if (p.startsWith("/")) return normalizePosixPath(p);
  if (p.length >= 3 && p[1] === ":" && (p[2] === "\\" || p[2] === "/")) return p;
  if (workspaceDir) {
    let base = workspaceDir.trim();
    while (base.endsWith("/")) base = base.slice(0, -1);
    return normalizePosixPath(`${base}/${p}`);
  }
  return normalizePosixPath(p);
}

const SENSITIVE_DIR_SEGMENTS = new Set([
  ".ssh",
  ".aws",
  ".gnupg",
  ".kube",
  "keychains",
]);

const SENSITIVE_SUBPATHS = [
  "/library/application support/google/chrome",
  "/library/mail",
  "/library/messages",
  "/library/cookies",
  "/library/keychains",
];

const SENSITIVE_FILENAMES = new Set([
  ".env",
  ".env.local",
  ".env.production",
  ".env.development",
  ".netrc",
  ".npmrc",
  "id_rsa",
  "id_ed25519",
  "id_ecdsa",
  "credentials.json",
  "devtoolsactiveport",
]);

const SENSITIVE_EXTENSIONS = [".pem", ".key", ".p12", ".pfx", ".keystore"];

export interface ReadPathSecurityCheck {
  allowed: boolean;
  requiresApproval: boolean;
  isSensitive: boolean;
  resolvedPath: string;
  reason?: string;
}

export function isSensitivePath(resolvedPath: string): boolean {
  const lower = resolvedPath.toLowerCase();
  const segments = lower.split("/").filter(Boolean);
  const fileName = segments[segments.length - 1] ?? "";
  return (
    segments.some((seg) => SENSITIVE_DIR_SEGMENTS.has(seg)) ||
    SENSITIVE_SUBPATHS.some((sub) => lower.includes(sub)) ||
    SENSITIVE_FILENAMES.has(fileName) ||
    SENSITIVE_EXTENSIONS.some((ext) => fileName.endsWith(ext))
  );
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
  const insideWorkspace = resolved === normWs || resolved.startsWith(`${normWs}/`);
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
