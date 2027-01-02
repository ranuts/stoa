import * as fs from "fs/promises";
import { spawn, type ChildProcess } from "process";
import pkg from "../package.json";
import type { OpenAIToolDef } from "./harness";
import { cancelledNotice, MAY_HAVE_RUN } from "./mcp";
import { extractJsonArray } from "ranlexer/stream";
import {
  detectPlatform,
  nvmBinDirs,
  safeHomedir,
  userProgramEnv,
  windowsLauncher,
  type StoaPlatform,
} from "./platform";
import { maskSecretsForCloud } from "./secret-mask";
import type { WebSearchResult } from "./web";

const CHROME_ENDED = "Chrome MCP exited";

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
  /** Stops the time limit, or listening to the caller. */
  settle: () => void;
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

/** `limit` is a time in milliseconds, or a signal that ends the request when it aborts. */
function sendJsonRpc(
  method: string,
  params: Record<string, unknown> = {},
  limit: number | AbortSignal = 15_000,
): Promise<unknown> {
  if (!activeProc) {
    return Promise.reject(new Error("Chrome MCP process is not running"));
  }
  if (typeof limit !== "number" && limit.aborted) return Promise.reject(new Error("Stopped before it was sent"));
  const id = reqId++;
  const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";

  return new Promise((resolve, reject) => {
    const giveUp = () => {
      pending.delete(id);
      reject(new Error(`Chrome MCP timeout on ${method}`));
      if (typeof limit === "number") return;
      try {
        activeProc?.write(`${cancelledNotice(id)}\n`);
      } catch {
        // The program has just ended
      }
    };
    const timer = typeof limit === "number" ? setTimeout(giveUp, limit) : undefined;
    if (typeof limit !== "number") limit.addEventListener("abort", giveUp, { once: true });
    const settle = () => {
      clearTimeout(timer);
      if (typeof limit !== "number") limit.removeEventListener("abort", giveUp);
    };
    pending.set(id, { resolve, reject, settle });
    try {
      activeProc!.write(payload);
    } catch (err) {
      settle();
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

/** Reads `KEY=value` lines up to an empty one, then becomes the program. */
const STDIN_ENV_SCRIPT =
  'while IFS= read -r kv && [ -n "$kv" ]; do export "$kv"; done; exec "$@"';

/**
 * Command line for an MCP server. nsh.json cannot name the programs people use, so a granted
 * one starts them; on macOS and Linux it takes the environment from its input.
 */
export function mcpServerCommand(
  command: string,
  args: string[],
  platform: StoaPlatform,
): { cmd: string; args: string[] } {
  if (platform === "windows") return windowsLauncher(command, args);
  return { cmd: "/bin/sh", args: ["-c", STDIN_ENV_SCRIPT, "sh", command, ...args] };
}

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Reads what the user typed as one `KEY=value` per line; `badLine` is the number of one that is not. */
export function parseEnvLines(text: string): { env?: Record<string, string>; badLine?: string } {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const pairs: Array<[string, string]> = [];
  for (const [index, line] of lines.entries()) {
    const at = line.indexOf("=");
    const key = line.slice(0, Math.max(at, 0)).trim();
    // The line may hold a secret, so it is named by its number
    if (!ENV_NAME.test(key)) return { badLine: String(index + 1) };
    pairs.push([key, line.slice(at + 1).trim()]);
  }
  return pairs.length > 0 ? { env: Object.fromEntries(pairs) } : {};
}

/** The first input of `mcpServerCommand`: secrets here never show in the list of processes. */
export function mcpEnvironmentInput(env: Record<string, string>): string {
  const lines = Object.entries(env).map(([key, value]) => {
    if (!ENV_NAME.test(key)) throw new Error(`"${key}" is not a valid variable name`);
    if (/[\r\n\0]/.test(value)) throw new Error(`The value of ${key} has to be on one line`);
    return `${key}=${value}\n`;
  });
  return `${lines.join("")}\n`;
}

/** The same basics as other programs the user installed; what the user set for this server wins. */
export async function mcpEnvironment(
  env: Record<string, string>,
  programEnv = userProgramEnv,
): Promise<Record<string, string>> {
  const basics = (await programEnv()).map((line) => {
    const at = line.indexOf("=");
    return [line.slice(0, at), line.slice(at + 1)];
  });
  return { ...Object.fromEntries(basics), ...env };
}

/** Starts an MCP server with the user's PATH and name, and its input open. */
export async function spawnMcpServer(
  command: string,
  args: string[],
  env: Record<string, string> = {},
): Promise<ChildProcess> {
  const platform = detectPlatform();
  if (platform === "windows" && Object.keys(env).length > 0) {
    throw new Error("Stoa cannot pass variables to a program on Windows yet. Set them in Windows instead.");
  }
  const input = mcpEnvironmentInput(await mcpEnvironment(env));
  const line = mcpServerCommand(command, args, platform);
  const child = spawn(line.cmd, line.args, { lines: true, stdin: "pipe" });
  if (platform !== "windows") child.write(input);
  return child;
}

async function resolveChromeMcpBinary(): Promise<string> {
  for (const dir of detectPlatform() === "windows" ? [] : await nvmBinDirs()) {
    const bin = `${dir}/chrome-devtools-mcp`;
    if (await fs.exists(bin).catch(() => false)) return bin;
  }
  return "chrome-devtools-mcp";
}

function isSafeWsPath(wsPath: string): boolean {
  if (!wsPath.startsWith("/") || wsPath.length < 2) return false;
  for (let i = 1; i < wsPath.length; i++) {
    const c = wsPath.charCodeAt(i);
    const ok =
      (c >= 48 && c <= 57) ||
      (c >= 65 && c <= 90) ||
      (c >= 97 && c <= 122) ||
      c === 47 ||
      c === 95 ||
      c === 45;
    if (!ok) return false;
  }
  return true;
}

export function isChromeMcpConnected(): boolean {
  return activeProc !== null && activeConn !== null;
}

let chromeConnectGen = 0;

export function disconnectChromeMcp(): void {
  chromeConnectGen++;
  for (const [, p] of pending) {
    p.settle();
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
  const gen = chromeConnectGen;

  // If Stoa itself can read Chrome's DevToolsActivePort, pass --wsEndpoint directly
  // so the spawned Node child process never hits macOS TCC EPERM reading Chrome's container.
  const connectArgs: string[] = ["--autoConnect"];
  try {
    const home = safeHomedir();
    if (home) {
      const activePortPath = `${home}/Library/Application Support/Google/Chrome/DevToolsActivePort`;
      const raw = (await fs.readFile(activePortPath, "utf8")).trim();
      const lines = raw.split("\n").map((l) => l.trim()).filter(Boolean);
      const port = Number(lines[0]);
      const wsPath = lines[1];
      if (
        Number.isInteger(port) &&
        port > 0 &&
        port <= 65535 &&
        wsPath &&
        isSafeWsPath(wsPath)
      ) {
        connectArgs.splice(0, connectArgs.length, "--wsEndpoint", `ws://127.0.0.1:${port}${wsPath}`);
      }
    }
  } catch {
    // Fall back to --autoConnect
  }

  const command = await resolveChromeMcpBinary();
  if (gen !== chromeConnectGen) {
    throw new Error("Chrome MCP connection cancelled");
  }
  const proc = await spawnMcpServer(command, [...connectArgs, "--no-usage-statistics"]);
  if (gen !== chromeConnectGen) {
    try {
      proc.kill();
    } catch {
      // ignore
    }
    throw new Error("Chrome MCP connection cancelled");
  }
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
          entry.settle();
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

  proc.on("stderr", () => {
    // Drain stderr so verbose MCP logs never block the child pipe buffer.
  });

  proc.on("exit", () => {
    if (activeProc === proc) {
      activeProc = null;
      activeConn = null;
      for (const [, p] of pending) {
        p.settle();
        p.reject(new Error(CHROME_ENDED));
      }
      pending.clear();
      onExit?.();
    }
  });

  try {
    await sendJsonRpc(
      "initialize",
      {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "Stoa", version: pkg.version },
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

    if (gen !== chromeConnectGen || activeProc !== proc) {
      try {
        proc.kill();
      } catch {
        // ignore
      }
      throw new Error("Chrome MCP connection cancelled");
    }
    activeConn = {
      name: "Local Chrome (CDP)",
      command,
      tools,
    };
    return activeConn;
  } catch (err) {
    if (activeProc === proc) {
      disconnectChromeMcp();
    }
    throw err;
  }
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

export async function callChromeMcpTool(
  prefixedName: string,
  rawArgs: string,
  limit: number | AbortSignal = 20_000,
): Promise<string> {
  const realName = prefixedName.startsWith("chrome__")
    ? prefixedName.slice("chrome__".length)
    : prefixedName;
  if (!CURATED_CHROME_TOOLS.has(realName)) {
    throw new Error(`Blocked uncurated Chrome MCP tool: ${realName}`);
  }
  let parsedArgs: Record<string, unknown> = {};
  if (rawArgs.trim()) {
    try {
      parsedArgs = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      return `Error: invalid JSON args for ${realName}`;
    }
  }
  const params = { name: realName, arguments: parsedArgs };
  const res = (await sendJsonRpc("tools/call", params, limit).catch((err: unknown) => {
    const isEnded = err instanceof Error && err.message === CHROME_ENDED;
    throw isEnded ? new Error(`${CHROME_ENDED}. ${MAY_HAVE_RUN}`) : err;
  })) as {
    isError?: boolean;
    content?: Array<{ type?: string; text?: string }>;
  };
  const texts = (res?.content ?? [])
    .filter((c) => typeof c.text === "string")
    .map((c) => c.text!);
  const joined = texts.join("\n") || JSON.stringify(res);
  if (res?.isError) {
    throw new Error(`Chrome MCP ${realName}: ${joined}`);
  }
  return joined;
}

let lastSearchDiagnostic = "";

export function getLastChromeSearchDiagnostic(): string {
  return lastSearchDiagnostic;
}

/**
 * Parses an array of `WebSearchResult` from `chrome-devtools-mcp`
 * `evaluate_script` text output using `ranlexer/stream`'s balanced JSON scanner
 * (zero greedy regex; handles brackets inside strings and double-encoded JSON).
 */
export function parseChromeSearchEvalOutput(evalOut: string): WebSearchResult[] {
  const arr = extractJsonArray<Partial<WebSearchResult>>(evalOut);
  if (!arr) return [];
  return arr.filter((r): r is WebSearchResult => Boolean(r?.title && r?.url));
}

/**
 * Executes a real search inside the user's open Chrome browser via
 * `chrome-devtools-mcp`, selecting the search tab explicitly so
 * `evaluate_script` always targets it, then closing the temporary tab cleanly.
 */
/** Serializes Chrome search tab creation/selection/close so concurrent `web_search` calls never collide. */
let chromeSearchQueue: Promise<void> = Promise.resolve();

export async function searchInConnectedChrome(query: string, limit = 5): Promise<WebSearchResult[]> {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const wait = chromeSearchQueue;
  chromeSearchQueue = wait.then(() => gate);
  await wait;
  try {
    return await searchInConnectedChromeExclusive(query, limit);
  } finally {
    release();
  }
}

async function searchInConnectedChromeExclusive(query: string, limit = 5): Promise<WebSearchResult[]> {
  if (!isChromeMcpConnected()) {
    lastSearchDiagnostic = "Chrome MCP not connected";
    return [];
  }
  const q = maskSecretsForCloud(query.trim()).text.trim();
  if (!q) return [];
  lastSearchDiagnostic = "";

  const extractScript = `() => {
    const items = [];
    const seen = new Set();
    const decodeBingUrl = (raw) => {
      try {
        const u = new URL(raw).searchParams.get('u');
        if (u && u.startsWith('a1')) {
          const b64 = u.slice(2).replace(/-/g, '+').replace(/_/g, '/');
          const decoded = atob(b64);
          if (decoded.startsWith('http')) return decoded;
        }
      } catch {}
      return raw;
    };
    const pushItem = (title, rawUrl, snippet) => {
      const url = rawUrl.includes('bing.com/ck/') ? decodeBingUrl(rawUrl) : rawUrl;
      if (!title || !url || !url.startsWith('http') || seen.has(url)) return;
      try {
        const parsed = new URL(url);
        if (parsed.hostname.endsWith('google.com') && (parsed.pathname.startsWith('/search') || parsed.pathname.startsWith('/preferences'))) return;
        if (parsed.hostname.endsWith('bing.com') && parsed.pathname.startsWith('/aclick')) return;
      } catch {
        return;
      }
      seen.add(url);
      items.push({
        title: title.trim(),
        url,
        snippet: (snippet || '').trim().slice(0, 260),
      });
    };

    for (const h3 of document.querySelectorAll('h3')) {
      const a = h3.closest('a') || h3.querySelector('a');
      if (!a || !a.href) continue;
      const box = h3.closest('div.g, div[data-hveid], div.MjjYud') || a.parentElement?.parentElement;
      const rawText = (box?.innerText || '').replace(h3.innerText, '');
      pushItem(h3.innerText, a.href, rawText);
      if (items.length >= ${limit}) break;
    }

    if (items.length === 0) {
      for (const li of document.querySelectorAll('li.b_algo')) {
        const a = li.querySelector('h2 a, a');
        if (!a || !a.href) continue;
        const p = li.querySelector('.b_caption p, .b_lineclamp2, .b_lineclamp3, p');
        pushItem(a.innerText, a.href, p?.innerText || li.innerText.replace(a.innerText, ''));
        if (items.length >= ${limit}) break;
      }
    }
    return items;
  }`;

  const extractPageId = (text: string, urlHint?: string): number | null => {
    const lines = text.split("\n").map((l) => l.trim());
    const parseLeadingId = (line: string): number | null => {
      const colon = line.indexOf(":");
      if (colon <= 0) return null;
      const num = Number(line.slice(0, colon).trim());
      return Number.isInteger(num) && num >= 0 ? num : null;
    };
    if (urlHint) {
      for (const line of lines) {
        if (line.includes(urlHint)) {
          const id = parseLeadingId(line);
          if (id !== null) return id;
        }
      }
    }
    for (const line of lines) {
      if (line.toLowerCase().includes("[selected]")) {
        const id = parseLeadingId(line);
        if (id !== null) return id;
      }
    }
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].includes("http://") || lines[i].includes("https://")) {
        const id = parseLeadingId(lines[i]);
        if (id !== null) return id;
      }
    }
    return null;
  };

  const errors: string[] = [];
  const tryEngine = async (
    label: string,
    searchUrl: string,
    hostHint: string,
  ): Promise<WebSearchResult[]> => {
    let openedPageId: number | null = null;
    try {
      const newPageOut = await callChromeMcpTool(
        "chrome__new_page",
        JSON.stringify({ url: searchUrl, timeout: 10000 }),
      );
      openedPageId = extractPageId(newPageOut, searchUrl) ?? extractPageId(newPageOut, hostHint);
      if (openedPageId === null) {
        const listOut = await callChromeMcpTool("chrome__list_pages", "{}");
        openedPageId = extractPageId(listOut, searchUrl) ?? extractPageId(listOut, hostHint);
      }
      if (openedPageId === null) {
        errors.push(`${label}: could not resolve pageId`);
        return [];
      }
      // Explicitly select the newly created tab so evaluate_script runs on it
      // regardless of whether chrome-devtools-mcp was started with --pageIdRouting.
      await callChromeMcpTool("chrome__select_page", JSON.stringify({ pageId: openedPageId })).catch(
        () => undefined,
      );

      const evalOut = await callChromeMcpTool(
        "chrome__evaluate_script",
        JSON.stringify({ pageId: openedPageId, function: extractScript }),
      );
      const hits = parseChromeSearchEvalOutput(evalOut);
      if (hits.length === 0) {
        errors.push(`${label}: 0 results extracted`);
      }
      return hits;
    } catch (err) {
      errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    } finally {
      if (openedPageId !== null) {
        await callChromeMcpTool("chrome__close_page", JSON.stringify({ pageId: openedPageId })).catch(
          () => undefined,
        );
      }
    }
  };

  const googleHits = await tryEngine(
    "Google",
    `https://www.google.com/search?q=${encodeURIComponent(q)}&hl=zh-CN`,
    "google.com/search",
  );
  if (googleHits.length > 0) return googleHits;

  const bingHits = await tryEngine(
    "Bing",
    `https://www.bing.com/search?q=${encodeURIComponent(q)}`,
    "bing.com/search",
  );
  if (bingHits.length > 0) return bingHits;

  lastSearchDiagnostic = errors.join(" | ");
  return [];
}
