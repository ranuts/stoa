import { recordProviderFailure, recordProviderSuccess } from "../inference/provider-pool";
import * as fs from "fs/promises";
import en from "../../locales/en.json";
import { afterEach, beforeEach, expect, test } from "nsh/test";
import os from "os";
import process from "process";
import { executeAssistantTurn, type AgentTurnContext } from "./agent-runner";
import type { ApprovalRequest } from "./";
import { hasUndoableBackup, undoFileWrite } from "./hitl";
import { isProviderCoolingDown, resetProviderPoolForTests } from "../inference/provider-pool";
import { makeSession, nextId } from "../store/useAppStore";
import { removeTestDir, setDataDir } from "../test-fs";
import { changedFiles } from "../task-state";
import type { ChatMessage, Session } from "../types";

type Call = { id?: string; name: string; args: Record<string, unknown> };
type Reply = { text?: string; calls?: Call[]; end?: "both" | "done" | "finish" | "none"; finish?: string; status?: number; stalls?: boolean };

const sse = ({ text, calls, end = "both", finish = calls ? "tool_calls" : "stop", status, stalls }: Reply) => {
  if (status) return new Response(text, { status });
  const chunk = (delta: object, reason?: string) =>
    `data: ${JSON.stringify({ choices: [{ delta, finish_reason: reason ?? null }] })}\n\n`;
  const tool_calls = calls?.map((c, index) => ({
    index,
    id: c.id ?? `call_${index}`,
    function: { name: c.name, arguments: JSON.stringify(c.args) },
  }));
  if (stalls) {
    const start = (c: ReadableStreamDefaultController<Uint8Array>) => text && c.enqueue(new TextEncoder().encode(chunk({ content: text })));
    return new Response(new ReadableStream<Uint8Array>({ start: (c) => void start(c) }));
  }
  return new Response(
    (text ? chunk({ content: text }) : "") +
      (tool_calls ? chunk({ tool_calls }) : "") +
      (end === "both" || end === "finish" ? chunk({}, finish) : "") +
      (end === "both" || end === "done" ? "data: [DONE]\n\n" : ""),
  );
};

type Sent = { messages: Array<{ role: string; content: string; tool_call_id?: string }> };

/** Runs one turn against a model that gives the replies in order, and records everything around it. */
async function runTurn(
  replies: Reply[],
  over: Partial<AgentTurnContext> = {},
  past: ChatMessage[] = [],
) {
  const userText = over.userText ?? "go";
  let session: Session = over.session ?? {
    ...makeSession("T"),
    messages: [...past, { id: nextId("msg"), role: "user", content: userText }],
  };
  const sent: Sent[] = [];
  const notices: string[] = [];
  const approvals: ApprovalRequest[] = [];
  const original = globalThis.fetch;
  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    sent.push(JSON.parse(String(init?.body)) as Sent);
    return sse(replies[Math.min(sent.length, replies.length) - 1]);
  }) as typeof fetch;
  try {
    await executeAssistantTurn({
      sessionId: session.id,
      session,
      userText,
      images: [],
      abortSignal: new AbortController().signal,
      nextId,
      locale: "en",
      routeTarget: "local",
      baseUrl: "http://127.0.0.1:9",
      cloudConfig: { baseUrl: "", model: "", apiKey: "" },
      localContextTokens: 32_768,
      localRag: false,
      attachedDocs: [],
      webSearchEnabled: false,
      autoRoute: false,
      enableThinking: false,
      maxTokens: 1024,
      temperature: 0,
      cachePrompt: false,
      strictJson: false,
      toolsEnabled: true,
      permissionMode: () => "auto",
      cliMode: () => undefined,
      workspaceDir: "",
      workspaceFiles: [],
      memories: [],
      systemPrompt: "sys",
      customSystemPrompt: "",
      chromeMcpConn: null,
      setStreamingOverlay: () => undefined,
      updateSession: (_id, fn) => {
        session = fn(session);
      },
      requestToolApproval: async (req) => {
        approvals.push(req);
        return { decision: "allow-once" };
      },
      requestAskUser: async () => "",
      requestWebSetup: async () => "local-only",
      connectChromeMcp: async () => false,
      openIntegrationsSettings: () => undefined,
      disableWebSearch: () => undefined,
      showNotice: (msg) => void notices.push(msg),
      // Written after the turn ends, it would bring a removed test folder back
      disableTrace: true,
      ...over,
    });
  } finally {
    globalThis.fetch = original;
  }
  const toolResults = sent.at(-1)?.messages.filter((m) => m.role === "tool").map((m) => m.content) ?? [];
  return { session, reply: session.messages.at(-1), sent, notices, approvals, toolResults };
}

