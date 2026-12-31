import { mount, Scroll, signal, Text, View } from "nsh";
import { type DetectedCliAgent, detectedCliAgents } from "./cli-backend";
import { CliBackendsCard } from "./components/settings/CliBackendsCard";
import { ModelsTab } from "./components/settings/ModelsTab";
import { ConfirmActionButton, type SettingsModalProps } from "./components/settings/shared";
import { getStrings } from "./i18n";
import { MODELS } from "./inference/models";
import { refreshCliStatus } from "./store/cli-status";
import { createAppStore } from "./store/useAppStore";

const nothing = () => {};

const codex = (authStatus: DetectedCliAgent["authStatus"]): DetectedCliAgent => ({
  id: "codex",
  providerId: "codex-cli",
  baseUrl: "cli://codex",
  defaultModel: "gpt",
  label: "Codex",
  labelZh: "Codex",
  installed: true,
  authStatus,
  discoveredModels: ["gpt"],
  binaryPath: "/bin/codex",
  version: "1.0.0",
  installCmd: "install codex",
  loginCmd: "codex login",
});

/** The model settings, and a subscription program that is not signed in. */
function App() {
  const store = createAppStore(false);
  void refreshCliStatus({ detect: () => new Promise(nothing) });
  detectedCliAgents.set([codex("needs_login")]);
  const scans = signal(0);
  const notice = signal("");
  const settings: Partial<SettingsModalProps> = {
    ...store,
    t: () => getStrings("en"),
    locale: () => "en",
    desktop: true,
    isMac: true,
    onSelectModelsSubTab: (tab) => store.modelsSubTab.set(tab),
    onSaveProviderKey: (id, key) => store.cloudProviderKeys.update((prev) => ({ ...prev, [id]: key })),
    onSaveProviderUrl: (id, url) => store.cloudProviderUrls.update((prev) => ({ ...prev, [id]: url })),
    onSetProviderModels: nothing,
    onDownloadModel: (m) => notice.set(`download ${m.id}`),
    onNotice: (msg) => notice.set(msg),
  };
  return (
    <Scroll class="flex-1 bg-background">
      <Text>{`scans ${scans()}`}</Text>
      <Text>{`notice ${notice()}`}</Text>
      <View role="button" onPress={() => store.cachedModels.set({ [MODELS[0].id]: { modelPath: `/m/${MODELS[0].hfFileHint}` } })}>
        <Text>finish a download</Text>
      </View>
      <View role="button" onPress={() => detectedCliAgents.set([codex("ready")])}>
        <Text>sign in elsewhere</Text>
      </View>
      <ConfirmActionButton label="Delete" confirmLabel="Really?" accessibilityLabel="Delete notes" onConfirm={nothing} />
      <CliBackendsCard
        desktop
        active={() => false}
        locale={() => "en"}
        routeTarget={store.routeTarget}
        cloudConfig={store.cloudConfig}
        onSaveProviderUrl={nothing}
        onSaveProviderKey={nothing}
        onSetProviderModels={nothing}
        onActivateCloudModel={nothing}
        onNotice={(msg) => notice.set(msg)}
        refresh={async () => {
          scans.update((n) => n + 1);
          return detectedCliAgents() ?? [];
        }}
      />
      <View testID="models">
        <ModelsTab {...(settings as SettingsModalProps)} />
      </View>
    </Scroll>
  );
}

mount(() => <App />);
