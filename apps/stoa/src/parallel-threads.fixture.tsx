import { mount, signal, Text, View } from "nsh";
import { TaskWorkbench } from "./components/task/TaskWorkbench";
import { createAppStore, makeSession } from "./store/useAppStore";
import { applyThemePreference } from "./theme";
import type { Session, WorkCopy } from "./types";

const copy: WorkCopy = {
  root: "/copies/b",
  project: "/git/app",
  repo: "/git/app",
  prefix: "",
  base: "0",
  changed: 3,
};
const thread = (title: string, extra: Partial<Session> = {}): Session => ({
  ...makeSession(title),
  updatedAt: 1,
  workspaceDir: "/git/app",
  messages: [
    { id: `${title}-u`, role: "user", content: title },
    { id: `${title}-a`, role: "assistant", content: `The answer to: ${title}` },
  ],
  ...extra,
});

/** Several conversations at once, one of them open with changes in its own copy of the folder. */
function App() {
  const store = createAppStore(false);
  store.locale.set("en");
  store.workspacePanelOpen.set(false);
  store.sidebarOpen.set(true);
  const [open, running, asking, waiting] = [
    thread("Rename the settings page", { workCopy: copy }),
    thread("Fix the failing test"),
    thread("Clean the build folder"),
    thread("Write the release notes", { workCopy: { ...copy, root: "/copies/w" } }),
  ];
  store.sessions.set([open, running, asking, waiting]);
  store.activeSessionId.set(open.id);
  store.runningIds.set([running.id, asking.id]);
  store.queued.set([{ id: "q", sessionId: waiting.id, text: "Write the release notes", supplement: false }]);
  const did = signal("");
  store.approvals.set([
    {
      id: "a",
      sessionId: asking.id,
      req: { toolName: "run_shell", summary: "Run command", detail: "$ rm -rf build", riskLevel: "normal" },
      resolve: ({ decision }) => {
        did.set(decision);
        store.approvals.set([]);
      },
    },
  ]);
  const nothing = () => undefined;
  const setCopy = (change: Partial<WorkCopy>) =>
    store.sessions.update((list) =>
      list.map((s) => (s.id === open.id ? { ...s, workCopy: { ...copy, ...change } } : s)),
    );
  return (
    <View class="flex-1 bg-background">
      <TaskWorkbench
        store={store}
        turnActions={{
          onRegenerate: nothing,
          onEditAndBranch: nothing,
          onFork: nothing,
          onQuote: nothing,
          onSwitchVersion: nothing,
          onToggleSpeak: nothing,
          onContinue: nothing,
          onEnableWebAndRetry: nothing,
          onOpenModels: nothing,
          onOpenArtifact: nothing,
          onOpenFile: nothing,
          onToggleSources: nothing,
          onNotice: nothing,
        }}
        speakingMsgId={() => null}
        notificationsOpen={() => false}
        unreadNotifications={() => 0}
        onToggleNotifications={nothing}
        renderComposer={() => <View class="w-full max-w-2xl mx-auto h-20 rounded-xl border border-border bg-card" />}
        scheduledPage={() => <View />}
        onNew={nothing}
        onSelect={(id) => store.activeSessionId.set(id)}
        onSend={nothing}
        onDelete={nothing}
        onExport={nothing}
        onUpdateSession={nothing}
        onSetPermissionMode={nothing}
        onOpenModels={nothing}
        onOpenSettings={nothing}
        onMergeCopy={() => did.set("merge")}
        onDiscardCopy={() => did.set("discard")}
        onResolveConflicts={() => did.set("resolve")}
        onToggleFiles={nothing}
        onNotice={nothing}
      />
      <View class="px-4 py-1 flex-row gap-4">
        <Text class="text-xs" onPress={() => setCopy({ conflicts: ["src/settings/page.tsx", "locales/en.json"] })}>
          conflict
        </Text>
        <Text class="text-xs" onPress={() => setCopy({ conflicts: ["logo.png"], unmarked: ["logo.png"] })}>
          picture
        </Text>
        <Text class="text-xs" onPress={() => setCopy({ changed: 0, ignored: [".env", "node_modules/"] })}>
          ignored
        </Text>
        <Text class="text-xs" onPress={() => setCopy({ changed: undefined, ignored: [".env"] })}>
          uncounted
        </Text>
        <Text
          class="text-xs"
          onPress={() => {
            store.queued.set([]);
            store.activeSessionId.set(waiting.id);
          }}
        >
          other copy
        </Text>
        <Text class="text-xs" onPress={() => applyThemePreference("dark")}>
          dark
        </Text>
        <Text class="text-xs">{`did ${did()}`}</Text>
      </View>
    </View>
  );
}

mount(() => <App />);
