import { mount, signal, Text, View } from "nsh";
import process from "process";
import { EngineDrawer } from "./components/EngineDrawer";
import type { SettingsModalProps } from "./components/settings/shared";
import { getStrings } from "./i18n";
import { createAppStore } from "./store/useAppStore";

const nothing = () => {};

/** The settings of a phone that works on its own, with one thing it remembers. */
function App() {
  const store = createAppStore(true);
  store.locale.set("en");
  store.memories.set([{ id: "m", content: "Likes short answers", enabled: true, createdAt: 0 }]);
  const settings: Partial<SettingsModalProps> = {
    ...store,
    t: () => getStrings("en"),
    locale: () => "en",
    desktop: false,
    isMac: false,
    activeTab: store.drawerTab,
    onSelectTab: (tab) => store.drawerTab.set(tab),
    onToggleNotifyApproval: () => store.notifyApproval.update((on) => !on),
    onToggleMemory: (id) =>
      store.memories.update((list) => list.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m))),
    onDeleteMemory: (id) => store.memories.update((list) => list.filter((m) => m.id !== id)),
    cliName: () => null,
    remoteDesktop: () => null,
    onExportThreadsBackup: nothing,
    onImportThreadsBackup: nothing,
    onCheckUpdates: nothing,
    onNotice: nothing,
    onClose: nothing,
  };
  const isDetailOpen = signal(false);
  return (
    <View class="flex-1 bg-background">
      <Text>{`approval alert ${store.notifyApproval()}, remembered ${store.memories().filter((m) => m.enabled).length}`}</Text>
      <View class="flex-1 relative">
        <EngineDrawer
          {...(settings as SettingsModalProps)}
          mobileDetailOpen={isDetailOpen}
          onSetMobileDetailOpen={(on) => isDetailOpen.set(on)}
        />
      </View>
    </View>
  );
}

// Under test this names the computer
Object.defineProperty(process, "platform", { value: "ios" });
mount(() => <App />);
