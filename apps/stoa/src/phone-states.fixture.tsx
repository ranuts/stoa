import { mount, signal, Text, View } from "nsh";
import process from "process";
import { CommandPalette } from "./components/CommandPalette";
import { MessageList } from "./components/MessageList";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { getStrings } from "./i18n";
import type { Session } from "./types";

const nothing = () => undefined;
const session = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  title: `Item ${id}`,
  updatedAt: Date.now(),
  messages: [],
  messagesLoaded: false,
  ...over,
});
const list = [
  session("asks"),
  session("works"),
  session("broke", { failed: true }),
  session("fresh", { unread: true }),
  session("read"),
];

/** A phone paired with a computer that has 7 more conversations than it sent, on its way to it or cut off. */
function App() {
  const link = signal<"connecting" | "lost" | "connected">("connecting");
  const isListOpen = signal(false);
  const isSearchOpen = signal(false);
  const retries = signal(0);
  const opened = signal("none");
  const isWebSearchOn = signal(true);
  const t = () => getStrings("en");
  const locale = () => "en" as const;
  const connection = {
    remoteDeviceName: () => "Studio",
    remoteConnected: () => link() === "connected",
    remoteConnecting: () => link() === "connecting",
  };
  return (
    <View class="flex-1 bg-background">
      <TopBar
        t={t}
        locale={locale}
        isEmptyThread={() => false}
        sessionTitle={() => "Item read"}
        {...connection}
        modelLabel={() => ""}
        isModelReady={() => true}
        remoteModelLabel={() => ""}
        onOpenRemoteModels={nothing}
        onToggleSidebar={() => isListOpen.update((v) => !v)}
        onOpenModels={nothing}
        onOpenNetwork={nothing}
        onNewThread={nothing}
      />
      <If when={isListOpen()}>
        <View class="absolute inset-0 flex-row z-30">
          <Sidebar
            t={t}
            locale={locale}
            sessions={() => list}
            activeSessionId={() => "read"}
            activity={() => ({ runningIds: ["works"], queuedIds: [], needsUserIds: ["asks"] })}
            {...connection}
            hiddenThreads={() => 7}
            onOpenComputer={nothing}
            onOpenSearch={() => isSearchOpen.set(true)}
            onOpenTerminal={nothing}
            hasTerminal={() => true}
            onNewThread={nothing}
            onSelectSession={nothing}
            onDeleteSession={nothing}
            onRenameSession={nothing}
            onTogglePinSession={nothing}
            onExportSession={nothing}
            onOpenSettings={nothing}
            readOnly={() => true}
          />
        </View>
      </If>
      <MessageList
        t={t}
        locale={locale}
        messages={() => []}
        messagesLoaded={() => false}
        offlineReason={() => (link() === "lost" ? "The computer is off" : "")}
        onRetryLoad={() => retries.update((n) => n + 1)}
        isGenerating={() => false}
        progressDots={() => ""}
        onEditAndBranch={nothing}
        onForkFromMessage={nothing}
        onQuoteReply={nothing}
        onRegenerate={nothing}
        onSwitchVersion={nothing}
        onOpenModels={nothing}
        onQuickPrompt={nothing}
        onOpenArtifact={nothing}
        onCopied={nothing}
      />
      <Text onPress={() => link.set("lost")}>lose it</Text>
      <Text onPress={() => link.set("connected")}>reach it</Text>
      <Text onPress={() => isListOpen.set(true)}>open list</Text>
      <Text onPress={() => isSearchOpen.set(true)}>open search</Text>
      <Text>{`retries ${retries()}`}</Text>
      <Text>{`opened ${opened()}`}</Text>
      <If when={isSearchOpen()}>
        <CommandPalette
          t={t}
          locale={locale}
          sessions={() => list}
          activeSessionId={() => "read"}
          onSelectSession={(id) => opened.set(id)}
          onNewThread={nothing}
          onOpenModels={nothing}
          onToggleWeb={() => isWebSearchOn.update((on) => !on)}
          isWebSearchOn={isWebSearchOn}
          onOpenSettings={nothing}
          hiddenThreads={() => 7}
          waitingIds={() => ["read"]}
          hasTerminal={() => false}
          onOpenTerminal={nothing}
          onClose={() => isSearchOpen.set(false)}
        />
      </If>
    </View>
  );
}

// Under test this names the computer
Object.defineProperty(process, "platform", { value: "ios" });
mount(() => <App />);
