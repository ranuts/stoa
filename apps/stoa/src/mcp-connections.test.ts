import { expect, test } from "nsh/test";
import { connectorToolsText } from "./components/settings/ConnectorsTab";
import { CONNECTOR_CATALOG } from "./connectors";
import { createEngineActions } from "./controllers/engine-actions";
import { executeSingleToolCall } from "./harness/tool-loop";
import * as fs from "fs/promises";
import os from "os";
import process, { type ChildProcess } from "process";
import { callMcpHttpTool, createMcpHttpClient, MAX_MCP_TOOLS, type McpTokenSource, pickMcpTools } from "./mcp";
import {
  decodeMcpCredentials,
  encodeMcpCredentials,
  loadMcpCredentials,
  type McpCredentials,
  McpCredentialsUnreadableError,
  mcpTokenSource,
  saveMcpCredentials,
} from "./mcp-credentials";
import {
  callRegistryMcpTool,
  connectMcpRegistryEntry,
  describeMcpExit,
  disconnectAllRegistryStdio,
  disconnectRegistryServer,
  type McpRegistryConnection,
  mcpServerId,
  parseMcpRegistryJson,
  registryToolsToOpenAI,
  serializeMcpRegistryJson,
} from "./mcp-registry";
import { mcpEnvironmentInput, mcpServerCommand, parseEnvLines } from "./mcp-stdio";
import { createAppStore } from "./store/useAppStore";
import type { ToolCallRecord } from "./types";
import { removeTestDir, setDataDir } from "./test-fs";
import en from "../locales/en.json";
import nshConfig from "../nsh.json";

const URL_A = "https://a.test/mcp";
const TOKEN_URL = "https://auth.test/token";

interface Seen {
  url: string;
  method: string;
  token: string | null;
  session: string | null;
  headers: Headers;
  id?: number;
  params?: { requestId?: number };
}

/** An MCP server in memory. `refuse` may answer a request with an HTTP status instead. */
async function withServer<T>(
  opts: {
    tools?: number;
    refuse?: (seen: Seen) => number | undefined;
    onTokenRequest?: (form: URLSearchParams) => Response | Promise<Response>;
    /** The result of a tool, which may come late or never. */
    onCall?: () => unknown;
  },
  body: (seen: Seen[]) => Promise<T>,
): Promise<T> {
  const seen: Seen[] = [];
  let sessions = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    if (url === TOKEN_URL && opts.onTokenRequest) {
      return opts.onTokenRequest(new URLSearchParams(String(init?.body)));
    }
    const headers = new Headers(init?.headers);
    const { method, id, params } = JSON.parse(String(init?.body)) as Pick<Seen, "method" | "id" | "params">;
    const request = {
      url,
      method,
      token: headers.get("authorization"),
      session: headers.get("mcp-session-id"),
      headers,
      id,
      params,
    };
    seen.push(request);
    const status = opts.refuse?.(request);
    if (status) return new Response("", { status });
    const answer = (result: unknown, extra?: Record<string, string>) =>
      Response.json({ jsonrpc: "2.0", id: 1, result }, { headers: extra });
    if (method === "initialize") return answer({}, { "Mcp-Session-Id": `s${++sessions}` });
    if (method === "tools/list") {
      return answer({ tools: Array.from({ length: opts.tools ?? 1 }, (_, i) => ({ name: `t${i}` })) });
    }
    if (method === "tools/call" && opts.onCall) {
      const stopped = new Promise((_, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))));
      return answer(await Promise.race([opts.onCall(), stopped]));
    }
    return answer({ content: [{ type: "text", text: "done" }] });
  }) as typeof fetch;
  try {
    return await body(seen);
  } finally {
    globalThis.fetch = original;
  }
}

const service = (name: string, url = URL_A) => ({
  id: mcpServerId(name),
  name,
  transport: "http" as const,
  url,
  enabled: true,
});

/** Connects service "a", or throws why not. */
async function connectA(token?: McpTokenSource) {
  const conn = await connectMcpRegistryEntry(service("a"), token);
  if (conn.status === "error") throw new Error(conn.error);
  return conn;
}

test("every request after the first carries the server's session", async () => {
  await withServer({}, async (seen) => {
    const conn = await connectA();
    expect(await callRegistryMcpTool([conn], "mcp_a__t0", "{}")).toBe("done");
    expect(seen.map((s) => [s.method, s.session])).toEqual([
      ["initialize", null],
      ["notifications/initialized", "s1"],
      ["tools/list", "s1"],
      ["tools/call", "s1"],
    ]);
  });
});

