import * as fs from "fs/promises";
import os from "os";
import process, { spawn } from "process";

export const MAX_AGENT_STEPS = 8;

export type ApprovalDecision = "allow-once" | "allow-session" | "deny";

export interface ApprovalRequest {
  toolName: string;
  summary: string;
  detail: string;
}

export function isMutatingTool(name: string): boolean {
  return name === "write_text_file" || name === "run_shell";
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
 * returning a compact excerpt + saved path (inspired by DeepSeek Harness `spill`).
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
 * repeated tool calls (inspired by DeepSeek Harness `guard`).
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
      description: "Read a UTF-8 text file (read-only, auto-compacted to fit local context).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Absolute or workspace-relative file path" },
        },
        required: ["path"],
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
];

function resolveToolPath(rawPath: string, workspaceDir?: string): string {
  const p = rawPath.trim();
  if (!p) return "";
  if (p.startsWith("/") || /^[A-Za-z]:[\\/]/.test(p)) return p;
  if (workspaceDir) return `${workspaceDir.replace(/\/+$/, "")}/${p}`;
  return p;
}

export async function executeLocalTool(
  name: string,
  rawArgs: string,
  workspaceDir?: string,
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
        return compactToolOutput(content);
      }

      case "write_text_file": {
        const filePath = resolveToolPath(String(args.path ?? ""), workspaceDir);
        if (!filePath) return "Error: path is required";
        const content = String(args.content ?? "");
        await fs.writeFile(filePath, content);
        return JSON.stringify({ ok: true, path: filePath, bytes: content.length });
      }

      case "run_shell": {
        const command = String(args.command ?? "").trim();
        if (!command) return "Error: command is required";
        const fullCmd = workspaceDir ? `cd "${workspaceDir.replace(/"/g, '\\"')}" && ${command}` : command;
        const output = await new Promise<string>((resolve) => {
          let buf = "";
          const child = spawn("sh", ["-c", fullCmd], { lines: true });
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

      default:
        return `Error: unknown tool "${name}"`;
    }
  } catch (err) {
    return `Error running ${name}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
