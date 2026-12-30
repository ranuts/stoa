import { CLI_AGENT_DEFINITIONS, cliOwnModes, detectedCliAgents } from "./cli-backend";
import { mount, signal, Text, View } from "nsh";
import { RunningSteps } from "./components/task/RunningSteps";
import { TaskWorkbench } from "./components/task/TaskWorkbench";
import type { ProcessView } from "./storage";
import { createAppStore } from "./store/useAppStore";
import type { ChatMessage } from "./types";

const reply: ChatMessage = {
  id: "a1",
  role: "assistant",
  content: "",
  toolCalls: [
    { id: "t1", name: "list_directory", args: JSON.stringify({ path: "src" }), result: "a.ts" },
    { id: "t2", name: "read_file", args: JSON.stringify({ path: "src/a.ts" }) },
    // A program over ACP names a running command by the command itself
    { id: "t3", name: `cd ~/project && ${"export A=1; ".repeat(30)}\nfor r in 1 2 3; do echo $r; done`, args: "{}" },
  ],
};

/** The blank desktop page, and next to it the steps of a reply at work with a switch for the setting. */
function App() {
  const store = createAppStore(false);
  store.locale.set("en");
  store.workspacePanelOpen.set(false);
  store.sidebarOpen.set(true);
  store.draft.set("");
  const used = signal("");
  const view = signal<ProcessView>("auto");
  const toggled = signal<boolean | null>(null);
  const plan = signal<ChatMessage["plan"]>(undefined);
  const nothing = () => {};
  return (
    <View class="flex-1 bg-background">
      <TaskWorkbench
        store={store}
        onMergeCopy={(id) => used.set(`merge ${id}`)}
        onDiscardCopy={(id) => used.set(`discard ${id}`)}
        onResolveConflicts={(s) => used.set(`resolve ${s.id}`)}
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
        renderComposer={(_, task) => (
          <View>
            <Text>{`draft ${store.draft().trim()}`}</Text>
            {task.controls()}
          </View>
        )}
        scheduledPage={() => <View />}
        onNew={nothing}
        onSelect={nothing}
        onSend={nothing}
        onDelete={nothing}
        onExport={nothing}
        onUpdateSession={nothing}
        onSetPermissionMode={nothing}
        onOpenModels={() => used.set("models")}
        subscription={() => ({ name: "Claude Code", use: () => used.set("subscription") })}
        onOpenSettings={nothing}
        onToggleFiles={() => store.workspacePanelOpen.update((v) => !v)}
        onNotice={nothing}
      />
      <View class="p-4">
        <RunningSteps
          locale={() => "en"}
          reply={() => ({ ...reply, plan: plan() })}
          reasoning={() => ""}
          processView={view}
          toggled={toggled}
          onToggle={(open) => toggled.set(open)}
        />
        <Text onPress={() => store.draft.set("every day at 9am summarize this file")}>type schedule</Text>
        <Text onPress={() => store.attachedDocs.set([{ id: "d", name: "a.txt", text: "a", chars: 1 }])}>attach file</Text>
        <Text onPress={() => store.isLaunching.update((on) => !on)}>toggle launching</Text>
        <View role="button" onPress={() => view.set("closed")}>
          <Text>fold steps</Text>
        </View>
        <View
          role="button"
          onPress={() => plan.set([{ title: "Read every file of the project. ".repeat(8), status: "in_progress" }])}
        >
          <Text>plan</Text>
        </View>
        <View
          role="button"
          onPress={() => {
            detectedCliAgents.set([
              {
                ...CLI_AGENT_DEFINITIONS.claude,
                installed: true,
                authStatus: "ready",
                discoveredModels: ["opus"],
                binaryPath: "claude",
                version: "1",
              },
            ]);
            cliOwnModes.set({ claude: "auto" });
            store.routeTarget.set("cloud");
            store.cloudConfig.set({ baseUrl: "cli://claude", apiKey: "cli-session", model: "opus" });
          }}
        >
          <Text>use claude</Text>
        </View>
        <View role="button" onPress={() => store.enableThinking.set(true)}>
          <Text>think</Text>
        </View>
        <Text>{`used ${used()}`}</Text>
      </View>
    </View>
  );
}

mount(() => <App />);
