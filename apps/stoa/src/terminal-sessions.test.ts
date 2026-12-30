import { expect, test } from "nsh/test";
import en from "../locales/en.json";
import { detectedCliAgents } from "./cli-backend";
import { createTerminalSessions, newerMessages } from "./controllers/terminal-sessions";
import { createAppStore, makeSession } from "./store/useAppStore";
import { createReplay, type TerminalSource } from "./terminal-sessions";
import type { ChatMessage } from "./types";

const user = (text: string, messageId?: string) => ({ sessionUpdate: "user_message_chunk", messageId, content: { type: "text", text } });
const said = (text: string) => ({ sessionUpdate: "agent_message_chunk", content: { type: "text", text } });

test("an old conversation is put together from the updates that repeat it", () => {
  const replay = createReplay("Claude Code");
  const updates = [
    user("first", "u1"),
    user("second line", "u1"),
    said("Let me "),
    said("look."),
    { sessionUpdate: "tool_call", toolCallId: "t1", title: "Read a.ts", kind: "read", status: "pending", rawInput: { file_path: "a.ts" } },
    { sessionUpdate: "tool_call_update", toolCallId: "t1", status: "completed", content: [{ type: "content", content: { type: "text", text: "text" } }] },
    said("Done."),
    user("next", "u2"),
    { sessionUpdate: "tool_call", toolCallId: "t2", title: "ls", kind: "execute", status: "in_progress" },
  ];
  for (const u of updates) replay.add(u);
  const messages = replay.messages();
  expect(messages.map((m) => [m.role, m.content])).toEqual([
    ["user", "first\nsecond line"],
    ["assistant", "Let me look.\n\nDone."],
    ["user", "next"],
    ["assistant", ""],
  ]);
  expect(messages.map((m) => m.toolCalls?.map((c) => c.status))).toEqual([undefined, ["done"], undefined, ["error"]]);
});

const asked = (id: string, content: string): ChatMessage => ({ id, role: "user", content });
const answered = (id: string, content: string): ChatMessage => ({ id, role: "assistant", content });

test("what was said since is what follows the last request both know", () => {
  const known = [asked("1", "a"), answered("2", "A")];
  const read = [asked("x", "a"), answered("y", "A"), asked("z", "b"), answered("w", "B")];
  expect(newerMessages(known, read)?.map((m) => m.id)).toEqual(["z", "w"]);
  expect(newerMessages(known, read.slice(0, 2))).toEqual([]);
  expect(newerMessages(known, [asked("q", "other")])).toBe(null);
});

/** A computer with one program that holds these conversations. */
function computer(sources: Array<Partial<TerminalSource>>, read: () => ChatMessage[] = () => [asked("m1", "hi"), answered("m2", "hello")]) {
  const store = createAppStore(false);
  store.locale.set("en");
  detectedCliAgents.set([
    {
      id: "claude",
      providerId: "claude-cli",
      baseUrl: "cli://claude",
      defaultModel: "m",
      label: "Claude Code CLI",
      labelZh: "Claude Code CLI",
      installed: true,
      authStatus: "ready",
      discoveredModels: ["m"],
      binaryPath: "/bin/claude",
      version: "1",
      installCmd: "",
      loginCmd: "",
    },
  ]);
  const notices: string[] = [];
  const used: string[] = [];
  let reads = 0;
  const terminal = createTerminalSessions({
    store,
    showNotice: (text) => void notices.push(text),
    ensureMessagesLoaded: async () => true,
    useProgram: (agent) => void used.push(agent),
    homeDir: "/home/me",
    programs: {
      list: async () =>
        sources.map((s, i) => ({
          id: `terminal-claude-${i}`,
          cliSessionId: String(i),
          agent: "claude",
          program: "Claude Code",
          title: `t${i}`,
          folder: "/home/me/app",
          updatedAt: 1000 + i,
          ...s,
        })),
      read: async () => {
        reads++;
        return read();
      },
      forget: () => undefined,
    },
  });
  return { store, terminal, notices, used, reads: () => reads };
}

test("the same words asked again are new, and when it cannot be told which ones are, nothing is guessed", () => {
  const go = (id: string) => asked(id, "continue");
  const known = [asked("1", "fix it"), go("2"), answered("3", "ok")];
  expect(newerMessages(known, [asked("a", "fix it"), go("b"), answered("c", "ok"), go("d"), answered("e", "more")])?.map((m) => m.id)).toEqual(["d", "e"]);
  expect(newerMessages([go("1")], [go("a"), go("b")])?.map((m) => m.id)).toEqual(["b"]);
  expect(newerMessages([go("1")], [asked("a", "x"), go("b"), go("c")])).toBe(null);
});

test("the list has what lies in the home folder, newest first, without what is here already", async () => {
  const { store, terminal } = computer([{}, { folder: "/tmp/x" }, { folder: "/home/me/.stoa/copy" }, {}, {}]);
  store.sessions.set([{ ...makeSession("here"), id: "mine", updatedAt: 5000, cliSessionIds: { claude: "4" } }]);
  await terminal.refresh();
  expect(store.terminalSessions().state).toBe("ready");
  expect(store.terminalSessions().list.map((s) => s.title)).toEqual(["t3", "t0"]);
});

test("one that was opened is a thread in its folder that its program goes on with", async () => {
  const { store, terminal, used, reads } = computer([{}]);
  await terminal.refresh();
  expect(await Promise.all([terminal.open("terminal-claude-0"), terminal.open("terminal-claude-0")])).toEqual([true, true]);
  expect(reads()).toBe(1);
  const threads = store.sessions().filter((s) => s.id === "terminal-claude-0");
  expect(threads.map((t) => [t.workspaceDir, t.cliSessionIds, t.cliSyncedIds])).toEqual([
    ["/home/me/app", { claude: "0" }, { claude: "m2" }],
  ]);
  expect(used).toEqual(["claude"]);
  expect(store.terminalSessions().list).toEqual([]);
});

test("a thread that went on in the terminal gets only what is new", async () => {
  const later = Date.now() + 3_600_000;
  const { store, terminal } = computer([{ updatedAt: later }], () => [
    asked("x", "hi"),
    answered("y", "hello"),
    asked("z", "more"),
    answered("w", "sure"),
  ]);
  store.sessions.set([
    { ...makeSession("t"), id: "mine", updatedAt: 1, cliSessionIds: { claude: "0" }, messages: [asked("1", "hi"), answered("2", "hello")] },
  ]);
  await terminal.refresh();
  expect(store.terminalSessions().list.map((s) => s.id)).toEqual(["mine"]);
  await terminal.open("mine");
  expect(store.sessions()[0].messages.map((m) => m.id)).toEqual(["1", "2", "z", "w"]);
  await terminal.refresh();
  expect(store.terminalSessions().list).toEqual([]);
});

test("one that cannot be read says why and adds nothing", async () => {
  const { store, terminal, notices } = computer([{}], () => []);
  await terminal.refresh();
  const before = store.sessions().length;
  expect(await terminal.open("terminal-claude-0")).toBe(false);
  expect(await terminal.open("terminal-claude-9")).toBe(false);
  expect(store.sessions().length).toBe(before);
  expect(notices).toEqual([en.terminal.failed.replace("{{error}}", en.terminal.empty), en.terminal.gone]);
});
