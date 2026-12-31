import { mount, signal, Text, View } from "nsh";
import { NetworkTab } from "./components/settings/NetworkTab";
import type { SettingsModalProps } from "./components/settings/shared";
import { RemoteScreenModal } from "./components/RemoteScreenModal";
import { registerAppLifecycle } from "./controllers/lifecycle-controller";
import { getStrings } from "./i18n";
import { createAppStore } from "./store/useAppStore";

/** A phone paired over Wi-Fi with its link and the computer's screen, and the computer's switch for it. */
function App() {
  const store = createAppStore(true);
  store.locale.set("en");
  store.remoteDevices.set([{ id: "d", name: "Mac", url: "http://192.168.1.2:11435", token: "t", e2eeKey: "A".repeat(43) }]);
  store.activeRemoteDeviceId.set("d");
  registerAppLifecycle({
    desktop: false,
    store,
    mainWindowOpen: () => true,
    getLastActivityAt: () => 0,
    setIdleUnloadedModelId: () => {},
    waitingEntries: () => [],
    showNotice: () => {},
    isShowingThread: () => true,
    refreshWorkspaceFiles: async () => {},
    refreshHealth: async () => {},
    refreshModelsAndGgufs: async () => {},
    loadMcpRegistry: async () => {},
    startModel: async () => {},
    stopEngine: () => {},
    sendPrompt: () => {},
  });
  const page = signal<"thread" | "screen" | "settings">("thread");
  const isGatewayOn = signal(false);
  const settings: Partial<SettingsModalProps> = {
    desktop: true,
    locale: () => "en",
    t: () => getStrings("en"),
    gatewayRunning: isGatewayOn,
    phoneAccess: () => true,
    pairingUnreadable: () => false,
    onTogglePhoneAccess: () => isGatewayOn.update((on) => !on),
    phoneScreenControl: store.phoneScreenControl,
    onTogglePhoneScreenControl: () => store.phoneScreenControl.update((on) => !on),
    cloudConfig: store.cloudConfig,
    connectedMobilePeers: () => [{ id: "p", name: "My phone", ip: "192.168.1.9", platform: "ios", lastSeenAt: 0, transport: "lan" }],
    onRevokeMobilePeer: () => {},
    onNotice: () => {},
  };
  return (
    <View class="flex-1 bg-background">
      <Text onPress={() => page.set("screen")}>open screen</Text>
      <Text onPress={() => page.set("settings")}>open settings</Text>
      <Each of={["t", "u"]} key={(id) => id}>
        {(id) => <Text onPress={() => store.activeSessionId.set(id())}>{`open thread ${id()}`}</Text>}
      </Each>
      <Text>{`older on the computer: ${store.remoteCuts()[store.activeSessionId()]?.omitted ?? 0}`}</Text>
      <Text>{`last message: ${store.activeSession()?.messages.at(-1)?.content ?? ""}`}</Text>
      <Text>{`running: ${store.runningIds().join()} waiting: ${store.remoteWaitingIds().join()}`}</Text>
      <Text>{`written: ${store.streamingOverlay()?.content ?? ""}`}</Text>
      <Text>{`screen access: ${store.phoneScreenControl()}`}</Text>
      <If when={page() === "settings"}>
        <NetworkTab {...(settings as SettingsModalProps)} />
      </If>
      <RemoteScreenModal
        open={() => page() === "screen"}
        locale={() => "en"}
        remoteConfig={store.remoteDesktop}
        onClose={() => page.set("thread")}
        onNotice={() => {}}
      />
    </View>
  );
}

mount(() => <App />);
