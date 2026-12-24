import * as fs from "fs/promises";
import os from "os";
import process, { spawn } from "process";
import {
  getLastChromeSearchDiagnostic,
  isChromeMcpConnected,
  searchInConnectedChrome,
} from "./mcp-stdio";
import { fetchWebPage } from "./web";

export const MAX_AGENT_STEPS = 8;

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

export function isMutatingTool(name: string): boolean {
  return (
    name === "write_text_file" ||
    name === "edit_file" ||
    name === "run_shell" ||
    name === "run_applescript" ||
    name === "open_app_or_url"
  );
}

export interface OpenAIToolDef {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const MAX_TOOL_OUTPUT_CHARS = 2400;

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
    let base = parseUnary();
    if (tokens![pos] === "^") {
      pos++;
      const exp = parsePower();
      base = Math.pow(base, exp);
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

/**
 * Curated 4-tool local harness (capped well below the 8-tool reliability limit
 * for 9B/12B local models).
 */
export const WEB_TOOLS: OpenAIToolDef[] = [
  {
    type: "function",
    function: {
      name: "web_search",
      description: "Search the live web for current facts, news, weather, or docs. Returns titles, URLs, and snippets.",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Search query string" },
          limit: { type: "number", description: "Max results (default 5, max 8)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "fetch_url",
      description: "Fetch and extract readable text from an http/https webpage URL.",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "Full http:// or https:// URL" },
        },
        required: ["url"],
        additionalProperties: false,
      },
    },
  },
];