test("a session the server forgot is started again, once", async () => {
  await withServer(
    { refuse: (s) => (s.method === "tools/call" && s.session === "s1" ? 404 : undefined) },
    async (seen) => {
      const conn = await connectA();
      expect(await callRegistryMcpTool([conn], "mcp_a__t0", "{}")).toBe("done");
      expect(seen.at(-1)?.session).toBe("s2");
    },
  );
  await withServer({ refuse: (s) => (s.method === "tools/call" ? 404 : undefined) }, async (seen) => {
    const conn = await connectA();
    expect(await callRegistryMcpTool([conn], "mcp_a__t0", "{}")).toContain("404");
    expect(seen.filter((s) => s.method === "tools/call").length).toBe(2);
  });
});

test("a server keeps a limited number of tools and says how many were left out", async () => {
  await withServer({ tools: MAX_MCP_TOOLS + 6 }, async () => {
    const conn = await connectA();
    expect([conn.tools.length, conn.leftOutTools]).toEqual([MAX_MCP_TOOLS, 6]);
    // Turning tools off makes room for others
    const entry = {
      id: "a",
      name: "a",
      transport: "http" as const,
      url: URL_A,
      enabled: true,
      disabledTools: ["t0", "t1"],
    };
    const own = await connectMcpRegistryEntry(entry);
    expect([own.tools.length, own.leftOutTools, own.tools[0].name]).toEqual([MAX_MCP_TOOLS, 4, "t2"]);
  });
  expect(pickMcpTools([{ name: "one" }]).leftOutTools).toBe(0);
});

test("a hand-written service keeps its variables and headers, and its headers are sent", async () => {
  const [stdio, http] = parseMcpRegistryJson(
    JSON.stringify({
      mcpServers: {
        search: { command: "npx", args: ["x"], env: { API_KEY: "k", PORT: 1 } },
        web: { url: URL_A, headers: { "X-Team": "blue" } },
      },
    }),
  );
  expect(stdio.env).toEqual({ API_KEY: "k", PORT: "1" });
  expect(parseMcpRegistryJson(serializeMcpRegistryJson([stdio, http]))).toEqual([stdio, http]);

  await withServer({}, async (seen) => {
    const conn = await connectMcpRegistryEntry(http);
    expect(await callRegistryMcpTool([conn], "mcp_web__t0", "{}")).toBe("done");
    expect(seen.every((s) => s.headers.get("x-team") === "blue")).toBe(true);
  });
});

test("a program is started by a name the app may use and its variables stay off the command line", () => {
  const granted = nshConfig.capabilities.process.execute;
  for (const platform of ["macos", "linux", "windows"] as const) {
    const line = mcpServerCommand("uvx", ["some-server", "--flag"], platform);
    expect(granted).toContain(line.cmd);
    expect(line.args.slice(-3)).toEqual(["uvx", "some-server", "--flag"]);
  }
  expect(mcpEnvironmentInput({ PATH: "/bin", API_KEY: "a=b c" })).toBe("PATH=/bin\nAPI_KEY=a=b c\n\n");
  expect(() => mcpEnvironmentInput({ "A;B": "x" })).toThrow("not a valid variable name");
  expect(() => mcpEnvironmentInput({ A: "x\nB=y" })).toThrow("one line");
  expect(describeMcpExit("uvx", 127, "")).toBe("uvx was not found on this computer");
});

test("typed variables are read line by line, and a bad line is named without showing it", () => {
  expect(parseEnvLines("API_KEY=a=b\n\n URL = https://x.test ")).toEqual({
    env: { API_KEY: "a=b", URL: "https://x.test" },
  });
  expect(parseEnvLines("  \n")).toEqual({});
  expect(parseEnvLines("A=1\nmy-secret")).toEqual({ badLine: "2" });
});

const owner = { name: "a", url: URL_A };
const signedIn = (expiresAt?: number): McpCredentials => ({
  accessToken: "old",
  refreshToken: "r1",
  clientId: "c1",
  tokenEndpoint: TOKEN_URL,
  expiresAt,
});

test("saved credentials only go to the server they were saved for", () => {
  const raw = encodeMcpCredentials(owner, { ...signedIn(5), env: { NOTE: "é" } });
  expect(raw).toMatch(/^[\x20-\x7e]+$/);
  expect(decodeMcpCredentials(owner, raw)).toEqual({ ...signedIn(5), env: { NOTE: "é" } });
  expect(decodeMcpCredentials({ ...owner, url: "https://evil.test/mcp" }, raw)).toEqual({});
  expect(decodeMcpCredentials(owner, "not json")).toEqual({});
});

