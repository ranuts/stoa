import type { ShowNotice } from "../notice-duration";
import { pushAddress } from "../push";
import { batch, Clipboard, effect } from "nsh";
import { FileDialog, revealPath } from "nsh/desktop";
import { checkAndDownloadOta } from "../ota-updater";
import { replaceKeyInUse } from "../store/cloud-keys";
import { CLOUD_PROVIDERS, detectCloudProvider, isCloudConfigReady, type CloudProviderId } from "../inference/cloud-presets";
import type { createEngineActions } from "../controllers/engine-actions";
import { leaveComputer, type RemoteBridgeController } from "../controllers/remote-bridge";
import { resetProviderCooldown } from "../inference/provider-pool";
import { cancelActiveDownload, type SpecMode } from "../inference/engine";
import type { ContextMode } from "../inference/fit";
import { connectGoogleGmailOneClick, disconnectGoogleGmail } from "../gmail";
import { pushRfbCredentials } from "../gateway";
import { tr, type I18nKey } from "../i18n";
import { saveCloudApiKeySecure, saveSearchApiKeySecure } from "../keychain";
import { clearWorkspace } from "../controllers/session-actions";
import type { MidStreamBehavior } from "../storage";
import {
  collectReadableThreads,
  exportAllThreadsBackup,
  IncompleteBackupError,
  parseThreadsBackupJson,
  pruneOldUnpinnedThreads,
  readThreadsBackup,
  saveThreadsBackupFile,
} from "../storage-maintenance";
import { nextId, type AppStore } from "../store/useAppStore";
import type { Session } from "../types";
import { applyThemePreference } from "../theme";
import { EngineDrawer } from "./EngineDrawer";

type EngineActions = ReturnType<typeof createEngineActions>;

/** Keys arrive as they are typed; no provider issues shorter ones. */
const MIN_KEY_LENGTH = 16;

const MID_STREAM_NOTICES: Record<MidStreamBehavior, I18nKey> = {
  supplement: "notices.midStreamSupplement",
  queue: "notices.midStreamQueue",
  steer: "notices.midStreamSteer",
};

const MAX_NAMED_THREADS = 5;

/** Says how many threads a backup has, and names those that are not in it. */
function backupNotice(store: AppStore, doneKey: I18nKey, count: number, unreadable: string[]): string {
  const done = tr(store.locale(), doneKey, { count });
  if (unreadable.length === 0) return done;
  const untitled = store.t().newThread;
  const names = unreadable.slice(0, MAX_NAMED_THREADS).map((title) => title || untitled);
  const titles = `${names.join(", ")}${unreadable.length > names.length ? ", …" : ""}`;
  return tr(store.locale(), "storage.backupMissingThreads", { done, count: unreadable.length, titles });
}

function hasUsableModel(store: AppStore): boolean {
  if (store.routeTarget() === "cloud") {
    return isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls());
  }
  return store.status().state === "online" || Object.values(store.cachedModels()).some(Boolean);
}

export interface SettingsHostProps {
  desktop: boolean;
  isMac: boolean;
  shortcutLabel: string;
  store: AppStore;
  actions: EngineActions;
  remoteBridge: RemoteBridgeController;
  setPermissionMode: (mode: "ask" | "readonly" | "auto") => void;
  activateCloudModel: (providerId: CloudProviderId, model: string, baseUrl?: string) => void;
  /** Removes the conversations and offers to bring them back. */
  onDeleteSessions: (ids: string[]) => void;
  showNotice: ShowNotice;
  mobileDetailOpen?: () => boolean;
  onSetMobileDetailOpen?: (open: boolean) => void;
}

/**
 * Encapsulates the full-window EngineDrawer wiring extracted from App.tsx
 * so the root shell stays concise and readable.
 */
const OLD_THREAD_DAYS = 30;