const message = (role: "user" | "assistant", content: string): ChatMessage => ({
  id: nextId("msg"),
  role,
  content,
});
const textOf = (sent: Sent[]) => sent[0].messages.map((m) => m.content).join("\n");
const promptOf = (sent: Sent[]) => sent[0].messages.at(-1)?.content ?? "";

const previousDataDir = process.dataDir;
let root = "";
let dir = "";
beforeEach(async () => {
  root = `${previousDataDir || os.homedir()}/stoa-turn-test-${Math.random().toString(36).slice(2)}`;
  dir = `${root}/ws`;
  await fs.mkdir(dir, { recursive: true });
  setDataDir(`${root}/data`);
});
afterEach(async () => {
  setDataDir(previousDataDir);
  await removeTestDir(root);
});

test("a file changed by a tool can be read again with the same call", async () => {
  await fs.writeFile(`${dir}/a.txt`, "old");
  const read = { name: "read_text_file", args: { path: "a.txt" } };
  const edit = { name: "edit_file", args: { path: "a.txt", old_str: "old", new_str: "new" } };
  const { toolResults } = await runTurn(
    [{ calls: [read] }, { calls: [edit] }, { calls: [read] }, { text: "done" }],
    { workspaceDir: dir },
  );
  expect(toolResults[0]).toBe("old");
  expect(toolResults[2]).toBe("new");
});

test("the order inside one batch counts too", async () => {
  await fs.writeFile(`${dir}/a.txt`, "old");
  const read = { name: "read_text_file", args: { path: "a.txt" } };
  const write = { name: "write_text_file", args: { path: "a.txt", content: "new" } };
  const { toolResults } = await runTurn([{ calls: [read, write, read] }, { text: "done" }], {
    workspaceDir: dir,
  });
  expect([toolResults[0], toolResults[2]]).toEqual(["old", "new"]);
});

test("the same call with nothing in between is still stopped, a write included", async () => {
  const write = { name: "write_text_file", args: { path: "a.txt", content: "x" } };
  const { sent, toolResults } = await runTurn([{ calls: [write] }], { workspaceDir: dir });
  expect(toolResults[1]).toContain("already called");
  expect(sent.length).toBe(3);
});

test("a change that failed does not let the same calls run again", async () => {
  const read = { name: "calculate", args: { expression: "1+1" } };
  const edit = { name: "edit_file", args: { path: "missing.txt", old_str: "a", new_str: "b" } };
  const { toolResults } = await runTurn(
    [{ calls: [read] }, { calls: [edit] }, { calls: [read] }, { text: "done" }],
    { workspaceDir: dir },
  );
  expect(toolResults[2]).toContain("already called");
});

test("two writes with the same provider id are undone separately", async () => {
  const write = (path: string) => ({ id: "call_0", name: "write_text_file", args: { path, content: path } });
  const first = await runTurn([{ calls: [write("a.txt")] }, { text: "ok" }], { workspaceDir: dir });
  const second = await runTurn([{ calls: [write("b.txt")] }, { text: "ok" }], { workspaceDir: dir });
  const [a, b] = [first, second].map((r) => r.reply?.deliverables?.[0].toolCallId ?? "");
  expect(a).not.toBe(b);
  expect(first.reply?.toolCalls?.[0].id).toBe(a);
  expect(hasUndoableBackup(a)).toBe(true);
  expect((await undoFileWrite(a)).ok).toBe(true);
  expect(await fs.readdir(dir)).toEqual(["b.txt"]);
  expect(first.sent[1].messages.find((m) => m.role === "tool")?.tool_call_id).toBe("call_0");
});

