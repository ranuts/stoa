import { mount, signal, Text, View } from "nsh";
import { trackAskCover } from "./controllers/ask-cover";
import { dismissTopOverlayOrAbort } from "./controllers/shortcuts";
import { createAppStore } from "./store/useAppStore";

function App() {
  const store = createAppStore(true);
  const isCovered = signal(false);
  const answers = signal<string[]>([]);
  store.remoteDevices.set([{ id: "d", name: "Mac", url: "http://192.168.1.10:11435", token: "t" }]);
  store.remoteConnected.set(true);
  trackAskCover(store, isCovered, store.searchOpen);
  const ask = (id: string) =>
    store.questions.set([
      {
        id,
        sessionId: store.activeSessionId(),
        question: id,
        options: [],
        resolve: (answer) => answers.update((list) => [...list, answer]),
      },
    ]);
  const nothing = () => {};
  const escape = () =>
    dismissTopOverlayOrAbort({
      store,
      openDrawer: nothing,
      toggleWebSearch: async () => null,
      chooseWorkspaceDir: nothing,
      focusComposer: nothing,
      selectSession: nothing,
      showNotice: nothing,
      abortGeneration: nothing,
      dismissPhonePage: () => {
        const wasOpen = store.sidebarOpen();
        store.sidebarOpen.set(false);
        return wasOpen;
      },
    });
  const button = (label: string, onPress: () => void) => <Text onPress={onPress}>{label}</Text>;
  return (
    <View class="flex-1">
      {button("cover", () => isCovered.set(true))}
      {button("uncover", () => isCovered.set(false))}
      {button("search", () => store.searchOpen.set(true))}
      {button("sidebar", () => store.sidebarOpen.set(true))}
      {button("run", () => store.runningIds.set([store.activeSessionId()]))}
      {button("escape", escape)}
      {button("ask one", () => ask("one"))}
      {button("ask two", () => ask("two"))}
      <Text>{`answers ${answers().length} sidebar ${store.sidebarOpen()}`}</Text>
      <If when={!store.asksInPage() && store.pendingAskUser() !== null}>
        <Text>{`raised ${store.pendingAskUser()?.question}`}</Text>
      </If>
    </View>
  );
}

mount(() => <App />);
