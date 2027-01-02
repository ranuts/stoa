import { ARTIFACT_TOOL_DESCRIPTION } from "../../artifact-skill";
import { LOCAL_MODEL_MCP_TOOLS } from "../../mcp";
import { detectPlatform } from "../../platform";
import type { OpenAIToolDef } from "../../types";
import { getMcpToolAnnotations, getToolDescriptor } from "./registry";
import { MAX_SHELL_TIMEOUT_SEC } from "./sandbox";

export type { OpenAIToolDef };

const READ_ONLY_CHROME_MCP_TOOLS = new Set([
  "chrome__list_pages",
  "chrome__take_snapshot",
  "chrome__take_screenshot",
  "chrome__list_console_messages",
  "chrome__get_console_message",
  "chrome__list_network_requests",
  "chrome__get_network_request",
]);

const READ_ONLY_GMAIL_TOOLS = new Set([
  "gmail__list_messages",
  "gmail__search_messages",
  "gmail__read_message",
  "gmail__get_message",
  "gmail__get_profile",
]);

const READ_ONLY_SIM_TOOLS = new Set([
  "sim__list_devices",
  "sim__describe_ui",
  "sim__screenshot",
]);

// A second verb, as in `get_and_delete_item`, may do anything
const READ_ONLY_MCP_VERB_RE =
  /^(?:get|list|read|search|find|fetch|query|describe|inspect|show|check|status)_(?!(?:.*_)?(?:and|then|or)_)/i;

/** Browser, simulator, mail and MCP tools: `chrome__x`, `sim__x`, `gmail__x`, `mcp__x` and `mcp_<server>__x`. */
export function isExternalTool(name: string): boolean {
  return /^(?:chrome|sim|gmail|mcp|mcp_.*?)__/.test(name);
}

/** The name the server gave the tool, without the prefix that routes the call. */
export function externalToolName(name: string): string {
  return isExternalTool(name) ? name.slice(name.indexOf("__") + 2) : name;
}

/** The tool as a person should see it, with where it comes from when that is known. */
export function toolDisplayName(name: string): string {
  if (!isExternalTool(name)) return name;
  const prefix = name.slice(0, name.indexOf("__"));
  const origin =
    prefix === "chrome"
      ? "Chrome"
      : prefix === "sim"
        ? "Simulator"
        : prefix === "gmail"
          ? "Gmail"
          : prefix.replace(/^mcp_?/, "");
  return origin ? `${externalToolName(name)} (${origin})` : externalToolName(name);
}

const DESTRUCTIVE_VERBS = new Set(
  (
    "delete remove destroy drop purge erase wipe clear truncate trash uninstall revoke cancel terminate " +
    "kill send reply forward post publish broadcast tweet merge push deploy release transfer pay " +
    "purchase buy refund charge withdraw overwrite reset archive unsubscribe"
  ).split(" "),
);

/** Imperative destructive verbs that are never benign read-only trailing nouns (unlike `release`, `post`, `archive`, `deleted`). */
const UNAMBIGUOUS_DESTRUCTIVE_VERBS = new Set(
  (
    "delete remove destroy drop purge erase wipe truncate uninstall revoke cancel terminate " +
    "kill send publish broadcast deploy pay buy withdraw overwrite reset unsubscribe"
  ).split(" "),
);

function splitToolWords(name: string): string[] {
  return externalToolName(name)
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/(?!^)[_-]?merge[_-]requests?/, "")
    .split(/[^a-z]+/)
    .filter(Boolean);
}

/** Whether a read-prefixed tool embeds a second action verb before its object (e.g. `query_delete_records`, `fetch_send_email`). */
function hasEmbeddedActionVerb(name: string, verbs: ReadonlySet<string>): boolean {
  const words = splitToolWords(name);
  // Words between the leading read verb (index 0) and the trailing object (last index) act as verbs
  // (`query_delete_records`, `get_revoke_token`), whereas a trailing noun/adjective (`get_release`, `list_deleted`) does not.
  return words.length >= 3 && words.slice(1, -1).some((w) => verbs.has(w));
}

/** Whether any segment after a read prefix is an unambiguous imperative destructive verb (e.g. `get_delete`, `get_user_delete`, `read_purge`). */
function hasUnambiguousDestructiveSegment(name: string): boolean {
  const words = splitToolWords(name);
  return words.length >= 2 && words.slice(1).some((w) => UNAMBIGUOUS_DESTRUCTIVE_VERBS.has(w));
}

/** Whether a tool's annotations or name say that it deletes, sends, publishes or pays. */
export function hasDestructiveName(name: string): boolean {
  const ann = getMcpToolAnnotations(name);
  if (ann?.destructiveHint === true) return true;
  if (hasEmbeddedActionVerb(name, DESTRUCTIVE_VERBS) || hasUnambiguousDestructiveSegment(name)) return true;
  // The server says so itself, which must not hide what the name admits
  if (ann?.readOnlyHint === true && startsReadOnly(name)) return false;
  return hasDestructiveVerb(name);
}