for (const [when, expiresAt, refuse] of [
  ["before it ends", Date.now() + 5_000, () => undefined],
  ["when the server refuses it", undefined, (s: Seen) => (s.token === "Bearer old" ? 401 : undefined)],
] as const) {
  test(`an access token is renewed ${when}, and the new one is saved`, async () => {
    const forms: string[] = [];
    const saved: McpCredentials[] = [];
    await withServer(
      {
        refuse,
        onTokenRequest: (form) => {
          forms.push(`${form.get("grant_type")} ${form.get("refresh_token")} ${form.get("client_id")}`);
          return Response.json({ access_token: "new", refresh_token: "r2", expires_in: 3600 });
        },
      },
      async (seen) => {
        const source = mcpTokenSource(owner, signedIn(expiresAt), async (_owner, value) => {
          saved.push(value);
          return true;
        });
        await connectA(source);
        expect(seen.at(-1)?.token).toBe("Bearer new");
      },
    );
    expect(forms).toEqual(["refresh_token r1 c1"]);
    expect(saved.length).toBe(1);
    expect([saved[0].accessToken, saved[0].refreshToken]).toEqual(["new", "r2"]);
    expect(saved[0].expiresAt ?? 0).toBeGreaterThan(Date.now() + 3_000_000);
  });
}

test("a token that cannot be renewed ends in the server's refusal", async () => {
  await withServer(
    { refuse: () => 401, onTokenRequest: () => new Response("", { status: 400 }) },
    async (seen) => {
      const source = mcpTokenSource(owner, signedIn(), async () => true);
      await expect(connectA(source)).rejects.toThrow("401");
      expect(seen.length).toBe(1);
    },
  );
});

/** The app's actions on an empty store, with the notices they show. */
function actionsWith(loadCredentials?: typeof loadMcpCredentials) {
  const store = createAppStore(false);
  store.locale.set("en");
  const notices: string[] = [];
  const actions = createEngineActions(
    {
      desktop: true,
      store,
      showNotice: (msg) => notices.push(msg),
      onActivity: () => {},
      onSendPrompt: () => {},
    },
    loadCredentials,
  );
  return { store, notices, actions };
}

test("different names get different ids that fit into a tool name", () => {
  const long = "a-service-with-a-very-long-name";
  const names = ["搜索", "地图", "a b", "a_b", "a__b", "A_B", "_a_b", `${long}-1`, `${long}-2`, "", "server"];
  const ids = names.map(mcpServerId);
  expect(new Set(ids).size).toBe(names.length);
  for (const id of ids) {
    expect(id).toMatch(/^[a-z0-9-]+(_[a-z0-9-]+)*$/);
    expect(id.length).toBeLessThanOrEqual(24);
  }
  expect(mcpServerId("github")).toBe("github");
});

test("two services with Chinese names both stay and both answer", async () => {
  await withServer({}, async (seen) => {
    const { store, actions } = actionsWith();
    await actions.handleAddMcpRegistryEntry(service("搜索"));
    await actions.handleAddMcpRegistryEntry(service("地图", "https://b.test/mcp"));
    expect(store.mcpRegistryEntries().map((e) => e.name)).toEqual(["搜索", "地图"]);
    const conns = store.mcpRegistryConns();
    expect(conns.length).toBe(2);
    for (const tool of registryToolsToOpenAI(conns, store.mcpRegistryEntries())) {
      expect(await callRegistryMcpTool(conns, tool.function.name, "{}")).toBe("done");
    }
    expect(seen.filter((s) => s.method === "tools/call").length).toBe(2);

    // The same name replaces
    await actions.handleAddMcpRegistryEntry(service("搜索", "https://c.test/mcp"));
    expect(store.mcpRegistryEntries().map((e) => e.url)).toEqual([
      "https://b.test/mcp",
      "https://c.test/mcp",
    ]);
  });
  const written = parseMcpRegistryJson(
    JSON.stringify({ mcpServers: { 搜索: { url: URL_A }, 地图: { url: URL_A } } }),
  );
  expect(new Set(written.map((e) => e.id)).size).toBe(2);
});