test("a reply that is stopped or fails still lists the files it changed", async () => {
  const write = { calls: [{ name: "write_text_file", args: { path: "a.txt", content: "x" } }] };
  const failed = await runTurn([write, { status: 400, text: "refused" }], { workspaceDir: dir });
  expect(failed.reply?.error).toContain("refused");
  const stop = new AbortController();
  const stopped = await runTurn([write, { calls: [{ name: "mcp_srv__wait", args: {} }] }], {
    workspaceDir: dir,
    abortSignal: stop.signal,
    callExtraMcpTool: async (name) => {
      if (name !== "mcp_srv__wait") return null;
      stop.abort();
      return new Promise(() => undefined);
    },
  });
  expect(stopped.reply?.interrupted).toBe(true);
  for (const { reply } of [failed, stopped]) {
    expect(reply?.deliverables?.map((d) => d.path)).toEqual(["a.txt"]);
  }
});

test("a CLI is not started when the project is outside the home folder", async () => {
  const { reply } = await runTurn([{ text: "never asked" }], {
    workspaceDir: "/Volumes/work/app",
    routeTarget: "cloud",
    cloudConfig: { baseUrl: "cli://claude", model: "opus", apiKey: "" },
  });
  expect(reply?.error).toContain("only work inside your home folder. Move /Volumes/work/app there");
});

test("choosing the model automatically leaves the chosen thinking alone", async () => {
  for (const enableThinking of [true, false]) {
    for (const userText of ["fix async race condition bug", "hello"]) {
      const { sent } = await runTurn([{ text: "ok" }], { autoRoute: true, enableThinking, userText });
      const body = sent[0] as unknown as { chat_template_kwargs?: { enable_thinking: boolean } };
      expect(body.chat_template_kwargs?.enable_thinking).toBe(enableThinking);
    }
  }
});

test("a long output is saved whole and the model can read the rest of it", async () => {
  const lines = Array.from({ length: 3000 }, (_, i) => `row number ${i} of the long report`);
  const report = { name: "mcp_srv__get_report", args: {} };
  const { toolResults } = await runTurn([{ calls: [report] }, { text: "ok" }], {
    workspaceDir: dir,
    callExtraMcpTool: async (name) => (name === report.name ? lines.join("\n") : null),
  });
  const path = toolResults[0].match(/spilled to: ([^\]]+)\]/)?.[1] ?? "";
  expect(path).toContain("/spills/");
  const again = await runTurn(
    [
      { calls: [{ name: "read_text_file", args: { path, startLine: 1501, endLine: 1502 } }] },
      { text: "ok" },
    ],
    { workspaceDir: dir },
  );
  expect(again.approvals).toEqual([]);
  expect(again.toolResults[0]).toContain("1501: row number 1500 of the long report");
});

test("lines asked for by number arrive in full when they fit", async () => {
  const lines = Array.from({ length: 400 }, (_, i) => `const value${i} = compute(${i});`);
  await fs.writeFile(`${dir}/a.ts`, lines.join("\n"));
  const { toolResults } = await runTurn(
    [
      { calls: [{ name: "read_text_file", args: { path: "a.ts", startLine: 1, endLine: 200 } }] },
      { text: "ok" },
    ],
    { workspaceDir: dir },
  );
  expect(toolResults[0]).toContain("100: const value99 = ");
  expect(toolResults[0]).toContain("200: const value199 = ");
});

test("an answer whose connection just ends is kept as interrupted; either end marker completes it", async () => {
  const broken = await runTurn([{ text: "Half an ans", end: "none" }]);
  expect(broken.reply?.content).toBe("Half an ans");
  expect(broken.reply?.interrupted).toBe(true);
  expect(broken.reply?.error).toBe(undefined);
  for (const end of ["done", "finish"] as const) {
    expect((await runTurn([{ text: "All of it", end }])).reply?.interrupted).toBe(undefined);
  }
});

test("a tool call whose stream was cut is not run", async () => {
  const write = { name: "write_text_file", args: { path: "a.txt", content: "x" } };
  const { reply } = await runTurn([{ text: "Writing", calls: [write], end: "none" }], {
    workspaceDir: dir,
  });
  expect(reply?.interrupted).toBe(true);
  expect(await fs.readdir(dir)).toEqual([]);
});

const doc = (name: string, text: string) => ({ id: name, name, text, chars: text.length });

test("an attached document that fits is sent whole, with or without lookup", async () => {
  const text = Array.from({ length: 300 }, (_, i) => `Clause ${i} covers topic ${i}.`).join("\n");
  for (const localRag of [true, false]) {
    const { sent, notices } = await runTurn([{ text: "ok" }], {
      localRag,
      attachedDocs: [doc("contract.md", text)],
      userText: "Summarize the contract",
    });
    expect(textOf(sent)).toContain(text);
    expect(notices).toEqual([]);
  }
});