export const CURATED_TOOLS: OpenAIToolDef[] = [
  {
    type: "function",
    function: {
      name: "get_system_info",
      description: "Return the local OS, CPU architecture, and current ISO timestamp.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "calculate",
      description: "Evaluate a numeric math expression (+, -, *, /, %, ^, parentheses).",
      parameters: {
        type: "object",
        properties: {
          expression: { type: "string", description: "Math expression, e.g. '(200 * 0.75) / 6.9'" },
        },
        required: ["expression"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "list_directory",
      description: "List up to 40 file/folder names in a local directory (read-only).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Absolute directory path" },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_text_file",
      description: "Read a UTF-8 text file with optional 1-based startLine/endLine slicing to save context tokens.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Absolute or workspace-relative file path" },
          startLine: { type: "number", description: "Optional 1-based start line" },
          endLine: { type: "number", description: "Optional 1-based end line (inclusive)" },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_clipboard",
      description: "Read the current plain text in the macOS system clipboard (read-only).",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "read_chrome_tab",
      description: "Read the title, URL, and page text of the currently active tab in Google Chrome on macOS (read-only).",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "ask_user",
      description:
        "Pause and ask the user a clarifying question with optional clickable choices when requirements or target paths are ambiguous.",
      parameters: {
        type: "object",
        properties: {
          question: { type: "string", description: "Clear, concise question for the user" },
          options: {
            type: "array",
            items: { type: "string" },
            description: "Optional 2-4 short clickable answer choices",
          },
        },
        required: ["question"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_text_file",
      description: "Write UTF-8 text to a file (requires user approval before execution).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Absolute or workspace-relative file path" },
          content: { type: "string", description: "Complete file content to write" },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_shell",
      description: "Run a shell command in the bound workspace (requires user approval before execution).",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Shell command to execute" },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_applescript",
      description: "Execute macOS AppleScript to automate Notes, Reminders, Calendar, Finder, or system actions (requires user approval).",
      parameters: {
        type: "object",
        properties: {
          script: { type: "string", description: "AppleScript source code" },
        },
        required: ["script"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "edit_file",
      description:
        "Precisely replace an exact text snippet inside an existing local file (safer and more compact than rewriting the whole file; requires user approval).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to workspace or absolute" },
          old_str: { type: "string", description: "Exact existing text to locate and replace" },
          new_str: { type: "string", description: "Replacement text" },
          replace_all: {
            type: "boolean",
            description: "Replace all occurrences instead of the first match (default false)",
          },
        },
        required: ["path", "old_str", "new_str"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "update_plan",
      description:
        "Update the visible step-by-step task checklist shown to the user during multi-step tasks.",
      parameters: {
        type: "object",
        properties: {
          steps: {
            type: "array",
            items: {
              type: "object",
              properties: {
                title: { type: "string" },
                status: { type: "string", enum: ["pending", "in_progress", "done"] },
              },
              required: ["title", "status"],
            },
          },
        },
        required: ["steps"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "open_app_or_url",
      description: "Open a macOS application, local file, or https URL via `open` (requires user approval).",
      parameters: {
        type: "object",
        properties: {
          target: { type: "string", description: "Application name (e.g. Safari), file path, or https:// URL" },
        },
        required: ["target"],
        additionalProperties: false,
      },
    },
  },
];

function normalizePosixPath(p: string): string {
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

function resolveToolPath(rawPath: string, workspaceDir?: string): string {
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

/**
 * Evaluates whether a local read (`read_text_file` / `list_directory`) is safe
 * to run automatically inside the bound workspace or must prompt the user for
 * explicit approval (defense against indirect prompt injection under macOS FDA).
 */
export function checkReadPathSecurity(
  rawPath: string,
  workspaceDir?: string,
): ReadPathSecurityCheck {
  const resolved = resolveToolPath(rawPath, workspaceDir);
  if (!resolved) {
    return { allowed: false, requiresApproval: false, isSensitive: false, resolvedPath: "" };
  }
  const lower = resolved.toLowerCase();
  const segments = lower.split("/").filter(Boolean);
  const fileName = segments[segments.length - 1] ?? "";

  const isSensitive =
    segments.some((seg) => SENSITIVE_DIR_SEGMENTS.has(seg)) ||
    SENSITIVE_SUBPATHS.some((sub) => lower.includes(sub)) ||
    SENSITIVE_FILENAMES.has(fileName) ||
    SENSITIVE_EXTENSIONS.some((ext) => fileName.endsWith(ext));

  if (isSensitive) {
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

export async function executeLocalTool(
  name: string,
  rawArgs: string,
  workspaceDir?: string,
  onProgress?: (partial: string) => void,
): Promise<string> {
  let args: Record<string, unknown> = {};
  if (rawArgs.trim()) {
    try {
      args = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      return `Error: invalid JSON arguments: ${rawArgs.slice(0, 120)}`;
    }
  }

  try {
    switch (name) {
      case "get_system_info":
        return JSON.stringify({
          platform: process.platform,
          arch: process.arch,
          workspaceDir: workspaceDir || null,
          now: new Date().toISOString(),
          home: (() => {
            try {
              return os.homedir();
            } catch {
              return null;
            }
          })(),
        });

      case "calculate": {
        const expr = String(args.expression ?? "");
        const value = safeCalculate(expr);
        return JSON.stringify({ expression: expr, result: value });
      }

      case "list_directory": {
        const dirPath = resolveToolPath(String(args.path ?? workspaceDir ?? ""), workspaceDir);
        if (!dirPath) return "Error: path is required";
        const entries = await fs.readdir(dirPath);
        const limited = entries.slice(0, 40);
        return compactToolOutput(
          JSON.stringify({
            path: dirPath,
            total: entries.length,
            entries: limited,
            truncated: entries.length > limited.length,
          }),
        );
      }

      case "read_text_file": {
        const filePath = resolveToolPath(String(args.path ?? ""), workspaceDir);
        if (!filePath) return "Error: path is required";
        const content = await fs.readFile(filePath, "utf8");
        const startLine = typeof args.startLine === "number" ? Math.max(1, Math.floor(args.startLine)) : undefined;
        const endLine = typeof args.endLine === "number" ? Math.max(1, Math.floor(args.endLine)) : undefined;
        if (startLine !== undefined || endLine !== undefined) {
          const lines = content.split(/\r?\n/);
          const from = (startLine ?? 1) - 1;
          const to = endLine ?? lines.length;
          const slice = lines
            .slice(from, to)
            .map((l, idx) => `${from + idx + 1}: ${l}`)
            .join("\n");
          return compactToolOutput(
            `[Lines ${from + 1}-${Math.min(to, lines.length)} of ${lines.length}]\n${slice}`,
          );
        }
        return compactToolOutput(content);
      }

      case "read_clipboard": {
        const out = await new Promise<string>((resolve) => {
          let buf = "";
          const child = spawn("/usr/bin/pbpaste", [], { lines: true });
          child.on("stdout", (line) => {
            buf += `${line}\n`;
          });
          child.on("exit", () => resolve(buf.trim()));
        });
        return compactToolOutput(out || "(clipboard is empty)");
      }

      case "read_chrome_tab": {
        const tabMeta = await new Promise<string>((resolve) => {
          let buf = "";
          const child = spawn(
            "/usr/bin/osascript",
            ["-e", 'tell application "Google Chrome" to get (title of active tab of front window) & " ||| " & (URL of active tab of front window)'],
            { lines: true },
          );
          child.on("stdout", (line) => {
            buf += line;
          });
          child.on("exit", () => resolve(buf.trim()));
        });
        const [title, url] = tabMeta.split(" ||| ");
        if (!url || !/^https?:\/\//i.test(url)) {
          return JSON.stringify({ title: title || "(no active web tab)", url: url || "" });
        }
        let pageText = "";
        try {
          pageText = await fetchWebPage(url, 4000);
        } catch {
          pageText = "(could not fetch page HTML directly — connect Chrome MCP in Settings to inspect logged-in pages)";
        }
        return compactToolOutput(`Title: ${title}\nURL: ${url}\n\n${pageText}`);
      }

      case "web_search": {
        const query = String(args.query ?? "").trim();
        if (!query) return "Error: query is required";
        const limit = typeof args.limit === "number" ? Math.min(8, Math.max(1, Math.floor(args.limit))) : 5;
        if (!isChromeMcpConnected()) {
          return `Live web search is unavailable because Chrome MCP is not connected. Do NOT retry web_search; tell the user they can enable Chrome MCP in Settings -> Connectors, or answer using local knowledge.`;
        }
        const hits = await searchInConnectedChrome(query, limit);
        if (hits.length === 0) {
          const diag = getLastChromeSearchDiagnostic();
          const detail = diag ? ` (${diag})` : "";
          return `No web results found for "${query}"${detail}. Do NOT keep retrying web_search; summarize what you know or inform the user.`;
        }
        const formatted = hits
          .map((h, i) => `${i + 1}. **${h.title}**\n   URL: ${h.url}\n   ${h.snippet}`)
          .join("\n\n");
        return compactToolOutput(formatted);
      }

      case "fetch_url": {
        const url = String(args.url ?? "").trim();
        if (!url) return "Error: url is required";
        const text = await fetchWebPage(url);
        return compactToolOutput(text || "(empty page)");
      }

      case "run_applescript": {
        const script = String(args.script ?? "").trim();
        if (!script) return "Error: script is required";
        const output = await new Promise<string>((resolve) => {
          let buf = "";
          const child = spawn("/usr/bin/osascript", ["-e", script], { lines: true });
          child.on("stdout", (line) => {
            buf += `${line}\n`;
          });
          child.on("stderr", (line) => {
            buf += `${line}\n`;
          });
          child.on("exit", (res) => {
            resolve(`${buf.trim()}\n[exit ${res.code ?? -1}]`.trim());
          });
        });
        return compactToolOutput(output);
      }

      case "open_app_or_url": {
        const target = String(args.target ?? "").trim();
        if (!target) return "Error: target is required";
        const openArgs = /^https?:\/\//i.test(target) || target.startsWith("/") ? [target] : ["-a", target];
        const code = await new Promise<number | null>((resolve) => {
          const child = spawn("/usr/bin/open", openArgs, { lines: true });
          child.on("exit", (res) => resolve(res.code ?? null));
        });
        return JSON.stringify({ ok: code === 0, target, exitCode: code });
      }

      case "write_text_file": {
        const filePath = resolveToolPath(String(args.path ?? ""), workspaceDir);
        if (!filePath) return "Error: path is required";
        const content = String(args.content ?? "");
        await fs.writeFile(filePath, content);
        return JSON.stringify({ ok: true, path: filePath, bytes: content.length });
      }

      case "edit_file": {
        const filePath = resolveToolPath(String(args.path ?? ""), workspaceDir);
        if (!filePath) return "Error: path is required";
        const oldStr = String(args.old_str ?? "");
        const newStr = String(args.new_str ?? "");
        if (!oldStr) return "Error: old_str must be non-empty";
        const current = await fs.readFile(filePath, "utf8");
        if (!current.includes(oldStr)) {
          return `Error: old_str not found in ${filePath}. Read the file first to copy exact lines.`;
        }
        const replaceAll = Boolean(args.replace_all);
        const updated = replaceAll
          ? current.split(oldStr).join(newStr)
          : current.replace(oldStr, newStr);
        const count = replaceAll ? current.split(oldStr).length - 1 : 1;
        await fs.writeFile(filePath, updated);
        return JSON.stringify({ ok: true, path: filePath, replacements: count });
      }

      case "run_shell": {
        const command = String(args.command ?? "").trim();
        if (!command) return "Error: command is required";
        const fullCmd = workspaceDir ? `cd "${workspaceDir.replace(/"/g, '\\"')}" && ${command}` : command;
        const output = await new Promise<string>((resolve) => {
          let buf = "";
          let lastEmit = 0;
          const emit = () => {
            if (!onProgress) return;
            const now = Date.now();
            if (now - lastEmit >= 120) {
              lastEmit = now;
              onProgress(buf.slice(-1600));
            }
          };
          const child = spawn("sh", ["-c", fullCmd], { lines: true });
          child.on("stdout", (line) => {
            buf += `${line}\n`;
            emit();
          });
          child.on("stderr", (line) => {
            buf += `${line}\n`;
            emit();
          });
          child.on("exit", (res) => {
            resolve(`${buf.trim()}\n[exit ${res.code ?? -1}]`.trim());
          });
        });
        return compactToolOutput(output);
      }

      default:
        return `Error: unknown tool "${name}"`;
    }
  } catch (err) {
    return `Error running ${name}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