/** Starts a renewal that waits, runs `close`, lets the renewal answer and returns what was saved. */
async function savedAfterClosing(
  open: (source: ReturnType<typeof mcpTokenSource>) => Promise<unknown>,
  close: () => void,
): Promise<McpCredentials[]> {
  const saved: McpCredentials[] = [];
  let answer = (_res: Response) => {};
  let asked = () => {};
  const isAsked = new Promise<void>((resolve) => (asked = resolve));
  await withServer(
    {
      onTokenRequest: () => {
        asked();
        return new Promise<Response>((resolve) => (answer = resolve));
      },
    },
    async () => {
      const source = mcpTokenSource(owner, signedIn(Date.now() + 5_000), async (_owner, value) => {
        saved.push(value);
        return true;
      });
      const opening = open(source).catch((err: Error) => err.message);
      await isAsked;
      close();
      answer(Response.json({ access_token: "new", expires_in: 3600 }));
      const result = await opening;
      expect(typeof result === "string" ? result : JSON.stringify(result)).toContain("Disconnected");
    },
  );
  return saved;
}

test("a token renewed while its service is disconnected is not saved", async () => {
  const own = await savedAfterClosing(
    (source) => connectMcpRegistryEntry(service("a"), source),
    () => disconnectRegistryServer(mcpServerId("a")),
  );
  expect(own).toEqual([]);
});

test("deleting credentials wins over a save that is still being written", async () => {
  let stored = "";
  const slowStore = async (value: string) => {
    if (value) await new Promise((resolve) => setTimeout(resolve, 20));
    stored = value;
    return true;
  };
  const saving = saveMcpCredentials(owner, signedIn(), slowStore);
  const deleting = saveMcpCredentials(owner, {}, slowStore);
  await Promise.all([saving, deleting]);
  expect(stored).toBe("");
});

test("a locked secret store is not taken for a service without credentials", async () => {
  await expect(loadMcpCredentials(owner, async () => ({ status: "failed", error: "locked" }))).rejects.toThrow(
    "could not be read",
  );
  expect(await loadMcpCredentials(owner, async () => ({ status: "missing" }))).toEqual({});

  await withServer({ refuse: () => 401 }, async (seen) => {
    const { store, notices, actions } = actionsWith(async () => {
      throw new McpCredentialsUnreadableError("locked");
    });
    store.mcpRegistryEntries.set([{ ...service("a"), enabled: false }]);
    await actions.handleToggleMcpRegistryEntry(mcpServerId("a"));
    await actions.handleConnectApp("context7");
    // Neither a connection without the token nor a sign-in that would replace it
    expect(seen).toEqual([]);
    expect(notices.length).toBe(2);
    for (const notice of notices) expect(notice).toContain(en.notices.mcpCredentialsUnreadable);
    expect(store.mcpRegistryConns()[0].error).toBe(en.notices.mcpCredentialsUnreadable);
  });
});

test("Windows refuses arguments that its command line would read as commands", () => {
  for (const bad of ["a&calc", "a|b", "a<b", "a>b", "a^b", "%PATH%", "a!b", 'a"b', "a\nb"]) {
    expect(() => mcpServerCommand("npx", ["ok", bad], "windows")).toThrow("cannot contain");
    expect(() => mcpServerCommand(bad, [], "windows")).toThrow("cannot contain");
    expect(mcpServerCommand("npx", [bad], "macos").args.at(-1)).toBe(bad);
  }
  expect(mcpServerCommand("npx", ["-y", "@scope/server", "C:\\My Files"], "windows").args.at(-1)).toBe(
    "C:\\My Files",
  );
});

test("a service with many tools says how many a local model gets", () => {
  const tools = (count: number) => ({ tools: Array.from({ length: count }, () => ({})) });
  expect(connectorToolsText("en", tools(8))).not.toContain("local models");
  expect(connectorToolsText("en", tools(9))).toContain("local models use at most 8");
  expect(connectorToolsText("en", { ...tools(24), leftOutTools: 6 })).toMatch(/6 more.*local models/);
});

/** Actions whose reads of saved credentials wait for `release`. */
function slowActions() {
  let release = (_saved: McpCredentials) => {};
  const saved = new Promise<McpCredentials>((resolve) => (release = resolve));
  let reads = 0;
  const load = () => {
    reads++;
    return saved;
  };
  const reading = async (count: number) => {
    for (let i = 0; i < 200 && reads < count; i++) await new Promise((r) => setTimeout(r, 5));
    expect(reads).toBe(count);
  };
  return { ...actionsWith(load), release, reading };
}