test("a document that does not fit is cut openly", async () => {
  const long = "All work and no play makes a dull report. ".repeat(6000);
  const attachedDocs = [doc("long.txt", long), doc("short.txt", "the short one")];
  const cut = await runTurn([{ text: "ok" }], { attachedDocs });
  expect(textOf(cut.sent)).toContain("the short one");
  expect(textOf(cut.sent)).toContain("characters of this file are not included");
  expect(textOf(cut.sent).length).toBeLessThan(32_768 * 3.2);
  expect(cut.notices.length).toBe(1);

  const found = await runTurn([{ text: "ok" }], {
    localRag: true,
    userText: "Where is the zebra crossing?",
    attachedDocs: [doc("long.txt", `${long}\n\nThe zebra crossing is on Elm Street.\n\n${long}`)],
  });
  expect(promptOf(found.sent)).toContain("The zebra crossing is on Elm Street.");
  expect(found.notices.length).toBe(1);
});

test("past messages are kept while the context has room, whatever their tools returned", async () => {
  const past = Array.from({ length: 10 }, (_, i) => ({
    ...message(i % 2 ? "assistant" : "user", `Message ${i}: ${"plain words here ".repeat(100)}`),
    ...(i % 2 ? { toolCalls: [{ id: `t${i}`, name: "run_shell", args: "{}", result: "z".repeat(9000) }] } : {}),
  }));
  const roomy = await runTurn([{ text: "ok" }], {}, past);
  expect(roomy.sent[0].messages.map((m) => m.content).slice(1, -1)).toEqual(past.map((m) => m.content));
  const tight = await runTurn([{ text: "ok" }], { localContextTokens: 8192 }, past);
  expect(tight.sent[0].messages[1].content).toContain("Earlier conversation summary");
  expect(tight.sent[0].messages.map((m) => m.content)).toContain(past[9].content);
});

test("in auto mode a destructive connected tool asks, by its real name, with all its arguments", async () => {
  const args = { repo: "me/app", note: "n".repeat(1500), last: "the end" };
  const run = (name: string) =>
    runTurn([{ calls: [{ name, args }] }, { text: "ok" }], { callExtraMcpTool: async () => "done" });
  const { approvals } = await run("mcp_github__delete_repo");
  expect(approvals.length).toBe(1);
  expect(approvals[0].riskLevel).toBe("high");
  expect(approvals[0].summary).toContain("delete_repo");
  expect(approvals[0].detail).toContain("the end");
  expect((await run("mcp_github__create_label")).approvals).toEqual([]);
  expect((await run("mcp_github__list_deleted")).approvals).toEqual([]);
});

