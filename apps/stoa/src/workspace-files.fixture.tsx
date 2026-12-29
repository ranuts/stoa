import { mount, signal, Text, View } from "nsh";
import { ComposerPopovers, type ComposerPopoversProps } from "./components/ComposerPopovers";
import { type RightDockTab, WorkspacePanel } from "./components/WorkspacePanel";
import { PANEL_DIR } from "./workspace-files.shared";
import { createAppStore } from "./store/useAppStore";

const nothing = () => {};

/** The files panel on a folder the test fills, and the phone's "+" sheet while it controls a computer. */
function App() {
  const store = createAppStore(true);
  const notice = signal("");
  const tab = signal<RightDockTab>("files");
  const isSheetOpen = signal(false);
  const thinks = signal(true);
  const sheet: Partial<ComposerPopoversProps> = {
    ...store,
    queued: () => [],
    t: store.t,
    locale: () => "en",
    desktop: false,
    popoverPlacement: "down",
    activePopover: () => (isSheetOpen() ? "plus" : null),
    onClosePopover: () => isSheetOpen.set(false),
    isRemoteMode: () => true,
    enableThinking: thinks,
    onToggleThinking: () => thinks.update((v) => !v),
    atMentionMatches: () => [],
    slashMatches: () => [],
    workspaceDir: () => "",
    workspaceFiles: () => [],
  };
  return (
    <View class="flex-row h-full">
      <View class="w-96 h-96">
        <Text>{`notice ${notice()}`}</Text>
        <View role="button" onPress={() => isSheetOpen.set(true)}>
          <Text>open sheet</Text>
        </View>
        <ComposerPopovers {...(sheet as ComposerPopoversProps)} />
      </View>
      <WorkspacePanel
        locale={() => "en"}
        rootDir={() => PANEL_DIR}
        activeTab={tab}
        onSelectTab={(next) => tab.set(next)}
        artifact={() => ({ id: "a", title: "note.txt", lang: "text", content: "hello" })}
        onChooseFolder={nothing}
        onInsertMention={nothing}
        onNotice={(msg) => notice.set(msg)}
        onClose={nothing}
      />
    </View>
  );
}

mount(() => <App />);
