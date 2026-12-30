import { keymap, mount, signal, Text, View } from "nsh";
import { TaskPage } from "./components/task/TaskPage";
import { TaskSidebar } from "./components/task/TaskSidebar";
import { TaskTitle } from "./components/task/TaskTitle";
import { getStrings } from "./i18n";
import type { Session } from "./types";

const nothing = () => {};
const reply = (content: string) => ({ id: "r", role: "assistant" as const, content });

/** A sidebar and an open conversation, with the app's own Esc (which stops a reply) bound first. */
function App() {
  const stops = signal(0);
  keymap.bind("escape", () => stops.update((n) => n + 1), { when: "always", overFocused: true });
  const sessions = signal<Session[]>([
    { id: "a", title: "Alpha", updatedAt: 2, pinned: true, messages: [{ id: "u", role: "user", content: "Hi" }, reply("one")] },
    { id: "b", title: "Beta", updatedAt: 1, messages: [{ id: "u2", role: "user", content: "Yo" }] },
  ]);
  const addLongReply = () =>
    sessions.update((l) =>
      l.map((s, i) => {
        const long = Array.from({ length: 60 }, (_, n) => `line ${n}`).join("\n\n");
        return i === 0 ? { ...s, messages: [...s.messages, { ...reply(long), id: "long" }] } : s;
      }),
    );
  const lengthenReply = () => {
    const long = Array.from({ length: 60 }, (_, n) => `line ${n}`).join("\n\n");
    sessions.update((l) => l.map((s, i) => (i === 0 ? { ...s, messages: [s.messages[0], reply(long)] } : s)));
  };
  const marked = signal<string[] | null>(null);
  const renaming = signal(false);
  // The reply goes on while the title is typed; pressing anything for it would end the rename
  const startRename = () => {
    renaming.set(true);
    setTimeout(() => {
      sessions.update((l) =>
        l.map((s, i) => (i === 0 ? { ...s, messages: [s.messages[0], reply("one two")] } : s)),
      );
    }, 300);
  };
  return (
    <View class="flex-1 flex-row">
      <TaskSidebar
        locale={() => "en"}
        sessions={sessions}
        selectedId={() => "a"}
        activity={() => ({ runningIds: [], queuedIds: [], needsUserIds: [] })}
        titleOf={(s) => s.title}
        scheduledTasks={() => []}
        scheduledOpen={() => false}
        onSearch={nothing}
        onNew={nothing}
        onSelect={nothing}
        onMenu={nothing}
        onOpenScheduled={nothing}
        onOpenSettings={nothing}
        marked={marked}
        onMark={(ids) => marked.set(ids)}
        onDeleteMarked={nothing}
      />
      <TaskPage
        t={() => getStrings("en")}
        locale={() => "en"}
        session={() => sessions()[0]}
        state={() => "done"}
        queuedTexts={() => []}
        overlay={() => null}
        busy={() => false}
        pendingApproval={() => null}
        pendingQuestion={() => null}
        covered={() => false}
        speakingMsgId={() => null}
        processView={() => "auto"}
        jumpTo={() => null}
        onJumped={nothing}
        actions={{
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
      />
      <View class="w-80">
        <TaskTitle
          locale={() => "en"}
          title={() => sessions()[0].title}
          meta={() => ""}
          renaming={renaming}
          onStartRename={startRename}
          onRename={(title) => {
            if (!renaming()) return;
            renaming.set(false);
            if (title) sessions.update((l) => l.map((s, i) => (i === 0 ? { ...s, title } : s)));
          }}
        />
        <Text>{`stops ${stops()} marked ${marked()?.length ?? "off"} title ${sessions()[0].title}`}</Text>
        <View role="button" onPress={() => marked.set([])}>
          <Text>mark</Text>
        </View>
        <View role="button" onPress={addLongReply}>
          <Text>add long reply</Text>
        </View>
        <View role="button" onPress={lengthenReply}>
          <Text>lengthen reply</Text>
        </View>
        <View role="button" onPress={startRename}>
          <Text>rename</Text>
        </View>
      </View>
    </View>
  );
}

mount(() => <App />);