test("what the user adds is read after the running step and stays in the history", async () => {
  await fs.writeFile(`${dir}/a.txt`, "alpha");
  const read = { name: "read_text_file", args: { path: "a.txt" } };
  const waiting = [{ id: "s1", text: "Answer in French" }];
  const { sent, reply, session, toolResults } = await runTurn(
    [{ calls: [read, { ...read, id: "second" }] }, { calls: [read] }, { text: "Voila" }],
    { workspaceDir: dir, takeSupplements: () => waiting.splice(0) },
  );
  expect(sent[1].messages.slice(-4).map((m) => m.role)).toEqual(["assistant", "tool", "tool", "user"]);
  expect(sent[1].messages.at(-1)?.content).toBe("Answer in French");
  // The step before it may be asked for again
  expect(toolResults.at(-1)).toBe("alpha");
  expect(reply?.content).toBe("Voila");
  expect(reply?.supplements).toEqual([{ id: "s1", text: "Answer in French" }]);

  const next = await runTurn([{ text: "ok" }], {}, session.messages);
  expect(next.sent[0].messages.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
  expect(next.sent[0].messages[1].content).toBe("go\n\nAnswer in French");
});

test("an answer without steps, and the last one a request may have, leave what was added waiting", async () => {
  let asked = 0;
  const takeSupplements = () => {
    asked++;
    return [];
  };
  await runTurn([{ text: "plain" }], { takeSupplements });
  expect(asked).toBe(0);

  const same = { name: "read_text_file", args: { path: "missing.txt" } };
  const { sent } = await runTurn([{ calls: [same] }, { calls: [same] }, { text: "end" }], {
    workspaceDir: dir,
    takeSupplements,
  });
  expect(sent.length).toBe(3);
  // Once after the first step, not again before the closing answer
  expect(asked).toBe(1);
});

const calc = (n: number) => ({ name: "calculate", args: { expression: `${n}+1` } });
const cloud = {
  routeTarget: "cloud" as const,
  cloudConfig: { baseUrl: "https://api.deepseek.com", model: "m", apiKey: "test-key" },
};

test("a long task goes on for many steps on a cloud model, and says so when it reaches the limit", async () => {
  const work = Array.from({ length: 60 }, (_, i) => ({ calls: [calc(i)] }));
  const finishes = await runTurn([...work.slice(0, 20), { text: "done" }], cloud);
  expect([finishes.sent.length, finishes.reply?.truncated]).toEqual([21, undefined]);

  const stopped = await runTurn(work, cloud);
  const local = await runTurn(work);
  expect(stopped.reply?.truncated).toBe(true);
  expect(local.reply?.truncated).toBe(true);
  expect(local.sent.length).toBeLessThan(10);
  expect(stopped.sent.length).toBeGreaterThan(35);
  expect(stopped.sent.length).toBeLessThan(45);
});

test("going on after a reply that ended early starts from the steps it had taken", async () => {
  const steps = Array.from({ length: 80 }, (_, i) => ({
    id: `t${i}`,
    name: "run_shell",
    args: JSON.stringify({ command: `step-${i}` }),
    result: `${"x".repeat(400)} result-${i}`,
  }));
  const past = (over: Partial<ChatMessage>) => [
    message("user", "Do it"),
    { ...message("assistant", "Working on it"), toolCalls: steps, ...over },
  ];
  const promptAfter = async (over: Partial<ChatMessage>) =>
    promptOf((await runTurn([{ text: "ok" }], { ...cloud, userText: "Continue" }, past(over))).sent);
  for (const ended of [{ truncated: true }, { interrupted: true }, { error: "HTTP 500" }]) {
    const prompt = await promptAfter(ended);
    expect(prompt).toContain("step-79");
    expect(prompt).toContain("result-79");
    expect(prompt).not.toContain("step-1\"");
    expect(prompt.length).toBeLessThan(9000);
    expect(prompt).toContain("\n\nContinue");
  }
  expect(await promptAfter({})).not.toContain("step-");
});

test("a Continue that failed too does not lose the steps taken before it", async () => {
  const step = (n: number) => ({ id: `t${n}`, name: "run_shell", args: `{"command":"step-${n}"}`, result: "ok" });
  const past = [
    message("user", "Older"),
    { ...message("assistant", "Finished"), toolCalls: [step(0)] },
    message("user", "Do it"),
    { ...message("assistant", "Half"), truncated: true, toolCalls: [step(1)] },
    message("user", "Continue"),
    { ...message("assistant", "Error"), error: "offline" },
  ];
  const prompt = promptOf((await runTurn([{ text: "ok" }], { ...cloud, userText: "Continue" }, past)).sent);
  expect(prompt).toContain("step-1");
  expect(prompt).not.toContain("step-0");
});

test("attached documents stand before the conversation, the same for every question", async () => {
  const past = [message("user", "Hi"), message("assistant", "Hello")];
  const docs = [doc("a.md", "The fee is 5 euros. ".repeat(100))];
  const [first, second] = ["What is the fee?", "And who pays it, in which month, and how?"];
  const sentFor = async (userText: string) =>
    (await runTurn([{ text: "ok" }], { ...cloud, attachedDocs: docs, userText }, past)).sent[0].messages;
  const [a, b] = [await sentFor(first), await sentFor(second)];
  expect(a.at(-1)?.content.startsWith(first)).toBe(true);
  expect(a[1].content).toContain("The fee is 5 euros.");
  expect(a.slice(0, -1)).toEqual(b.slice(0, -1));
});

test("a wrong key or a bad request does not send the next message to another company", async () => {
  resetProviderPoolForTests();
  const failWith = (status: number, text: string) =>
    runTurn([{ status, text }], { ...cloud, cloudProviderKeys: { deepseek: "a" } });
  await failWith(401, "invalid api key");
  await failWith(400, "maximum is 500 network tokens");
  expect(isProviderCoolingDown("deepseek")).toBe(false);
  await failWith(402, "pay first");
  expect(isProviderCoolingDown("deepseek")).toBe(true);
  resetProviderPoolForTests();
});

test("a reply stopped while a tool runs is marked as stopped, its text kept", async () => {
  const stop = new AbortController();
  const { reply } = await runTurn(
    [{ text: "First I look it up.", calls: [{ name: "mcp_srv__get_report", args: {} }] }, { text: "no" }],
    {
      abortSignal: stop.signal,
      callExtraMcpTool: async () => {
        stop.abort();
        return "late";
      },
    },
  );
  expect(reply?.interrupted).toBe(true);
  expect(reply?.content).toContain("First I look it up.");
});

test("stopping while the reply is being prepared leaves a stopped reply and no error", async () => {
  const stop = new AbortController();
  stop.abort();
  const { reply, notices } = await runTurn([{ text: "late" }], { abortSignal: stop.signal });
  expect(reply?.role).toBe("assistant");
  expect(reply?.interrupted).toBe(true);
  expect(reply?.error).toBe(undefined);
  expect(notices).toEqual([]);
});

test("leaving a subscription for a service that bills per use asks first", async () => {
  const asked: string[] = [];
  const run = async (pick: number) => {
    recordProviderFailure("claude-cli", "429 rate limit");
    return runTurn([{ text: "from the paid one" }], {
      routeTarget: "cloud",
      cloudConfig: { baseUrl: "cli://claude", model: "opus", apiKey: "cli-session" },
      cloudProviderKeys: { deepseek: "k" },
      requestAskUser: async (question, options) => {
        asked.push(question);
        return options[pick];
      },
    });
  };
  const refused = await run(1);
  expect(asked.length).toBe(1);
  expect(refused.sent.length).toBe(0);
  const accepted = await run(0);
  expect(asked.length).toBe(2);
  expect(accepted.reply?.content).toContain("from the paid one");
  recordProviderSuccess("claude-cli");
});

test("read-only does not hand the work to a CLI, which goes by its own permissions", async () => {
  resetProviderPoolForTests();
  const askedModes: string[] = [];
  const run = (mode: "ask" | "readonly") =>
    runTurn([{ status: 402, text: "pay first" }], {
      ...cloud,
      cloudProviderKeys: { deepseek: "a", "claude-cli": "cli-session" },
      cloudProviderUrls: { "claude-cli": "cli://no-such-program" },
      permissionMode: () => mode,
      cliMode: () => undefined,
      showNotice: (text) => void (text.includes("Claude") && askedModes.push(mode)),
    });
  await run("readonly");
  resetProviderPoolForTests();
  await run("ask");
  expect(askedModes).toEqual(["ask"]);
  resetProviderPoolForTests();
});

test("in read-only a long text for a local model is not offered to a CLI", async () => {
  const run = async (mode: "ask" | "readonly") => {
    let asked = 0;
    await runTurn([{ text: "ok" }], {
      autoRoute: true,
      userText: "word ".repeat(20_000),
      cloudConfig: { baseUrl: "cli://claude", model: "opus", apiKey: "cli-session" },
      permissionMode: () => mode,
      requestAskUser: async (_question, options) => {
        asked++;
        return options[1];
      },
    });
    return asked;
  };
  expect([await run("readonly"), await run("ask")]).toEqual([0, 1]);
});

test("switching to read-only counts for the next tool of a running reply", async () => {
  let mode: "auto" | "readonly" = "auto";
  const write = (path: string) => ({ name: "write_text_file", args: { path, content: "x" } });
  const switchMode = { name: "mcp_srv__get_report", args: {} };
  await runTurn([{ calls: [write("a.txt")] }, { calls: [switchMode, write("b.txt")] }, { text: "ok" }], {
    workspaceDir: dir,
    permissionMode: () => mode,
    callExtraMcpTool: async (name) => {
      if (name !== switchMode.name) return null;
      mode = "readonly";
      return "done";
    },
  });
  expect(await fs.readdir(dir)).toEqual(["a.txt"]);
});

test("a model that declines gives a plain reason", async () => {
  const { reply } = await runTurn([{ text: "", finish: "content_filter" }], cloud);
  expect(reply?.error).toContain("declined");
});

test("a CLI that may only look does not hand the work to a model that may act", async () => {
  const run = async (mode: string | undefined, isCoolingDown: boolean) => {
    resetProviderPoolForTests();
    if (isCoolingDown) recordProviderFailure("claude-cli", "429 rate limit");
    let asked = 0;
    const { sent } = await runTurn([{ text: "done elsewhere" }], {
      routeTarget: "cloud",
      cloudConfig: { baseUrl: "cli://claude", model: "opus", apiKey: "cli-session" },
      cloudProviderKeys: { deepseek: "k" },
      cliMode: () => mode,
      requestAskUser: async (_question, options) => {
        asked++;
        return options[0];
      },
    });
    return [asked, sent.length];
  };
  expect([await run("plan", true), await run("plan", false)]).toEqual([[0, 0], [0, 0]]);
  expect(await run(undefined, true)).toEqual([1, 1]);
  resetProviderPoolForTests();
});

/** As OpenAI says it now: what it means stands at the end. */
const TOO_LONG: Reply = {
  status: 400,
  text: JSON.stringify({
    error: { message: "The request could not be served as it was sent. ".repeat(5), type: "invalid_request_error", param: "input", code: "context_length_exceeded" },
  }),
};
const longTalk = () => Array.from({ length: 10 }, (_, i) => message(i % 2 ? "assistant" : "user", `${i} ${"word ".repeat(1000)}`));
const sizeOf = (s: Sent) => JSON.stringify(s.messages).length;

test("a conversation the model cannot take is shortened and sent again, once", async () => {
  const { sent, reply, notices } = await runTurn([TOO_LONG, { text: "Here you are." }], {}, longTalk());
  expect(sent.length).toBe(2);
  expect(sizeOf(sent[1]) < sizeOf(sent[0]) / 2).toBe(true);
  expect(sent[1].messages.at(-1)?.content).toContain("go");
  expect([reply?.content, reply?.error]).toEqual(["Here you are.", undefined]);
  expect(notices).toEqual([en.notices.contextOverflowRetry]);

  const still = await runTurn([TOO_LONG], {}, longTalk());
  expect(still.sent.length).toBe(2);
  expect(still.reply?.error).toContain(en.errors.tooLong);
});

test("too long after a step, the request is sent again without running the step again", async () => {
  let runs = 0;
  const step = { calls: [{ name: "mcp_srv__get_report", args: {} }] };
  const over: Partial<AgentTurnContext> = {
    callExtraMcpTool: async (name) => (name === "mcp_srv__get_report" ? `report ${++runs} ${"x".repeat(5000)}` : null),
  };
  const { sent, reply, toolResults } = await runTurn([step, TOO_LONG, { text: "Done." }], over, longTalk());
  expect([sent.length, runs, reply?.content, reply?.error]).toEqual([3, 1, "Done.", undefined]);
  expect(sizeOf(sent[2]) < sizeOf(sent[1])).toBe(true);
  expect(toolResults.length).toBe(1);
  expect(toolResults[0]).toContain("report 1");

  runs = 0;
  const still = await runTurn([step, TOO_LONG], over, longTalk());
  expect([still.sent.length, runs]).toEqual([3, 1]);
  expect(still.reply?.error).toContain(en.errors.tooLong);
});

test("a limit of the answer or per minute does not shorten the conversation", async () => {
  for (const [status, said] of [
    [400, "max_tokens is too large: 100000. This model supports at most 16384 completion tokens"],
    [413, "Request too large on tokens per minute (TPM): Limit 6000, Requested 7000"],
  ] as const) {
    const { sent, reply } = await runTurn([{ status, text: JSON.stringify({ error: { message: said } }) }], {}, longTalk());
    expect(sent.length).toBe(1);
    expect(reply?.error).toContain(said);
  }
});

test("a write counts as a changed file once it is done, and never when it was refused", async () => {
  const write = { calls: [{ name: "write_text_file", args: { path: "a.txt", content: "x" } }] };
  const done = await runTurn([write, { text: "ok" }], {
    workspaceDir: dir,
    permissionMode: () => "ask",
  });
  expect(changedFiles(done.reply!).map((f) => f.path)).toEqual(["a.txt"]);
  const refused = await runTurn([write, { text: "ok" }], {
    workspaceDir: dir,
    permissionMode: () => "ask",
    requestToolApproval: async () => ({ decision: "deny" }),
  });
  expect(refused.reply?.toolCalls?.[0]?.status).toBe("error");
  expect(changedFiles(refused.reply!)).toEqual([]);
});

test("a step is shown while it still runs", async () => {
  let shown: string | undefined;
  let session = { ...makeSession("T"), messages: [message("user", "go")] };
  await runTurn([{ calls: [{ name: "mcp_srv__look", args: {} }] }, { text: "ok" }], {
    session,
    updateSession: (_id, fn) => {
      session = fn(session);
    },
    callExtraMcpTool: async () => {
      shown = session.messages.at(-1)?.toolCalls?.[0]?.status;
      return "seen";
    },
  });
  expect(shown).toBe("running");
  expect(session.messages.at(-1)?.toolCalls?.[0]?.status).toBe("done");
});

test("a plan that was accepted is a done step", async () => {
  const plan = { calls: [{ name: "update_plan", args: { steps: [{ title: "Look", status: "done" }] } }] };
  const { reply } = await runTurn([plan, { text: "ok" }]);
  expect(reply?.toolCalls?.map((c) => [c.name, c.status])).toEqual([["update_plan", "done"]]);
});

test("going on after a stop tells which step did not finish", async () => {
  const past: ChatMessage[] = [
    message("user", "write it"),
    { ...message("assistant", "Half"), interrupted: true, toolCalls: [{ id: "w", name: "write_text_file", args: "{}", status: "running" }] },
  ];
  const { sent } = await runTurn([{ text: "ok" }], {}, past);
  expect(textOf(sent)).toContain("write_text_file {} (it did not finish)");
});

test("a service that stops sending is replaced by another, unless its text was already shown", async () => {
  const real = globalThis.setTimeout;
  const run = async (first: Reply) => {
    resetProviderPoolForTests();
    globalThis.setTimeout = ((work: () => void, ms = 0) => real(work, ms / 1000)) as typeof setTimeout;
    try {
      return await runTurn([first, { text: "from the other" }], {
        routeTarget: "cloud",
        cloudConfig: { baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKey: "a" },
        cloudProviderKeys: { deepseek: "a", openrouter: "b" },
      });
    } finally {
      globalThis.setTimeout = real;
      resetProviderPoolForTests();
    }
  };
  const silent = await run({ stalls: true });
  expect([silent.sent.length, silent.reply?.content, silent.reply?.error]).toEqual([2, "from the other", undefined]);
  const begun = await run({ stalls: true, text: "It is" });
  expect(begun.sent.length).toBe(1);
  expect(begun.reply?.content).toContain("It is");
  expect(begun.reply?.error).toContain("took too long");
});

const picture = { id: "i1", name: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" };
const blind: Reply = { status: 500, text: "image input is not supported - hint: you may need to provide the mmproj" };

test("a picture the model cannot look at is not silently left out of the question", async () => {
  const { reply, sent } = await runTurn([blind, { text: "A cat." }], { images: [picture], modelName: "M" });
  expect(sent.length).toBe(1);
  expect(reply?.error?.split("\n")[0]).toBe(en.errors.cannotSee.replace("{{model}}", "M"));
});

test("a service that takes one picture gets the one that was asked about", async () => {
  const past = [{ ...message("user", "look"), images: [picture] }, message("assistant", "ok")];
  const tooMany: Reply = { status: 400, text: "At most 1 image(s) may be provided in one prompt." };
  const { reply, sent } = await runTurn([tooMany, { text: "A dog." }], { images: [{ ...picture, id: "i2", name: "b.png" }] }, past);
  expect(sent.length).toBe(2);
  expect(textOf(sent.slice(1))).toContain("[Image omitted: a.png]");
  expect(textOf(sent.slice(1))).not.toContain("[Image omitted: b.png]");
  expect(reply?.content).toBe("A dog.");
});

test("an earlier picture does not keep a model that cannot see from answering", async () => {
  const past = [{ ...message("user", "look"), images: [picture] }, message("assistant", "ok")];
  const { reply, sent } = await runTurn([blind, { text: "Fine." }], {}, past);
  expect(sent.length).toBe(2);
  expect(reply?.content).toBe("Fine.");
});