export function SettingsHost(props: SettingsHostProps) {
  const {
    desktop,
    isMac,
    shortcutLabel,
    store,
    actions,
    remoteBridge,
    setPermissionMode,
    activateCloudModel,
    showNotice,
  } = props;

  const oldThreadIds = () =>
    pruneOldUnpinnedThreads(store.sessions(), OLD_THREAD_DAYS, store.activeSessionId()).removedIds;

  const keySaveTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; key: string; providerId?: string }
  >();
  const clearKeySaveTimers = () => {
    for (const entry of keySaveTimers.values()) clearTimeout(entry.timer);
    keySaveTimers.clear();
  };
  const flushKeySaveTimers = () => {
    for (const entry of keySaveTimers.values()) {
      clearTimeout(entry.timer);
      void saveCloudApiKeySecure(entry.key, entry.providerId);
    }
    keySaveTimers.clear();
  };
  effect(() => {
    if (!store.drawerOpen()) flushKeySaveTimers();
  });
  const scheduleKeychainSave = (key: string, providerId?: string) => {
    const slot = providerId ?? "__active__";
    const prev = keySaveTimers.get(slot);
    if (prev) clearTimeout(prev.timer);
    keySaveTimers.set(slot, {
      key,
      providerId,
      timer: setTimeout(() => {
        keySaveTimers.delete(slot);
        void saveCloudApiKeySecure(key, providerId);
      }, 400),
    });
  };

  return (
    <If when={store.drawerOpen()}>
      <EngineDrawer
        mobileDetailOpen={props.mobileDetailOpen}
        onSetMobileDetailOpen={props.onSetMobileDetailOpen}
        t={store.t}
        locale={store.locale}
        desktop={desktop}
        isMac={isMac}
        shortcutLabel={shortcutLabel}
        activeTab={store.drawerTab}
        onSelectTab={(tab) => store.drawerTab.set(tab)}
        themePref={store.themePref}
        onSetTheme={(pref) => {
          store.themePref.set(pref);
          applyThemePreference(pref);
        }}
        onSetLocale={(loc) => store.locale.set(loc)}
        onExportMarkdown={() => void actions.handleExportSession()}
        onOpenQuickAsk={() => store.quickAskOpen.set(true)}
        routeTarget={store.routeTarget}
        onSetRouteTarget={(target) => store.routeTarget.set(target)}
        hardware={store.hardware}
        cachedModels={store.cachedModels}
        externalGgufs={store.externalGgufs}
        onScanExternalGgufs={() => {
          void actions.refreshModelsAndGgufs().then(() =>
            showNotice(
              tr(store.locale(), "notices.ggufsFound", { count: store.externalGgufs().length }),
            ),
          );
        }}
        runningModelId={store.runningModelId}
        busyModelId={store.busyModelId}
        engineLog={store.engineLog}
        onStartModel={(m) => {
          // Picked by hand: the next message must not go to another model
          store.autoRoute.set(false);
          void actions.handleStartModel(m);
        }}
        onStopEngine={actions.handleStopEngine}
        onEngineInstalled={actions.handleEngineInstalled}
        onDownloadModel={(m) => void actions.handleDownloadModel(m)}
        downloadProgress={store.downloadProgress}
        onCancelDownload={() => {
          cancelActiveDownload();
          store.downloadProgress.set(null);
          showNotice(tr(store.locale(), "notices.downloadCancelled"));
        }}
        customModels={store.customModels}
        onImportLocalGguf={() => void actions.handleImportLocalGguf()}
        engineRssMb={store.engineRssMb}
        activePresetId={store.activePresetId}
        onSelectPreset={actions.handleSelectPreset}
        customSystemPrompt={store.customSystemPrompt}
        onCustomSystemPromptChange={(v) => store.customSystemPrompt.set(v)}
        workspaceDir={store.workspaceDir}
        onChooseWorkspaceDir={() => void actions.handleChooseWorkspaceDir()}
        onClearWorkspaceDir={() => {
          clearWorkspace(store);
        }}
        autoStartModel={store.autoStartModel}
        onToggleAutoStartModel={() => store.autoStartModel.update((v) => !v)}
        backgroundMode={store.backgroundMode}
        onToggleBackgroundMode={() => store.backgroundMode.update((v) => !v)}
        cloudVoice={store.cloudVoice}
        onToggleCloudVoice={() => store.cloudVoice.update((v) => !v)}
        permissionMode={store.permissionMode}
        onSetPermissionMode={setPermissionMode}
        midStreamBehavior={store.midStreamBehavior}
        onSetMidStreamBehavior={(mode) => {
          store.midStreamBehavior.set(mode);
          showNotice(tr(store.locale(), MID_STREAM_NOTICES[mode]));
        }}
        processView={store.processView}
        onSetProcessView={(view) => store.processView.set(view)}
        notifyDone={store.notifyDone}
        onSetNotifyDone={(when) => store.notifyDone.set(when)}
        notifyApproval={store.notifyApproval}
        onToggleNotifyApproval={() => store.notifyApproval.update((v) => !v)}
        notifyQuestion={store.notifyQuestion}
        onToggleNotifyQuestion={() => store.notifyQuestion.update((v) => !v)}
        modelsSubTab={store.modelsSubTab}
        onSelectModelsSubTab={(sub) => store.modelsSubTab.set(sub)}
        cloudProviderKeys={store.cloudProviderKeys}
        onSaveProviderKey={(providerId, key) => {
          resetProviderCooldown(providerId);
          scheduleKeychainSave(key, providerId);
          const activeProv = detectCloudProvider(
            store.cloudConfig().baseUrl,
            store.cloudProviderUrls(),
          );
          batch(() => {
            store.cloudProviderKeys.update((prev) => ({ ...prev, [providerId]: key }));
            // Also while a local model is in use: a key removed only from the provider's own entry
            // would come back from the shared one at the next start
            if (replaceKeyInUse(store, providerId, key)) scheduleKeychainSave(key);
            if (store.routeTarget() === "cloud" && activeProv?.id === providerId) {
              if (desktop && !key.trim() && !activeProv.isCustom) {
                store.routeTarget.set("local");
              }
            } else if (key.trim().length >= MIN_KEY_LENGTH && !hasUsableModel(store)) {
              const preset = CLOUD_PROVIDERS.find((p) => p.id === providerId);
              if (preset && !preset.isCustom) activateCloudModel(preset.id, preset.defaultModel);
            }
          });
        }}
        cloudProviderUrls={store.cloudProviderUrls}
        onSaveProviderUrl={(providerId, url) => {
          const activeProv = detectCloudProvider(
            store.cloudConfig().baseUrl,
            store.cloudProviderUrls(),
          );
          batch(() => {
            store.cloudProviderUrls.update((prev) => ({ ...prev, [providerId]: url }));
            if (store.routeTarget() === "cloud" && activeProv?.id === providerId) {
              const fallback = CLOUD_PROVIDERS.find((p) => p.id === providerId)?.baseUrl ?? "";
              store.cloudConfig.set({
                ...store.cloudConfig(),
                baseUrl: url.trim() || fallback,
              });
            }
          });
        }}
        cloudProviderModels={store.cloudProviderModels}
        onSetProviderModels={(providerId, models) => {
          store.cloudProviderModels.update((prev) => ({ ...prev, [providerId]: models }));
        }}
        onActivateCloudModel={(providerId, baseUrl, model) => {
          store.autoRoute.set(false);
          activateCloudModel(providerId as CloudProviderId, model, baseUrl);
        }}
        customSkills={store.customSkills}
        onAddCustomSkill={(sk) =>
          store.customSkills.update((list) => [
            ...list.filter((i) => i.command !== sk.command),
            sk,
          ])
        }
        onDeleteCustomSkill={(id) =>
          store.customSkills.update((list) => list.filter((i) => i.id !== id))
        }
        memories={store.memories}
        onAddMemory={(content) =>
          store.memories.update((list) => [
            { id: nextId("mem"), content, enabled: true, createdAt: Date.now() },
            ...list,
          ])
        }
        onToggleMemory={(id) =>
          store.memories.update((list) =>
            list.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
          )
        }
        onDeleteMemory={(id) =>
          store.memories.update((list) => list.filter((m) => m.id !== id))
        }
        engineBackend={store.engineBackend}
        onToggleBackend={() => {
          store.engineBackend.set(store.engineBackend() === "llama.cpp" ? "mlx" : "llama.cpp");
          if (store.runningModelId()) showNotice(tr(store.locale(), "notices.engineRestartNeeded"));
        }}
        contextMode={store.contextMode}
        onSelectContextMode={(mode) => {
          store.contextMode.set(mode);
          if (store.runningModelId()) showNotice(tr(store.locale(), "notices.engineRestartNeeded"));
        }}
        specMode={store.specMode}
        onSelectSpecMode={(mode) => {
          store.specMode.set(mode);
          if (store.runningModelId()) showNotice(tr(store.locale(), "notices.engineRestartNeeded"));
        }}
        ecoMode={store.ecoMode}
        onToggleEcoMode={() => {
          store.ecoMode.update((v) => !v);
          if (store.runningModelId()) showNotice(tr(store.locale(), "notices.engineRestartNeeded"));
        }}
        idleUnloadMins={store.idleUnloadMins}
        onSelectIdleUnload={(mins) => store.idleUnloadMins.set(mins)}
        cpuMoeOffload={store.cpuMoeOffload}
        onToggleCpuMoe={() => {
          store.cpuMoeOffload.update((v) => !v);
          if (store.runningModelId()) showNotice(tr(store.locale(), "notices.engineRestartNeeded"));
        }}
        autoRoute={store.autoRoute}
        onToggleAutoRoute={() => store.autoRoute.update((v) => !v)}
        localRag={store.localRag}
        onToggleLocalRag={() => store.localRag.update((v) => !v)}
        toolsEnabled={store.toolsEnabled}
        onToggleTools={() => store.toolsEnabled.update((v) => !v)}
        strictJson={store.strictJson}
        onToggleStrictJson={() => store.strictJson.update((v) => !v)}
        cachePrompt={store.cachePrompt}
        onToggleCachePrompt={() => store.cachePrompt.update((v) => !v)}
        cliName={() => store.cliPermission()?.name ?? null}
        onConnectApp={(appId) => void actions.handleConnectApp(appId)}
        mcpRegistryEntries={store.mcpRegistryEntries}
        mcpRegistryConns={store.mcpRegistryConns}
        onAddMcpRegistryEntry={(entry) => void actions.handleAddMcpRegistryEntry(entry)}
        onToggleMcpRegistryEntry={(id) => void actions.handleToggleMcpRegistryEntry(id)}
        onRemoveMcpRegistryEntry={(id) => void actions.handleRemoveMcpRegistryEntry(id)}
        onAddHfModel={(spec) => actions.handleAddHfModel(spec)}
        chromeMcpConn={store.chromeMcpConn}
        onToggleChromeMcp={() => void actions.handleToggleChromeMcp()}
        simulatorEnabled={store.simulatorEnabled}
        onToggleSimulator={() => {
          const next = !store.simulatorEnabled();
          store.simulatorEnabled.set(next);
          if (next) {
            store.rightDockTab.set("simulator");
            store.workspacePanelOpen.set(true);
            showNotice(tr(store.locale(), "simulator.enabledNotice"));
          } else {
            showNotice(tr(store.locale(), "simulator.disabledNotice"));
          }
        }}
        gmailSession={store.gmailSession}
        onToggleGmail={() => {
          if (store.gmailSession()) {
            void disconnectGoogleGmail().then(() => {
              store.gmailSession.set(null);
              showNotice(tr(store.locale(), "notices.gmailDisconnected"));
            });
            return;
          }
          showNotice(tr(store.locale(), "notices.gmailOpening"));
          void connectGoogleGmailOneClick()
            .then((sess) => {
              store.gmailSession.set(sess);
              showNotice(tr(store.locale(), "notices.gmailConnected", { email: sess.email }));
            })
            .catch((err) => {
              const msg = err instanceof Error ? err.message : String(err);
              showNotice(`Google Gmail: ${msg}`, true);
            });
        }}
        remoteDevices={store.remoteDevices}
        remoteDesktop={store.remoteDesktop}
        remoteConnected={store.remoteConnected}
        customRelayUrl={store.customRelayUrl}
        onSaveCustomRelayUrl={(url) => void actions.handleSaveCustomRelayUrl(url)}
        onPairDesktop={remoteBridge.pairDesktopFromLink}
        onSelectRemoteDevice={remoteBridge.selectRemoteDevice}
        onUnpairDesktop={remoteBridge.unpairDesktop}
        onOpenRemoteScreen={() => {
          store.drawerOpen.set(false);
          remoteBridge.remoteScreenOpen.set(true);
        }}
        searchApiProvider={store.searchApiProvider}
        searchApiKey={store.searchApiKey}
        onSetSearchApiProvider={(prov) => store.searchApiProvider.set(prov)}
        onSaveSearchApiKey={(key) => {
          store.searchApiKey.set(key);
          void saveSearchApiKeySecure(key);
          if (!key) {
            showNotice(tr(store.locale(), "notices.searchApiCleared"));
          } else {
            const provLabel = store.searchApiProvider() === "brave" ? "Brave" : "Tavily";
            showNotice(tr(store.locale(), "notices.searchApiSaved", { provider: provLabel }));
          }
        }}
        gatewayRunning={store.gatewayRunning}
        onToggleGateway={() => void actions.handleToggleGateway()}
        pairingUnreadable={store.pairingUnreadable}
        phoneAccess={store.phoneAccess}
        onTogglePhoneAccess={() => void actions.handleTogglePhoneAccess()}
        phoneScreenControl={store.phoneScreenControl}
        onTogglePhoneScreenControl={() => store.phoneScreenControl.update((on) => !on)}
        connectedMobilePeers={store.connectedMobilePeers}
        onRevokeMobilePeer={(id) => void actions.handleRevokeMobilePeer(id)}
        onResetPairingCode={() => void actions.handleResetPairingCode()}
        baseUrl={store.baseUrl}
        onBaseUrlChange={(v) => store.baseUrl.set(v)}
        cloudConfig={store.cloudConfig}
        onCloudConfigChange={(patch) => {
          const next = { ...store.cloudConfig(), ...patch };
          store.cloudConfig.set(next);
          if (patch.apiKey !== undefined) void saveCloudApiKeySecure(patch.apiKey);
        }}
        providerFailoverOrder={store.providerFailoverOrder}
        onSetProviderFailoverOrder={(order) => store.providerFailoverOrder.set(order)}
        settingsSearchQuery={store.settingsSearchQuery}
        onSetSettingsSearchQuery={(q) => store.settingsSearchQuery.set(q)}
        onExportThreadsBackup={() => {
          void (async () => {
            try {
              if (desktop) {
                const { path, count, unreadable } = await saveThreadsBackupFile(store.sessions());
                showNotice(backupNotice(store, "storage.backupSavedNotice", count, unreadable));
                void revealPath(path).catch(() => undefined);
              } else {
                const { threads, unreadable } = await collectReadableThreads(store.sessions());
                await Clipboard.writeText(exportAllThreadsBackup(threads));
                showNotice(backupNotice(store, "storage.backupCopiedNotice", threads.length, unreadable));
              }
            } catch {
              showNotice(
                tr(store.locale(), desktop ? "storage.backupFailedNotice" : "storage.backupCopyFailedNotice"),
                true,
              );
            }
          })();
        }}
        onImportThreadsBackup={() => {
          const mergeImported = (incoming: Session[]) => {
            if (incoming.length === 0) {
              showNotice(tr(store.locale(), "storage.invalidBackupNotice"), true);
              return;
            }
            const existingIds = new Set(store.sessions().map((s) => s.id));
            const fresh = incoming.filter((s) => !existingIds.has(s.id));
            if (fresh.length > 0) {
              store.sessions.update((prev) => [...fresh, ...prev]);
            }
            showNotice(tr(store.locale(), "storage.importedThreadsNotice", { count: fresh.length }));
          };
          void (async () => {
            try {
              if (desktop) {
                // Any file of a backup leads to the others; choosing them all lets them be read outside the home folder
                const [first] = await FileDialog.openFiles({ title: tr(store.locale(), "storage.importThreadsBtn") });
                if (!first) return;
                const clean = first.startsWith("file://")
                  ? decodeURIComponent(first.replace(/^file:\/\//, ""))
                  : first;
                mergeImported(await readThreadsBackup(clean));
              } else {
                mergeImported(parseThreadsBackupJson((await Clipboard.readText()) ?? ""));
              }
            } catch (err) {
              const isIncomplete = err instanceof IncompleteBackupError;
              showNotice(
                tr(store.locale(), isIncomplete ? "storage.incompleteBackupNotice" : "storage.invalidBackupNotice"),
                true,
              );
            }
          })();
        }}
        oldThreadCount={() => oldThreadIds().length}
        onPruneOldThreads={() => props.onDeleteSessions(oldThreadIds())}
        onCredentialsCleared={() => {
          clearKeySaveTimers();
          void actions.clearMcpTokens();
          if (store.gatewayRunning()) pushRfbCredentials("", "");
          batch(() => {
            store.cloudProviderKeys.set({});
            store.searchApiKey.set("");
            pushAddress.set("");
            store.cloudConfig.set({ ...store.cloudConfig(), apiKey: "" });
            store.customRelayUrl.set("");
            store.gmailSession.set(null);
            store.remoteDevices.set([]);
            if (store.activeRemoteDeviceId() !== null) leaveComputer(store);
            store.activeRemoteDeviceId.set(null);
          });
        }}
        onCheckUpdates={() => {
          void checkAndDownloadOta({
            locale: store.locale(),
            desktop,
            quiet: false,
            isReplying: store.isGenerating,
            onNotice: showNotice,
          });
        }}
        onClose={() => store.drawerOpen.set(false)}
        onNotice={showNotice}
      />
    </If>
  );
}