test("a service replaced while it reads its credentials does not take the new one's place", async () => {
  await withServer({}, async (seen) => {
    const { store, actions, release, reading } = slowActions();
    store.mcpRegistryEntries.set([{ ...service("svc", "https://old.test/mcp"), enabled: false }]);
    const turningOn = actions.handleToggleMcpRegistryEntry(mcpServerId("svc"));
    await reading(1);
    await actions.handleAddMcpRegistryEntry({ ...service("svc", "https://new.test/mcp"), authToken: "t" });
    release({});
    await turningOn;
    const conns = store.mcpRegistryConns();
    expect(conns.map((c) => c.url)).toEqual(["https://new.test/mcp"]);
    const [tool] = registryToolsToOpenAI(conns, store.mcpRegistryEntries());
    await callRegistryMcpTool(conns, tool.function.name, "{}");
    expect(seen.at(-1)).toMatchObject({ method: "tools/call", url: "https://new.test/mcp" });
  });
});

test("clearing all sign-ins also applies to one that was just being read", async () => {
  await withServer({}, async (seen) => {
    const { store, actions, release, reading } = slowActions();
    store.mcpRegistryEntries.set([{ ...service("svc"), enabled: false }]);
    const turningOn = actions.handleToggleMcpRegistryEntry(mcpServerId("svc"));
    const connecting = actions.handleConnectApp("context7");
    await reading(2);
    await actions.clearMcpTokens();
    release({ accessToken: "secret" });
    await Promise.all([turningOn, connecting]);
    expect(seen.filter((s) => s.token !== null)).toEqual([]);
  });
});

/** Runs `body` with a data folder of its own. */
async function withDataDir(body: () => Promise<void>) {
  const dir = `${os.homedir()}/.stoa-mcp-test-${Date.now().toString(36)}`;
  await fs.mkdir(dir, { recursive: true });
  setDataDir(dir);
  try {
    await body();
  } finally {
    setDataDir(null);
    await removeTestDir(dir);
  }
}

const connectedNames = (store: ReturnType<typeof createAppStore>) =>
  store
    .mcpRegistryConns()
    .filter((c) => c.status === "connected")
    .map((c) => c.name)
    .sort();

test("listed apps are connected side by side, again after a restart, and until they are disconnected", async () => {
  await withDataDir(() =>
    withServer({}, async () => {
      const { store, actions } = actionsWith();
      await actions.handleConnectApp("github");
      await actions.handleConnectApp("context7");
      expect(connectedNames(store)).toEqual(["Context7 Docs", "GitHub"]);

      const next = actionsWith();
      await next.actions.handleLoadMcpRegistry();
      expect(connectedNames(next.store)).toEqual(["Context7 Docs", "GitHub"]);
      const github = next.store.mcpRegistryEntries().find((e) => e.name === "GitHub");
      await next.actions.handleRemoveMcpRegistryEntry(github?.id ?? "");
      expect(connectedNames(next.store)).toEqual(["Context7 Docs"]);

      const last = actionsWith();
      await last.actions.handleLoadMcpRegistry();
      expect(connectedNames(last.store)).toEqual(["Context7 Docs"]);
    }),
  );
});

test("an app that cannot be connected says why and is not kept", async () => {
  await withServer({ refuse: () => 500 }, async () => {
    const { store, notices, actions } = actionsWith();
    await actions.handleConnectApp("context7");
    expect(notices.at(-1)).toContain("500");
    expect([store.mcpRegistryEntries(), store.mcpRegistryConns()]).toEqual([[], []]);
  });
});

test("an app takes over the sign-in of earlier versions, and leaves the user's service of its name alone", async () => {
  const url = CONNECTOR_CATALOG.find((c) => c.id === "github")?.defaultMcpUrl ?? "";
  await withServer({}, async (seen) => {
    const { store, actions } = actionsWith(async (o) => (o.name === url ? { accessToken: "earlier" } : {}));
    store.mcpRegistryEntries.set([service("GitHub", "https://own.test/mcp")]);
    await actions.handleConnectApp("github");
    expect(store.mcpRegistryEntries().map((e) => e.url)).toEqual(["https://own.test/mcp", url]);
    expect(new Set(store.mcpRegistryEntries().map((e) => e.id)).size).toBe(2);
    expect([seen.at(-1)?.url, seen.at(-1)?.token]).toEqual([url, "Bearer earlier"]);
  });
});

test("an account that the user wrote into the service is not replaced by another", async () => {
  const github = CONNECTOR_CATALOG.find((c) => c.id === "github")!;
  await withServer({}, async (seen) => {
    const { store, actions } = actionsWith(async (o) => (o.name === github.defaultMcpUrl ? { accessToken: "other" } : {}));
    const own = { ...service("gh", github.defaultMcpUrl), headers: { authorization: "Bearer mine" }, enabled: false };
    store.mcpRegistryEntries.set([own]);
    await actions.handleToggleMcpRegistryEntry(own.id);
    expect(new Set(seen.map((s) => s.token))).toEqual(new Set(["Bearer mine"]));
  });
});

