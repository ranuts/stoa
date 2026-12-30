import { mount, signal, Text, View } from "nsh";
import { ResultCard } from "./components/task/ResultCard";
import { WorkSheet } from "./components/WorkSheet";
import { createNewestResult } from "./controllers/newest-result";
import { createWorkSheet } from "./controllers/work-sheet";
import { messageWork } from "./message-work";
import { createAppStore, makeSession } from "./store/useAppStore";
import type { ChatMessage } from "./types";

const PATHS = ["src/login.ts", "src/session.ts", "docs/sign-in.md", "docs/more.md"];
const full: ChatMessage = {
  id: "a1",
  role: "assistant",
  content: "Done.",
  toolCalls: PATHS.map((path) => ({
    id: path,
    name: "edit_file",
    args: JSON.stringify({ path, old_str: "", new_str: "one\ntwo" }),
    result: "ok",
  })),
  deliverables: PATHS.map((path) => ({ path, action: "edited", toolCallId: path, timestamp: 1 })),
};
const { toolCalls: _, ...listed } = full;
const offer = { files: PATHS, branch: "main", isMain: true, canOpenPr: true };

/** An open page covers the buttons here. */
const soon = (run: () => void) => void setTimeout(run, 1500);

function App() {
  const store = createAppStore(true);
  const log = signal<string[]>([]);
  const note = (entry: string) => log.update((list) => [...list, entry]);
  const show = (over: Partial<ChatMessage>) =>
    store.sessions.set([{ ...makeSession("t"), id: "t", messages: [{ ...listed, ...over }] }]);
  show({});
  store.activeSessionId.set("t");
  store.remoteDevices.set([{ id: "d", name: "Mac", url: "http://192.168.1.10:11435", token: "t" }]);
  store.remoteConnected.set(true);
  const requestWork = async (_cfg: unknown, sessionId: string, messageId: string) => note(`ask:${sessionId}:${messageId}`);
  const result = createNewestResult({ store, isMirroring: () => true, requestWork });
  const sheet = createWorkSheet({ store, isMirroring: () => true, requestWork });
  const reply = () => store.activeSession().messages[0];
  const setActions = (over: object) =>
    store.workActions.set({ a1: { undoable: PATHS, undone: [], offer, done: null, ...over } });
  const steps: Array<[label: string, run: () => void]> = [
    ["answer", () => show({ work: messageWork(full) })],
    ["can commit", () => setActions({})],
    ["committed", () => {
      setActions({ offer: null, done: { hash: "abc", branch: "main" } });
      store.awaitedReports.set([]);
    }],
    ["committed before", () => setActions({ done: { hash: "old", branch: "main" } })],
    ["same state soon", () => soon(() => store.workActions.update((all) => ({ ...all, a1: JSON.parse(JSON.stringify(all.a1)) })))],
    ["only look soon", () => soon(() => store.remotePermissionLocked.set(true))],
    ["without diffs", () => show({})],
    ["discarded", () => show({ work: messageWork(full), filesElsewhere: "discarded" })],
    ["refused", () => store.awaitedReports.set([])],
    ["one undone", () => setActions({ undone: [PATHS[0]] })],
    ["only look", () => store.remotePermissionLocked.set(true)],
    ["offline", () => store.remoteConnected.set(false)],
    ["online", () => store.remoteConnected.set(true)],
    ["stopped", () => show({ interrupted: true })],
  ];
  return (
    <View class="flex-1 bg-background">
      <View class="flex-row flex-wrap gap-2">
        {steps.map(([label, run]) => (
          <View role="button" onPress={run}>
            <Text class="text-xs">{label}</Text>
          </View>
        ))}
      </View>
      <Text class="text-xs">{`log ${log().join(",")}`}</Text>
      <ResultCard
        locale={() => "en"}
        reply={reply}
        result={result}
        wasRunning
        onOpen={(path) => note(`open:${path ?? "all"}`)}
        onCommit={() => sheet.openCommit("a1")}
      />
      <WorkSheet
        locale={() => "en"}
        sheet={sheet}
        onNotice={note}
        suggested={() => "Keep people signed in"}
        onCommit={(wanted) => {
          store.awaitedReports.set(["a1"]);
          note(`commit:${wanted.message}:${wanted.branch}:${wanted.opensPr}`);
        }}
      />
    </View>
  );
}

mount(() => <App />);
