import * as fs from "fs/promises";
import { mount, signal, Storage, Text, untracked, View } from "nsh";
import os from "os";
import process from "process";
import { registerAppLifecycle } from "./controllers/lifecycle-controller";
import { createTurnController } from "./controllers/turn-controller";
import { loadPersistedState, savePersistedState } from "./storage";
import { createAppStore, makeSession, snapshotAppStore, type AppStore } from "./store/useAppStore";
import { removeTestDir, setDataDir } from "./test-fs";

const dir = `${os.homedir()}/.stoa-launch-test-${Math.random().toString(36).slice(2)}`;

// Under test this names the computer, whose real keychain would then be asked
Object.defineProperty(process, "platform", { value: "ios" });

/** The keychain holds the API keys back until it is unlocked, as one that asks for a password does. */
let unlock = () => {};
const unlocked = new Promise<void>((resolve) => (unlock = resolve));
const readItem = Storage.getItem.bind(Storage);
Storage.getItem = async (key) => {
  if (key.startsWith("stoa.secure.") && !key.includes("remote-desktop")) await unlocked;
  return readItem(key);
};

function useOfflineModel(store: AppStore) {
  store.routeTarget.set("cloud");
  store.cloudConfig.set({ baseUrl: "http://127.0.0.1:9/v1", model: "far-model", apiKey: "" });
  store.webSearchEnabled.set(false);
  store.autoRoute.set(false);
}

async function saveEarlierUse() {
  await fs.mkdir(dir, { recursive: true });
  setDataDir(dir);
  const store = createAppStore(true);
  useOfflineModel(store);
  const thread = makeSession("Saved thread");
  store.sessions.set([{ ...thread, messages: [{ id: "m", role: "user", content: "hello" }] }]);
  store.activeSessionId.set(thread.id);
  await savePersistedState(snapshotAppStore(store));
}

/** The start of the app, with a message sent before anything has been read from disk. */
function Running() {
  const store = createAppStore(true);
  const nothing = () => {};
  const turns = createTurnController({
    desktop: false,
    store,
    updateSession: (id, fn) => store.sessions.update((list) => list.map((s) => (s.id === id ? fn(s) : s))),
    openDrawer: nothing,
    showNotice: nothing,
    executeSlashCommand: nothing,
    requestToolApproval: async () => ({ decision: "deny" }),
    requestAskUser: async () => "",
    requestWebSetup: async () => "local-only",
    onToggleChromeMcp: async () => {},
    onRefreshModelsAndGgufs: async () => {},
    onStartModel: async () => null,
    onNotifyIfBackground: nothing,
    onActivity: nothing,
    consumeIdleUnloadedModelId: () => null,
    cancelPendingPrompts: nothing,
  });
  const { saveNow } = registerAppLifecycle({
    desktop: false,
    store,
    mainWindowOpen: () => true,
    getLastActivityAt: () => 0,
    setIdleUnloadedModelId: nothing,
    waitingEntries: turns.waitingEntries,
    showNotice: nothing,
    isShowingThread: () => true,
    refreshWorkspaceFiles: async () => {},
    refreshHealth: async () => {},
    refreshModelsAndGgufs: async () => {},
    loadMcpRegistry: async () => {},
    startModel: async () => {},
    stopEngine: nothing,
    sendPrompt: nothing,
    onLaunched: () => void turns.startWaiting(),
  });
  untracked(() => store.draft.set("sent early"));
  void untracked(() => turns.sendPrompt());
  void saveNow();

  const onDisk = signal("");
  const readDisk = async () => {
    await saveNow();
    const saved = await loadPersistedState();
    // Nothing may write into the folder again once it is gone
    setDataDir(null);
    await removeTestDir(dir);
    onDisk.set((saved?.sessions ?? []).map((s) => s.title).sort().join(", "));
  };
  return (
    <View>
      <Text>{`waiting: ${store.queued().map((q) => q.text).join()}`}</Text>
      <Text>{`threads: ${store.sessions().map((s) => s.title).join(", ")}`}</Text>
      <Text>{`open: ${store.activeSession().messages.map((m) => (m.error ? "failed" : m.content)).join(", ")}`}</Text>
      <Text onPress={unlock}>unlock</Text>
      <Text onPress={() => void readDisk()}>read disk</Text>
      <Text>{`on disk: ${onDisk()}`}</Text>
    </View>
  );
}

function App() {
  const isReady = signal(false);
  void saveEarlierUse().then(() => isReady.set(true));
  return (
    <View class="flex-1">
      <If when={isReady()}>
        <Running />
      </If>
    </View>
  );
}

mount(() => <App />);