test("clicking twice connects an app once", async () => {
  await withServer({}, async (seen) => {
    const { actions } = actionsWith();
    await Promise.all([actions.handleConnectApp("context7"), actions.handleConnectApp("context7")]);
    expect(seen.filter((s) => s.method === "initialize").length).toBe(1);
  });
});

test("after all sign-ins were cleared, an app stays off until it is connected again", async () => {
  await withDataDir(() =>
    withServer({}, async () => {
      const { store, actions } = actionsWith();
      await actions.handleConnectApp("github");
      await actions.clearMcpTokens();
      const next = actionsWith();
      await next.actions.handleLoadMcpRegistry();
      expect([connectedNames(store), connectedNames(next.store)]).toEqual([[], []]);
      await next.actions.handleConnectApp("github");
      expect(connectedNames(next.store)).toEqual(["GitHub"]);
    }),
  );
});

test("a service with an account in mcp.json goes on after all sign-ins were cleared", async () => {
  const github = CONNECTOR_CATALOG.find((c) => c.id === "github")!;
  await withServer({}, async () => {
    const { store, actions } = actionsWith();
    const own = { ...service("gh", github.defaultMcpUrl), headers: { Authorization: "Bearer mine" }, enabled: false };
    store.mcpRegistryEntries.set([own]);
    await actions.handleToggleMcpRegistryEntry(own.id);
    await actions.clearMcpTokens();
    for (let i = 0; i < 100 && connectedNames(store).length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    expect([connectedNames(store), store.mcpRegistryEntries()[0].enabled]).toEqual([["gh"], true]);
  });
});

/** What the model reads of a call, and the state of its step. */
async function runStep(conns: () => McpRegistryConnection[], tool: string, stop = new AbortController()) {
  const steps: ToolCallRecord[] = [];
  let changes = 0;
  const ctx = {
    sessionId: "s", assistantMsgId: "m", permissionMode: "auto", workspaceDir: "/w", contextTokens: 8000,
    executedTools: steps, publishedArtifacts: [], nextId: (p: string) => p, updateSession: () => undefined,
    requestToolApproval: async () => ({ decision: "allow-once" }), onRecordDeliverable: () => undefined,
    onChanged: () => changes++, chromeMcpConn: null, abortSignal: stop.signal,
    callExtraMcpTool: (name: string, args: string, signal?: AbortSignal) => callRegistryMcpTool(conns(), name, args, signal),
  } as unknown as Parameters<typeof executeSingleToolCall>[0];
  await executeSingleToolCall(ctx, { id: "c", name: tool, args: "{}" }, { repeated: false });
  return { status: steps[0].status, result: steps[0].result ?? "", changes };
}

/** Lets a second pass in ten milliseconds. */
async function atSpeed<T>(body: () => Promise<T>): Promise<T> {
  const real = globalThis.setTimeout;
  globalThis.setTimeout = ((work: () => void, ms = 0) => real(work, ms / 100)) as typeof setTimeout;
  try {
    return await body();
  } finally {
    globalThis.setTimeout = real;
  }
}

const UNCLEAR = "may still have been carried out";

test("a slow tool has a minute, and after that the model reads that it may have been carried out", async () => {
  const later = (ms: number) => () => new Promise((r) => setTimeout(() => r({ content: [{ text: "done" }] }), ms));
  await withServer({ onCall: later(40_000) }, async () => {
    const conn = await connectA();
    expect(await atSpeed(() => runStep(() => [conn], "mcp_a__t0"))).toMatchObject({ status: "done", result: "done" });
  });
  await withServer({ onCall: () => new Promise(() => undefined) }, async (seen) => {
    const conn = await connectA();
    const step = await atSpeed(() => runStep(() => [conn], "mcp_a__t0"));
    expect([step.status, step.changes]).toEqual(["error", 1]);
    expect(step.result).toContain("timed out after 60s");
    expect(step.result).toContain(UNCLEAR);
    const calls = seen.filter((s) => s.method === "tools/call");
    expect(calls.length).toBe(1);
    expect(seen.at(-1)).toMatchObject({ method: "notifications/cancelled", session: "s1", params: { requestId: calls[0].id } });
  });
});

test("a tool that the user stops is cancelled at the service", async () => {
  await withServer({ onCall: () => new Promise(() => undefined) }, async (seen) => {
    const conn = await connectA();
    const stop = new AbortController();
    setTimeout(() => stop.abort(), 20);
    const step = await runStep(() => [conn], "mcp_a__t0", stop);
    expect(step.result).toContain("stopped by the user");
    expect(step.result).toContain(UNCLEAR);
    expect(seen.at(-1)?.method).toBe("notifications/cancelled");
  });
});

test("a call that never went out is not said to have run perhaps", async () => {
  const client = createMcpHttpClient("https://a.example/mcp", async () => {
    throw new Error("sign-in expired");
  });
  const answer = await callMcpHttpTool(client, "send", "{}", AbortSignal.timeout(1_000));
  expect(answer).toBe("Error: MCP tool send failed: sign-in expired");
});

test("a tool that reports an error, or is refused, is a failed step", async () => {
  await withServer({ onCall: () => ({ isError: true, content: [{ type: "text", text: "no such issue" }] }) }, async () => {
    const conn = await connectA();
    const step = await runStep(() => [conn], "mcp_a__t0");
    expect([step.status, step.changes]).toEqual(["error", 0]);
    expect(step.result).toContain("no such issue");
    expect(step.result).not.toContain(UNCLEAR);
  });
  await withServer({ refuse: (s) => (s.method === "tools/call" ? 403 : undefined) }, async () => {
    const conn = await connectA();
    const step = await runStep(() => [conn], "mcp_a__t0");
    expect(step.status).toBe("error");
    expect(step.result).not.toContain(UNCLEAR);
  });
});

type Request = Pick<Seen, "id" | "method"> & { params?: { name?: string; requestId?: number } };

/** A program that is an MCP service. Its tool `die` ends it, `slow` never answers. */
async function withLocalService(
  body: (s: {
    conns: () => McpRegistryConnection[];
    call: (tool: string) => Promise<string | null>;
    log: Request[];
    state: { isBroken: boolean };
  }) => Promise<void>,
) {
  const log: Request[] = [];
  const state = { isBroken: false };
  const start = async () => {
    const on: { stdout?: (line: string) => void; stderr?: (line: string) => void; exit?: (res: { code: number }) => void } = {};
    const end = (reason: string) => {
      on.stderr?.(reason);
      on.exit?.({ code: 1 });
    };
    const answers: Record<string, unknown> = {
      initialize: {},
      "tools/list": { tools: ["ok", "bad", "slow", "die"].map((name) => ({ name })) },
      ok: { content: [{ text: "fine" }] },
      bad: { isError: true, content: [{ text: "no such file" }] },
    };
    if (state.isBroken) setTimeout(() => end("no config"), 5);
    return {
      on: (event: "stdout" | "stderr" | "exit", fn: () => void) => void (on[event] = fn),
      kill: () => undefined,
      write: (text: string) => {
        const request = JSON.parse(text) as Request;
        log.push(request);
        const result = answers[request.params?.name ?? request.method];
        if (state.isBroken || request.id === undefined) return;
        if (request.params?.name === "die") setTimeout(() => end("out of memory"), 5);
        else if (result) setTimeout(() => on.stdout?.(JSON.stringify({ jsonrpc: "2.0", id: request.id, result })), 1);
      },
    } as unknown as ChildProcess;
  };
  const entry = { id: "sh", name: "Shell", transport: "stdio" as const, enabled: true, command: "tool" };
  let conns = [await connectMcpRegistryEntry(entry, undefined, start)];
  try {
    await body({
      conns: () => conns,
      call: (tool) =>
        callRegistryMcpTool(conns, `mcp_sh__${tool}`, "{}", undefined, (before, now) => {
          conns = conns.map((c) => (c === before ? now : c));
        }),
      log,
      state,
    });
  } finally {
    disconnectAllRegistryStdio();
  }
}

const starts = (log: Request[]) => log.filter((r) => r.method === "initialize").length;

test("a local service says that a tool failed, and hears when nobody waits any more", async () => {
  await withLocalService(async ({ conns, log }) => {
    expect((await runStep(conns, "mcp_sh__ok")).status).toBe("done");
    const bad = await runStep(conns, "mcp_sh__bad");
    expect([bad.status, bad.result.includes("no such file")]).toEqual(["error", true]);
    const slow = await atSpeed(() => runStep(conns, "mcp_sh__slow"));
    expect([slow.status, slow.result.includes(UNCLEAR)]).toEqual(["error", true]);
    expect((await runStep(conns, "mcp_sh__ok")).status).toBe("done");
    const cancelled = log.find((r) => r.method === "notifications/cancelled");
    expect(cancelled?.params?.requestId).toBe(log.find((r) => r.params?.name === "slow")?.id);
  });
});

test("a local service that ended is started again by the next call, and no call is repeated", async () => {
  await withLocalService(async ({ conns, call, log }) => {
    const died = await call("die");
    expect(died).toContain("out of memory");
    expect(died).toContain(UNCLEAR);
    expect(await Promise.all([call("ok"), call("ok")])).toEqual(["fine", "fine"]);
    expect(conns().map((c) => c.status)).toEqual(["connected"]);
    expect([log.filter((r) => r.params?.name === "die").length, starts(log)]).toEqual([1, 2]);
  });
});

test("a local service that does not start again is shown as failed, with the reason", async () => {
  await withLocalService(async ({ conns, call, state }) => {
    await call("die");
    state.isBroken = true;
    expect(await call("ok")).toContain("no config");
    expect(conns()[0]).toMatchObject({ status: "error", error: "tool stopped (no config)" });
    expect(registryToolsToOpenAI(conns(), [])).toEqual([]);
    expect((await call("ok"))?.startsWith("Error")).toBe(true);
  });
});

test("a service that was disconnected is not started again by a call", async () => {
  await withLocalService(async ({ call, log }) => {
    await call("die");
    disconnectRegistryServer("sh");
    expect(await call("ok")).toContain("disconnected");
    expect(starts(log)).toBe(1);
  });
});

/** Services kept in mcp.json, with the notices shown about them. */
function listActions() {
  const store = createAppStore(false);
  const notices: string[] = [];
  const actions = createEngineActions({
    desktop: true, store, showNotice: (msg: string) => void notices.push(msg), onActivity: () => undefined, onSendPrompt: () => undefined,
  });
  const add = (name: string) => actions.handleAddMcpRegistryEntry({ ...service(name), enabled: false });
  return { store, notices, actions, add };
}

test("a list of services that cannot be read is kept, and the user hears where", async () => {
  await withDataDir(async () => {
    const path = `${process.dataDir}/mcp.json`;
    const kept = (name: string) => fs.readFile(`${process.dataDir}/${name}`, "utf8");
    const broken = '{"mcpServers": {"mine": {"command": "npx"},}}';
    await fs.writeFile(path, broken);
    const a = listActions();
    await a.actions.handleLoadMcpRegistry();
    expect(a.notices).toEqual([en.notices.mcpListUnreadable.replace("{{path}}", `${path}.bak`)]);
    await a.add("new");
    expect(await kept("mcp.json.bak")).toBe(broken);
    expect(parseMcpRegistryJson(await kept("mcp.json")).map((e) => e.name)).toEqual(["new"]);

    // Another mistake later does not take the first copy's place, nor does the same one make more copies
    for (const text of ['{"mcpServers": []}', '{"mcpServers": []}', broken]) {
      await fs.writeFile(path, text);
      await listActions().actions.handleLoadMcpRegistry();
    }
    expect([await kept("mcp.json.bak"), await kept("mcp.json.bak2")]).toEqual([broken, '{"mcpServers": []}']);
    expect((await fs.readdir(process.dataDir!)).filter((f) => f.startsWith("mcp.json")).sort()).toEqual(["mcp.json", "mcp.json.bak", "mcp.json.bak2"]);
  });
});

test("a list that could not be read at the start is kept before it is replaced, also once it can be read", async () => {
  await withDataDir(async () => {
    const path = `${process.dataDir}/mcp.json`;
    await fs.mkdir(path);
    const a = listActions();
    await a.actions.handleLoadMcpRegistry();
    await fs.rename(path, `${process.dataDir}/away`);
    const mine = '{"mcpServers": {"mine": {"command": "npx"}}}';
    await fs.writeFile(path, mine);
    await a.add("new");
    await a.add("newer");
    expect(await fs.readFile(`${path}.bak`, "utf8")).toBe(mine);
    expect((await fs.readdir(process.dataDir!)).filter((f) => f.startsWith("mcp.json")).length).toBe(2);
  });
});

test("an empty list of services is no mistake", async () => {
  await withDataDir(async () => {
    for (const text of ["", "{}", '{"mcpServers": {}}']) {
      await fs.writeFile(`${process.dataDir}/mcp.json`, text);
      const a = listActions();
      await a.actions.handleLoadMcpRegistry();
      expect(a.notices).toEqual([]);
    }
  });
});

test("a list of services that cannot be saved is told to the user", async () => {
  await withDataDir(async () => {
    await fs.mkdir(`${process.dataDir}/mcp.json`);
    const a = listActions();
    await a.add("new");
    expect(a.notices.some((n) => n.startsWith(en.notices.mcpListNotSaved.split("{{")[0]))).toBe(true);
  });
});
