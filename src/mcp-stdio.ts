import * as fs from "fs/promises";
import os from "os";
import { spawn, type ChildProcess } from "process";
import type { OpenAIToolDef } from "./harness";
import type { WebSearchResult } from "./web";

export interface StdioMcpTool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface StdioMcpConnection {
  name: string;
  command: string;
  tools: StdioMcpTool[];
}

interface PendingReq {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

let activeProc: ChildProcess | null = null;
let activeConn: StdioMcpConnection | null = null;
let reqId = 1;
const pending = new Map<number, PendingReq>();

const CURATED_CHROME_TOOLS = new Set([
  "list_pages",
  "select_page",
  "new_page",
  "close_page",
  "navigate_page",
  "take_snapshot",
  "evaluate_script",
  "click",
  "fill",
]);

function sendJsonRpc(method: string, params: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<unknown> {
  if (!activeProc) {
    return Promise.reject(new Error("Chrome MCP process is not running"));
  }
  const id = reqId++;
  const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error(`Chrome MCP timeout on ${method}`));
    }, timeoutMs);
    pending.set(id, { resolve, reject, timer });
    try {
      activeProc!.write(payload);
    } catch (err) {
      clearTimeout(timer);
      pending.delete(id);
      reject(err instanceof Error ? err : new Error(String(err)));
    }
  });
}

function sendNotification(method: string, params: Record<string, unknown> = {}) {
  if (!activeProc) return;
  try {
    activeProc.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  } catch {
    // ignore
  }
}

async function resolveChromeMcpBinary(): Promise<{ cmd: string; args: string[] }> {
  const candidates = [
    "/opt/homebrew/bin/chrome-devtools-mcp",
    "/usr/local/bin/chrome-devtools-mcp",
  ];
  try {
    const home = os.homedir();
    const nvmDir = `${home}/.nvm/versions/node`;
    const versions = await fs.readdir(nvmDir).catch(() => [] as string[]);
    for (const v of versions.reverse()) {
      candidates.unshift(`${nvmDir}/${v}/bin/chrome-devtools-mcp`);
    }
  } catch {
    // ignore
  }

  for (const bin of candidates) {
    try {
      if (await fs.exists(bin)) {
        return { cmd: "/usr/bin/env", args: [bin, "--autoConnect", "--no-usage-statistics"] };
      }
    } catch {
      // ignore
    }
  }
  return {
    cmd: "/usr/bin/env",
    args: ["chrome-devtools-mcp", "--autoConnect", "--no-usage-statistics"],
  };
}

export function isChromeMcpConnected(): boolean {
  return activeProc !== null && activeConn !== null;
}

export function disconnectChromeMcp(): void {
  for (const [, p] of pending) {
    clearTimeout(p.timer);
    p.reject(new Error("Chrome MCP disconnected"));
  }
  pending.clear();
  if (activeProc) {
    try {
      activeProc.kill();
    } catch {
      // ignore
    }
    activeProc = null;
  }
  activeConn = null;
}

/**
 * Connects Stoa to the user's already-open local Google Chrome via
 * `chrome-devtools-mcp --autoConnect` over newline-delimited JSON-RPC stdio.
 */
export async function connectChromeMcp(onExit?: () => void): Promise<StdioMcpConnection> {
  disconnectChromeMcp();

  const { cmd, args } = await resolveChromeMcpBinary();
  // Ensure PATH includes nvm / homebrew node so `#!/usr/bin/env node` resolves cleanly
  let extraPath = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin";
  try {
    const home = os.homedir();
    const nvmDir = `${home}/.nvm/versions/node`;
    const versions = await fs.readdir(nvmDir).catch(() => [] as string[]);
    const latest = versions.sort().pop();
    if (latest) extraPath = `${nvmDir}/${latest}/bin:${extraPath}`;
  } catch {
    // ignore
  }

  const shellCmd = `PATH="${extraPath}:$PATH" "${args[0]}" --autoConnect --no-usage-statistics`;
  const proc = spawn("sh", ["-c", shellCmd], { lines: true, stdin: "pipe" });
  activeProc = proc;

  proc.on("stdout", (line) => {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) return;
    try {
      const msg = JSON.parse(trimmed) as {
        id?: number;
        result?: unknown;
        error?: { message?: string };
      };
      if (typeof msg.id === "number") {
        const entry = pending.get(msg.id);
        if (entry) {
          clearTimeout(entry.timer);
          pending.delete(msg.id);
          if (msg.error) {
            entry.reject(new Error(msg.error.message ?? "Chrome MCP error"));
          } else {
            entry.resolve(msg.result);
          }
        }
      }
    } catch {
      // ignore non-JSON log lines
    }
  });

  proc.on("exit", () => {
    if (activeProc === proc) {
      activeProc = null;
      activeConn = null;
    }
    for (const [, p] of pending) {
      clearTimeout(p.timer);
      p.reject(new Error("Chrome MCP exited"));
    }
    pending.clear();
    onExit?.();
  });

  await sendJsonRpc(
    "initialize",
    {
      protocolVersion: "2025-03-26",
      capabilities: {},
      clientInfo: { name: "Stoa", version: "0.1.0" },
    },
    12_000,
  );
  sendNotification("notifications/initialized", {});

  const listRes = (await sendJsonRpc("tools/list", {}, 10_000)) as {
    tools?: Array<{ name: string; description?: string; inputSchema?: Record<string, unknown> }>;
  };

  const tools: StdioMcpTool[] = (listRes?.tools ?? [])
    .filter((t) => CURATED_CHROME_TOOLS.has(t.name))
    .map((t) => ({
      name: `chrome__${t.name}`,
      description: t.description ?? `Chrome DevTools tool: ${t.name}`,
      inputSchema: t.inputSchema ?? { type: "object", properties: {} },
    }));

  activeConn = {
    name: "Local Chrome (CDP)",
    command: cmd,
    tools,
  };
  return activeConn;
}

