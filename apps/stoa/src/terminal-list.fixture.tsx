import type { TerminalSessionList } from "@stoa/core/protocol";
import { mount, signal, Text, View } from "nsh";
import { TerminalSessions } from "./components/TerminalSessions";
import { createComputerRequests } from "./controllers/computer-requests";
import { createAppStore, makeSession } from "./store/useAppStore";

const ready: TerminalSessionList = {
  state: "ready",
  list: ["Fix login", "Write docs", ...Array.from({ length: 10 }, (_, i) => `Older ${i}`)].map((title, i) => ({
    id: `t${i}`,
    program: "Claude Code",
    title,
    folder: `/home/me/${i ? "site" : "app"}`,
    updatedAt: 1000 - i,
  })),
};

/** A phone that goes on with one of the computer's conversations. */
function App() {
  const store = createAppStore(true);
  store.remoteDevices.set([{ id: "d", name: "Mac", url: "http://192.168.1.10:11435", token: "t" }]);
  const log = signal("");
  const open = signal(false);
  const note = (text: string) => log.update((l) => `${l} ${text}`);
  const computer = createComputerRequests({
    store,
    showNotice: (text) => note(`notice:${text}`),
    onOpened: (id) => {
      open.set(false);
      note(`opened:${id}`);
    },
    send: async (_cfg, command) => note(`${command.type}${"sessionId" in command ? `:${command.sessionId}` : ""}`),
  });
  return (
    <View class="flex-1 bg-background">
      <View style={{ zIndex: 200 }}>
      <Text
        onPress={() => {
          open.set(true);
          computer.listTerminal();
        }}
      >
        show
      </Text>
      <Text onPress={() => store.terminalSessions.set(ready)}>answer</Text>
      <Text onPress={() => store.terminalSessions.set({ ...ready, list: ready.list.slice(0, 2) })}>answer few</Text>
      <Text onPress={() => store.terminalSessions.set({ state: "failed", list: [] })}>fail</Text>
      <Text onPress={() => store.sessions.update((l) => [{ ...makeSession("t"), id: "t1" }, ...l])}>arrive</Text>
      <Text onPress={() => store.awaitedReports.set([])}>told why not</Text>
      </View>
      <Text>{`log${log()}`}</Text>
      <TerminalSessions
        locale={() => "en"}
        open={open}
        sessions={store.terminalSessions}
        openingId={computer.openingId}
        onPick={computer.openTerminal}
        onRetry={computer.listTerminal}
        onClose={() => open.set(false)}
      />
    </View>
  );
}

mount(() => <App />);