/** What a tool that calls itself read-only cannot begin with. */
const CHANGING_START_RE =
  /^(?:add|append|apply|assign|bash|checkout|click|close|commit|create|download|edit|eval|evaluate|exec|execute|export|fill|grant|import|insert|install|invoke|modify|move|navigate|open|patch|press|put|rename|restart|run|save|set|share|shell|sign|spawn|sql|start|stop|submit|trigger|type|update|upload|upsert|write)(?![a-z])/;

const startsWithChange = (name: string): boolean =>
  externalToolName(name)
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .split("__")
    .some((part) => CHANGING_START_RE.test(part.replace(/^browser_/, "")));

const startsReadOnly = (name: string): boolean => {
  const ext = externalToolName(name);
  return READ_ONLY_MCP_VERB_RE.test(ext) && !ext.includes("__");
};

function hasDestructiveVerb(name: string): boolean {
  return externalToolName(name)
    .replace(/([a-z\d])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/(?!^)[_-]?merge[_-]requests?/, "")
    .split(/[^a-z]+/)
    .some((word) => DESTRUCTIVE_VERBS.has(word) || /^(?:delete|destroy|purge|uninstall)/.test(word));
}

const CHANGING_VERBS = new Set(
  "add append apply assign bash checkout click close commit create download edit eval evaluate exec execute export fill grant import insert install invoke modify move navigate open patch press put rename restart run save set share shell sign spawn sql start stop submit trigger type update upload upsert write".split(
    " ",
  ),
);

const UNAMBIGUOUS_MUTATING_TAIL_VERBS = new Set([
  "exec",
  "execute",
  "eval",
  "evaluate",
  "write",
  "upsert",
  "bash",
  "shell",
  "sql",
  "spawn",
]);

function hasCompoundMutatingVerb(name: string): boolean {
  const words = splitToolWords(name);
  const hasConjunctionMutator = words.some(
    (w, i) =>
      i >= 2 &&
      (words[i - 1] === "and" || words[i - 1] === "then" || words[i - 1] === "or") &&
      (CHANGING_VERBS.has(w) || DESTRUCTIVE_VERBS.has(w)),
  );
  const hasTailMutator = words.length >= 2 && words.slice(1).some((w) => UNAMBIGUOUS_MUTATING_TAIL_VERBS.has(w));
  return (
    hasEmbeddedActionVerb(name, CHANGING_VERBS) ||
    hasEmbeddedActionVerb(name, DESTRUCTIVE_VERBS) ||
    hasUnambiguousDestructiveSegment(name) ||
    hasConjunctionMutator ||
    hasTailMutator
  );
}

export function isMutatingTool(name: string): boolean {
  const builtin = getToolDescriptor(name);
  if (builtin) return builtin.mutating;
  if (name.startsWith("chrome__")) {
    return !READ_ONLY_CHROME_MCP_TOOLS.has(name);
  }
  if (name.startsWith("gmail__")) {
    return !READ_ONLY_GMAIL_TOOLS.has(name);
  }
  if (name.startsWith("sim__")) {
    return !READ_ONLY_SIM_TOOLS.has(name);
  }
  const ann = getMcpToolAnnotations(name);
  if (ann) {
    if (ann.destructiveHint === true) return true;
    if (ann.readOnlyHint === true) return hasDestructiveName(name) || startsWithChange(name) || hasCompoundMutatingVerb(name);
    if (ann.readOnlyHint === false) return true;
  }
  if (isExternalTool(name)) {
    const ext = externalToolName(name);
    if (hasCompoundMutatingVerb(name)) return true;
    if (ext.includes("__") && hasDestructiveName(name)) return true;
    // Registry tools use `mcp_<server>__<tool>` (tool starts after the first `__`).
    // Bare `mcp__` tools may carry a single namespace segment (`mcp__<server>__<tool>`).
    if (name.startsWith("mcp__")) {
      const parts = ext.split("__");
      const candidate = parts.length === 2 ? parts[1] : ext;
      return !READ_ONLY_MCP_VERB_RE.test(candidate);
    }
    return !READ_ONLY_MCP_VERB_RE.test(ext);
  }
  return false;
}

export function isReadFsTool(name: string): boolean {
  return Boolean(getToolDescriptor(name)?.readFs);
}

export function isSensitiveReadTool(name: string): boolean {
  return Boolean(getToolDescriptor(name)?.sensitiveRead);
}

export function isReadOnlyParallelizableTool(name: string): boolean {
  if (getToolDescriptor(name)?.parallelizable) return true;
  // Safe read-only Gmail & MCP tools (chrome__* stays sequential because tabs share active state)
  if ((name.startsWith("gmail__") || name.startsWith("mcp__") || name.startsWith("mcp_")) && !isMutatingTool(name)) {
    return true;
  }
  return false;
}