export function chromeMcpToolsToOpenAI(tools: StdioMcpTool[]): OpenAIToolDef[] {
  return tools.map((t) => ({
    type: "function",
    function: {
      name: t.name,
      description: t.description,
      parameters: t.inputSchema,
    },
  }));
}

export async function callChromeMcpTool(prefixedName: string, rawArgs: string): Promise<string> {
  const realName = prefixedName.replace(/^chrome__/, "");
  let parsedArgs: Record<string, unknown> = {};
  if (rawArgs.trim()) {
    try {
      parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      return `Error: invalid JSON args for ${realName}`;
    }
  }
  const res = (await sendJsonRpc("tools/call", { name: realName, arguments: parsedArgs }, 20_000)) as {
    content?: Array<{ type?: string; text?: string }>;
  };
  const texts = (res?.content ?? [])
    .filter((c) => typeof c.text === "string")
    .map((c) => c.text!);
  return texts.join("\n") || JSON.stringify(res);
}

/**
 * Executes a real search inside the user's open Chrome browser via
 * `chrome-devtools-mcp`, extracting rendered Google/Bing search results and
 * closing the temporary tab cleanly afterwards.
 */
export async function searchInConnectedChrome(query: string, limit = 5): Promise<WebSearchResult[]> {
  if (!isChromeMcpConnected()) return [];
  const q = query.trim();
  if (!q) return [];

  let openedPageId: number | null = null;
  try {
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(q)}&hl=zh-CN`;
    const newPageOut = await callChromeMcpTool(
      "chrome__new_page",
      JSON.stringify({ url: searchUrl, timeout: 10000 }),
    );
    const idMatch = newPageOut.match(/(?:pageId|id)[:\s=]+(\d+)/i) ?? newPageOut.match(/^(\d+):/m);
    if (idMatch) openedPageId = Number(idMatch[1]);

    const extractScript = `() => {
      const items = [];
      const nodes = document.querySelectorAll('div.g, div[data-hveid] h3');
      const seen = new Set();
      for (const h3 of document.querySelectorAll('h3')) {
        const a = h3.closest('a');
        if (!a || !a.href || !a.href.startsWith('http') || seen.has(a.href)) continue;
        seen.add(a.href);
        const container = h3.closest('div.g') || a.parentElement?.parentElement || h3.parentElement;
        const snippet = (container?.innerText || '').replace(h3.innerText, '').replace(/\\s+/g, ' ').trim().slice(0, 220);
        items.push({ title: h3.innerText.trim(), url: a.href, snippet });
        if (items.length >= ${limit}) break;
      }
      return JSON.stringify(items);
    }`;

    const evalOut = await callChromeMcpTool(
      "chrome__evaluate_script",
      JSON.stringify({ function: extractScript }),
    );
    const jsonMatch = evalOut.match(/\[[\s\S]*\]/);
    if (!jsonMatch) return [];
    const parsed = JSON.parse(jsonMatch[0]) as WebSearchResult[];
    return Array.isArray(parsed) ? parsed.filter((r) => r.title && r.url) : [];
  } catch {
    return [];
  } finally {
    if (openedPageId !== null) {
      void callChromeMcpTool("chrome__close_page", JSON.stringify({ pageId: openedPageId })).catch(
        () => undefined,
      );
    }
  }
}
