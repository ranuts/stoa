import { mount, signal, Text, View } from "nsh";
import os from "os";
import { CommandPalette } from "./components/CommandPalette";
import { TaskSidebar } from "./components/task/TaskSidebar";
import { getStrings } from "./i18n";
import { setDataDir } from "./test-fs";
import type { Session } from "./types";

const nothing = () => {};
const MINUTE = 60_000;
const session = (id: string, title: string, minutesAgo: number, over: Partial<Session> = {}): Session => ({
  id,
  title,
  updatedAt: Date.now() - minutesAgo * MINUTE,
  messages: [],
  messagesLoaded: false,
  ...over,
});
const LONG_TITLE = "A conversation with a title far longer than the list is wide";
const list: Session[] = [
  session("new", "Same title", 5),
  session("old", "Same title", 60 * 24 * 400, { pinned: true, unread: true }),
  session("long", LONG_TITLE, 0),
  ...Array.from({ length: 20 }, (_, n) => session(`s${n}`, `Item ${n}`, 60 * 24 * 40)),
  session("loaded", "Loaded talk", 60 * 24 * 40, {
    messages: [{ id: "l", role: "user", content: "an ocelot naps" }],
    messagesLoaded: true,
  }),
];

/** The list of conversations and the search over it; the text of "Item 18" and "Item 19" is only on disk. */
function App() {
  const log = signal("");
  const open = signal(false);
  return (
    <View class="flex-1 flex-row">
      <TaskSidebar
        locale={() => "en"}
        sessions={() => list}
        selectedId={() => "new"}
        activity={() => ({ runningIds: [], queuedIds: [], needsUserIds: [] })}
        titleOf={(s) => s.title}
        scheduledTasks={() => []}
        scheduledOpen={() => false}
        onSearch={() => open.set(true)}
        onNew={nothing}
        onSelect={nothing}
        onMenu={nothing}
        onOpenScheduled={nothing}
        onOpenSettings={nothing}
        marked={() => null}
        onMark={nothing}
        onDeleteMarked={nothing}
      />
      <Text>{`log ${log()}`}</Text>
      <If when={open()}>
        <CommandPalette
          t={() => getStrings("en")}
          locale={() => "en"}
          sessions={() => list}
          activeSessionId={() => "new"}
          onSelectSession={(id) => log.set(`open:${id}`)}
          onHandOver={(text) => log.set(`ask:${text}`)}
          onNewThread={nothing}
          onOpenModels={nothing}
          onToggleWeb={nothing}
          isWebSearchOn={() => true}
          onOpenSettings={nothing}
          waitingIds={() => []}
          hasTerminal={() => true}
          onOpenTerminal={() => log.set("terminal")}
          onClose={() => open.set(false)}
        />
      </If>
    </View>
  );
}

setDataDir(`${os.homedir()}/.stoa-palette-test`);
mount(() => <App />);