export const WEB_TOOLS: OpenAIToolDef[] = [
  {
    type: "function",
    function: {
      name: "web_search",
      description:
        "Search the live web for current facts, news, weather, or docs. Returns titles, URLs, and snippets.",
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
          expression: {
            type: "string",
            description: "Math expression, e.g. '(200 * 0.75) / 6.9'",
          },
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
          path: { type: "string", description: "Absolute or workspace-relative directory path" },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "glob_files",
      description:
        "Find files in the bound workspace matching a filename substring or glob pattern (e.g. '*.tsx', 'router', 'src/*.ts'). Read-only.",
      parameters: {
        type: "object",
        properties: {
          pattern: { type: "string", description: "Glob or filename substring pattern" },
          path: {
            type: "string",
            description: "Optional subdirectory within workspace (defaults to workspace root)",
          },
          limit: { type: "number", description: "Max files returned (default 40, max 100)" },
        },
        required: ["pattern"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "search_workspace",
      description:
        "Search text or regex across files in the bound workspace without running shell commands (read-only, skips sensitive files and node_modules/.git).",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Substring or regex pattern to search for" },
          path: {
            type: "string",
            description: "Optional subdirectory within workspace (defaults to workspace root)",
          },
          isRegex: { type: "boolean", description: "Treat query as regular expression (default false)" },
          limit: { type: "number", description: "Max matching lines (default 30, max 80)" },
        },
        required: ["query"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_text_file",
      description:
        "Read a UTF-8 text file with optional 1-based startLine/endLine. Pass a line range for long files, and to read on in a saved tool output.",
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
      description: "Read the current plain text in the system clipboard (read-only).",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "read_chrome_tab",
      description:
        "Read the title, URL, and page text of the currently active tab in Google Chrome on macOS (read-only).",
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
          timeoutSec: {
            type: "integer",
            description: `Seconds the command may run before it is stopped (default 120, max ${MAX_SHELL_TIMEOUT_SEC}). Raise it for builds, installs and test suites.`,
          },
          outsideSandbox: {
            type: "boolean",
            description:
              "Commands can only write to the workspace and the temp folder. Set true, after a command was blocked or when it clearly has to change something else (`brew install`, `git init`, `git config`, deleting a folder that is a git repository), to run it without the sandbox. The user is asked every time.",
          },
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
      description:
        "Execute macOS AppleScript to automate Notes, Reminders, Calendar, Finder, or system actions (requires user approval).",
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
        "Replace an exact text snippet that occurs once inside an existing local file (safer and more compact than rewriting the whole file; requires user approval).",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "File path relative to workspace or absolute" },
          old_str: { type: "string", description: "Exact existing text to locate and replace" },
          new_str: { type: "string", description: "Replacement text" },
          replace_all: {
            type: "boolean",
            description: "Replace every occurrence. Required when old_str is not unique (default false)",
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
      name: "publish_artifact",
      description: ARTIFACT_TOOL_DESCRIPTION,
      parameters: {
        type: "object",
        properties: {
          id: {
            type: "string",
            description: "Stable slug id (e.g. 'pricing-calc'); reuse to create v2/v3",
          },
          title: { type: "string", description: "Short human-readable title" },
          kind: {
            type: "string",
            enum: ["html", "svg", "mermaid", "markdown", "code"],
            description: "Artifact format",
          },
          lang: {
            type: "string",
            description: "Optional language tag when kind is 'code' (e.g. 'ts', 'python')",
          },
          content: { type: "string", description: "Complete self-contained artifact source" },
        },
        required: ["title", "kind", "content"],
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
      description:
        "Open a macOS application, local file, or an explicit https URL given by the user (requires approval). Never guess or invent URLs to look up live news, weather, or stock prices—use web_search instead, or honestly tell the user if web search is disabled.",
      parameters: {
        type: "object",
        properties: {
          target: {
            type: "string",
            description: "Application name (e.g. Safari), file path, or https:// URL",
          },
        },
        required: ["target"],
        additionalProperties: false,
      },
    },
  },
];

export interface ToolSelectionOptions {
  toolsEnabled: boolean;
  webSearchEnabled: boolean;
  canWebSearch: boolean;
  hasWorkspace: boolean;
  permissionMode: "ask" | "readonly" | "auto";
  userText: string;
  routeTarget: "local" | "cloud";
  mcpTools?: OpenAIToolDef[];
  chromeMcpTools?: OpenAIToolDef[];
  /** True when a local simulator is already booted or showing a live frame. */
  simulatorActive?: boolean;
  platform?: string;
}

const WORKSPACE_ONLY_TOOLS = new Set(["glob_files", "search_workspace"]);
const MACOS_ONLY_TOOLS = new Set(["read_chrome_tab", "run_applescript", "open_app_or_url"]);
const DESKTOP_ONLY_TOOLS = new Set([
  "run_shell",
  "list_directory",
  "read_text_file",
  "write_text_file",
  "edit_file",
]);
const CHROME_HINT_RE = /\b(chrome|tab|browser|webpage|page|gmail|github|dom|screenshot|console|network)\b|浏览器|标签页|网页|截图|邮件/i;
const SIMULATOR_HINT_RE = /\b(simulator|emulator|simctl|adb|maestro|xcrun|ui\s+test|iphone\s+sim|android\s+emu)\b|模拟器|真机调试|手机端测试|移动端测试|打开模拟器|启动模拟器/i;
const APP_OR_URL_HINT_RE = /\b(https?:\/\/|open\s+|launch\s+|applescript|safari|finder|notes|calendar|reminders|terminal|spotify|slack|mail)\b|打开|启动|备忘录|日历|提醒事项|访达/i;

/**
 * Context-aware tool pruning: avoids dumping 30+ schemas into a 9B/12B local
 * model prompt, preserving TTFT, KV prefix stability, and tool-call accuracy.
 */
export function selectToolsForTurn(opts: ToolSelectionOptions): OpenAIToolDef[] {
  const out: OpenAIToolDef[] = [];
  const plat = opts.platform ?? detectPlatform();
  const isMac = plat === "macos";
  const isMobile = plat === "ios" || plat === "android";
  const wantsAppOrUrl = APP_OR_URL_HINT_RE.test(opts.userText);

  if (opts.webSearchEnabled && opts.canWebSearch) {
    out.push(...WEB_TOOLS);
  }

  if (opts.toolsEnabled) {
    for (const tool of CURATED_TOOLS) {
      const name = tool.function.name;
      if (opts.permissionMode === "readonly" && isMutatingTool(name)) continue;
      if (!opts.hasWorkspace && WORKSPACE_ONLY_TOOLS.has(name)) continue;
      if (!isMac && MACOS_ONLY_TOOLS.has(name)) continue;
      if (isMobile && DESKTOP_ONLY_TOOLS.has(name)) continue;
      // For local models without a bound workspace, keep the tool surface lean
      // and avoid exposing desktop automation tools unless explicitly requested
      // (prevents 7B-14B models from inventing URLs via open_app_or_url on live queries).
      if (opts.routeTarget === "local" && !opts.hasWorkspace) {
        if (name === "edit_file" || name === "update_plan") continue;
        if ((name === "open_app_or_url" || name === "run_applescript") && !wantsAppOrUrl) {
          continue;
        }
      }
      out.push(tool);
    }

    if (opts.mcpTools && opts.mcpTools.length > 0) {
      const simTools: OpenAIToolDef[] = [];
      const otherMcpTools: OpenAIToolDef[] = [];
      for (const tool of opts.mcpTools) {
        if (tool.function.name.startsWith("sim__")) {
          simTools.push(tool);
        } else {
          otherMcpTools.push(tool);
        }
      }

      if (otherMcpTools.length > 0) {
        const filteredMcp =
          opts.permissionMode === "readonly"
            ? otherMcpTools.filter((t) => !isMutatingTool(t.function.name))
            : otherMcpTools;
        const cap = opts.routeTarget === "local" ? LOCAL_MODEL_MCP_TOOLS : 64;
        out.push(...filteredMcp.slice(0, cap));
      }

      // Built-in local Simulator tools: always exposed on cloud models for seamless
      // agent self-discovery; on local models, attach all 9 tools when the prompt
      // signals mobile/simulator work or a simulator is already booted.
      if (simTools.length > 0) {
        if (
          opts.routeTarget === "cloud" ||
          opts.simulatorActive ||
          SIMULATOR_HINT_RE.test(opts.userText)
        ) {
          const filteredSim =
            opts.permissionMode === "readonly"
              ? simTools.filter((t) => !isMutatingTool(t.function.name))
              : simTools;
          out.push(...filteredSim);
        }
      }
    }

    // Chrome DevTools MCP exposes 25+ tools; on local models only attach them
    // when the user's prompt signals browser/page/Gmail interaction.
    if (opts.chromeMcpTools && opts.chromeMcpTools.length > 0) {
      if (opts.routeTarget === "cloud" || CHROME_HINT_RE.test(opts.userText)) {
        const filteredChrome =
          opts.permissionMode === "readonly"
            ? opts.chromeMcpTools.filter((t) => !isMutatingTool(t.function.name))
            : opts.chromeMcpTools;
        const cap = opts.routeTarget === "local" ? 10 : 40;
        out.push(...filteredChrome.slice(0, cap));
      }
    }
  }

  return out;
}
