import { mount, signal, Text, View } from "nsh";
import { WorkSheet } from "./components/WorkSheet";
import { createWorkSheet } from "./controllers/work-sheet";
import { messageWork } from "./message-work";
import { createAppStore, makeSession } from "./store/useAppStore";
import type { ChatMessage } from "./types";

const PAGE = { id: "p", title: "Report", lang: "html", content: "<b>page source</b>" };
const NOTES = { title: "Notes", lang: "md", content: "plain notes" };
const reply: ChatMessage = {
  id: "a1",
  role: "assistant",
  content: "Done.",
  toolCalls: ["src/app.ts", "docs/guide.md"].map((path) => ({
    id: path,
    name: "edit_file",
    args: JSON.stringify({ path, old_str: "", new_str: `text of ${path}` }),
    result: "ok",
  })),
  deliverables: ["src/app.ts", "docs/guide.md"].map((path) => ({
    path,
    action: "created",
    toolCallId: path,
    timestamp: 1,
  })),
  artifacts: [PAGE, NOTES],
};
const { toolCalls: _, ...listed } = reply;
/** What a paired phone holds before it asks: names only. */
const summary: ChatMessage = { ...listed, artifacts: reply.artifacts?.map((a) => ({ ...a, content: "" })) };

function App() {
  const store = createAppStore(true);
  const log = signal<string[]>([]);
  const note = (entry: string) => log.update((list) => [...list, entry]);
  const isMirroring = signal(true);
  const isRefused = signal(false);
  const show = (m: ChatMessage) => store.sessions.set([{ ...makeSession("t"), id: "t", messages: [m] }]);
  show(summary);
  store.activeSessionId.set("t");
  store.remoteDevices.set([{ id: "d", name: "Mac", url: "http://192.168.1.10:11435", token: "t" }]);
  store.remoteConnected.set(true);
  const sheet = createWorkSheet({
    store,
    isMirroring,
    requestWork: async (_cfg, sessionId, messageId) => {
      note(`ask:${sessionId}:${messageId}`);
      if (isRefused()) throw new Error("refused");
    },
  });
  const button = (label: string, onPress: () => void) => (
    <View role="button" onPress={onPress}>
      <Text>{label}</Text>
    </View>
  );
  return (
    <View class="flex-1 bg-background">
      <View class="flex-row flex-wrap gap-2">
        {button("changes", () => sheet.openChanges("a1"))}
        {button("page", () => sheet.openArtifact({ ...PAGE, content: "" }, "a1"))}
        {button("notes", () => sheet.openArtifact({ ...NOTES, content: "" }, "a1"))}
        {button("snippet", () => sheet.openArtifact({ title: "x.md", lang: "md", content: "own content" }))}
        {button("link", () => note(`file:${sheet.openFile("docs/guide.md")}:${sheet.openFile("other.ts")}`))}
        {button("same end", () => note(`file:${sheet.openFile("src/docs/guide.md")}:${sheet.openFile("app.ts")}`))}
        {button("full path", () => note(`file:${sheet.openFile("/work/src/app.ts")}`))}
        {button("republish", () => {
          const again = { ...reply, artifacts: [{ ...PAGE, version: 2, content: "second version" }] };
          show({ ...again, work: messageWork(again) });
        })}
        {button("offline", () => store.remoteConnected.set(false))}
        {button("online", () => store.remoteConnected.set(true))}
        {button("refuse", () => isRefused.set(true))}
        {button("accept", () => isRefused.set(false))}
        {button("own", () => {
          isMirroring.set(false);
          show(reply);
        })}
        {button("answer", () => show({ ...summary, work: messageWork(reply) }))}
        {button("answer long", () => show({ ...summary, work: messageWork(reply, 0) }))}
        {button("reply not listed", () => store.sessions.update((list) => list.map((s) => ({ ...s, messages: [] }))))}
        {button("forget", () => show(summary))}
        {button("can act", () =>
          store.workActions.set({
            a1: {
              undoable: ["src/app.ts", "docs/guide.md"],
              offer: { files: ["src/app.ts"], branch: "main", isMain: true, canOpenPr: true },
              done: null,
            },
          }),
        )}
        {button("one undone", () =>
          store.workActions.set({
            a1: { undoable: ["docs/guide.md"], undone: ["src/app.ts"], offer: null, done: null },
          }),
        )}
        {button("told", () => store.awaitedReports.set([]))}
        {button("only look", () => store.remotePermissionLocked.set(true))}
        {button("back", () => note(`back:${sheet.close()}`))}
      </View>
      <Text>{`log ${log().join(",")}`}</Text>
      <View class="flex-1 relative">
        <WorkSheet
          locale={() => "en"}
          sheet={sheet}
          onNotice={note}
          suggested={() => "Fix it"}
          onUndo={(path) => {
            store.awaitedReports.set(["a1"]);
            note(`undo:${path ?? "all"}`);
          }}
          onCommit={(wanted) => note(`commit:${wanted.message}:${wanted.branch}:${wanted.opensPr}`)}
          onSendComments={(text) => note(`send:${text}`)}
        />
      </View>
    </View>
  );
}

mount(() => <App />);
