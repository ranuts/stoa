import { mount, signal, Text, View } from "nsh";
import { Composer, type QueuedMessage } from "./components/Composer";
import { createAppStore } from "./store/useAppStore";

const nothing = () => undefined;

/** Two waiting messages, once on the computer that sends them and once on a phone that only looks on. */
function App() {
  const store = createAppStore(false);
  const queued = signal<QueuedMessage[]>([
    { id: "one", text: "read me soon", willRead: true },
    { id: "two", text: "read me\nlater", willRead: false },
  ]);
  const log = signal("");
  const readOnly = signal(false);
  return (
    <View class="p-4">
      <Text>{`did ${log()}`}</Text>
      <View role="button" onPress={() => readOnly.set(true)}>
        <Text>look on</Text>
      </View>
      <Composer
        t={store.t}
        locale={() => "en"}
        desktop
        draft={store.draft}
        onDraftChange={(v) => store.draft.set(v)}
        queued={queued}
        canSteerNow={() => !readOnly()}
        onSteerNow={() => log.set("send")}
        onEditQueued={readOnly() ? undefined : (id) => log.set(`edit ${id}`)}
        onRemoveQueued={
          readOnly() ? undefined : (id) => queued.update((list) => list.filter((q) => q.id !== id))
        }
        atMentionMatches={() => []}
        onInsertAtMention={nothing}
        slashMatches={() => []}
        onExecuteSlash={nothing}
        modelMenuOpen={store.modelMenuOpen}
        onToggleModelMenu={nothing}
        onCloseModelMenu={nothing}
        plusMenuOpen={store.plusMenuOpen}
        onTogglePlusMenu={nothing}
        onClosePlusMenu={nothing}
        permMenuOpen={store.permMenuOpen}
        onTogglePermMenu={nothing}
        onClosePermMenu={nothing}
        allModels={store.allModels}
        routeTarget={store.routeTarget}
        runningModelId={store.runningModelId}
        cachedModels={store.cachedModels}
        cloudConfig={store.cloudConfig}
        cloudProviderKeys={store.cloudProviderKeys}
        cloudProviderUrls={store.cloudProviderUrls}
        cloudProviderModels={store.cloudProviderModels}
        status={store.status}
        currentModelDisplay={() => "model"}
        onSelectLocalModel={nothing}
        onActivateCloudModel={nothing}
        onOpenModels={nothing}
        onOpenCloudSetup={nothing}
        workspaceDir={() => ""}
        workspaceFiles={() => []}
        onChooseWorkspaceDir={nothing}
        onClearWorkspaceDir={nothing}
        permissionMode={store.permissionMode}
        onSetPermissionMode={nothing}
        attachedDocs={() => []}
        onPickDocs={nothing}
        onRemoveDoc={nothing}
        pendingImages={() => []}
        onPickImages={nothing}
        onPasteImage={nothing}
        onRemoveImage={nothing}
        webSearchEnabled={store.webSearchEnabled}
        onToggleWebSearch={nothing}
        enableThinking={store.enableThinking}
        onToggleThinking={nothing}
        temperature={store.temperature}
        onCycleTemperature={nothing}
        maxTokens={store.maxTokens}
        onCycleMaxTokens={nothing}
        isGenerating={() => true}
        canSend={() => false}
        taskControls={() => <View />}
        onSend={nothing}
        onStop={nothing}
      />
    </View>
  );
}

mount(() => <App />);
