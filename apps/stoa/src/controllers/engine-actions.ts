import type { ShowNotice } from "../notice-duration";
import * as fs from "fs/promises";
import { batch, cleanup, Clipboard, effect } from "nsh";
import { Share } from "nsh-extra";
import { FileDialog } from "nsh/desktop";
import { isInsideHome } from "../cli-backend";
import { safeHomedir } from "../platform";
import { checkServerHealth, restoreKvSlot, saveKvSlot } from "../inference/client";
import { appServiceOf, CONNECTOR_CATALOG, type ConnectorCatalogEntry } from "../connectors";
import {
  discoverExternalGgufs,
  downloadModelResumable,
  EngineMissingError,
  EngineStoppedError,
  readGgufHeaderFromFile,
  scanCachedModels,
  startManagedEngine,
  stopManagedEngine,
  watchForCancel,
} from "../inference/engine";
import { explainDownloadError, explainStartError } from "../harness/error-help";
import { DiskFullError } from "../inference/model-file-download";
import {
  generateGatewayToken,
  getGatewayAuthToken,
  loadOrCreateCompanionSecrets,
  retireRelayRoom,
  revokeGatewayPeer,
  startLocalGateway,
  stopLocalGateway,
  type RemoteIncomingCommand,
} from "../gateway";
import { createGatewayRestarter } from "./gateway-restart";
import { SecretReadError } from "../gateway-credentials";
import { loadRfbCredentialsSecure } from "../keychain";
import { type I18nKey, tr } from "../i18n";
import { isThreadOnScreen, notifyUser, pushAppNotification } from "../notifications";
import { formatDisplayRemoteHost, saveCustomRelayUrl } from "../remote-client";
import { lastReply } from "../task-state";
import { McpClosedError } from "../mcp";
import {
  connectMcpRegistryEntry,
  disconnectRegistryServer,
  loadMcpRegistryEntries,
  mcpServerId,
  saveMcpRegistryEntries,
  type McpRegistryConnection,
  type McpRegistryEntry,
} from "../mcp-registry";
import {
  loadMcpCredentials,
  type McpCredentials,
  McpCredentialsUnreadableError,
  mcpTokenSource,
  saveMcpCredentials,
} from "../mcp-credentials";
import { runMcpOAuthFlow, tryReadLocalGhToken } from "../mcp-oauth";
import { connectChromeMcp, disconnectChromeMcp } from "../mcp-stdio";
import { createCustomModelSpec, type ModelSpec } from "../inference/models";
import { onJsRuntimeMissing } from "../platform";
import { PRESETS } from "../inference/presets";
import { inspectRuntimeDependencies, installRuntimeDependencies } from "../runtime-installer";
import { exportSessionToMarkdown, forkSessionAtMessage } from "../session-utils";
import { withLoadedMessages } from "../storage";
import { nextId, parsePort, type AppStore } from "../store/useAppStore";
import { inFolder } from "./session-actions";
import type { ImageAttachment, Session } from "../types";

const PAIRING_RETRY_MIN_MS = 60_000;
// Asking a locked keychain may show the system's unlock dialog, so not too often
const PAIRING_RETRY_MAX_MS = 30 * 60_000;

export interface EngineActionHooks {
  desktop: boolean;
  store: AppStore;
  showNotice: ShowNotice;
  onActivity: () => void;
  onSendPrompt: (text: string, images?: ImageAttachment[]) => void;
  onRemoteCommand?: (cmd: RemoteIncomingCommand) => void;
}

export function createEngineActions(hooks: EngineActionHooks, loadCredentials = loadMcpCredentials) {
  const { desktop, store, showNotice, onActivity, onSendPrompt } = hooks;

  // Phone access and every browser sign-in end up here when there is neither Bun nor Node
  onJsRuntimeMissing(() => {
    openNeededPrograms();
    return tr(store.locale(), "notices.missingJsRuntime");
  });

  function openNeededPrograms() {
    store.drawerTab.set("advanced");
    store.drawerOpen.set(true);
  }

  function notifyIfBackground(title: string, body: string, sessionId?: string) {
    const thread = store.sessions().find((s) => s.id === sessionId);
    notifyUser(store, {
      kind: "done",
      title,
      body,
      sessionId,
      failed: Boolean(lastReply(thread)?.error),
      onScreen: sessionId !== undefined && isThreadOnScreen(store, sessionId),
    });
  }

  function handleSelectPreset(presetId: string) {
    const p = PRESETS.find((item) => item.id === presetId);
    if (!p) return;
    batch(() => {
      store.activePresetId.set(p.id);
      store.enableThinking.set(p.enableThinking);
      store.reasoningEffort.set(p.enableThinking ? "high" : "none");
      store.cachePrompt.set(p.cachePrompt);
      store.maxTokens.set(p.maxTokens);
      store.temperature.set(p.temperature);
      store.systemPrompt.set(p.systemPrompt);
    });
    const PRESET_LABELS: Record<string, I18nKey> = {
      fast: "presets.fast",
      deep: "presets.deep",
      extract: "presets.extract",
      review: "presets.review",
    };
    const localizedName = PRESET_LABELS[p.id] ? tr(store.locale(), PRESET_LABELS[p.id]) : p.label;
    showNotice(`${store.t().agentPreset}: ${localizedName}`);
  }

  async function refreshWorkspaceFiles(dir: string) {
    if (!dir) {
      store.workspaceFiles.set([]);
      return;
    }
    try {
      const entries = await fs.readdir(dir);
      store.workspaceFiles.set(entries.filter((n) => !n.startsWith(".")).slice(0, 30));
    } catch {
      store.workspaceFiles.set([]);
    }
  }

  async function handleChooseWorkspaceDir() {
    if (!desktop) return;
    if (store.activeSession().workCopy) {
      showNotice(tr(store.locale(), "workCopy.folderFixed"), true);
      return;
    }
    try {
      const picked = await FileDialog.openFolder({ title: store.t().workspaceFolder });
      if (!picked) return;
      const home = safeHomedir();
      if (!home || !isInsideHome(picked, home)) {
        showNotice(tr(store.locale(), "notices.folderOutsideHome", { folder: picked }), true);
        return;
      }
      const activeId = store.activeSessionId();
      batch(() => {
        store.workspaceDir.set(picked);
        store.sessions.update((list) =>
          list.map((s) => (s.id === activeId ? inFolder(s, picked) : s)),
        );
        store.workspacePanelOpen.set(true);
      });
      await refreshWorkspaceFiles(picked);
      showNotice(`${store.t().workspaceFolder}: ${picked.split(/[/\\]/).pop() ?? picked}`);
    } catch {
      // cancelled
    }
  }

  async function refreshHealth() {
    store.status.set(await checkServerHealth(store.baseUrl()));
  }

  async function refreshModelsAndGgufs() {
    if (!desktop) return;
    // Scan external GGUFs once and reuse the listing inside scanCachedModels to avoid double disk walks.
    const external = await discoverExternalGgufs();
    const cached = await scanCachedModels(store.allModels(), external);
    batch(() => {
      store.cachedModels.set(cached);
      store.externalGgufs.set(external);
    });
  }

  async function handleImportLocalGgufPath(filePath: string) {
    try {
      const [st, header] = await Promise.all([
        fs.stat(filePath),
        readGgufHeaderFromFile(filePath).catch(() => null),
      ]);
      const base = createCustomModelSpec(filePath, st.size ?? 0);
      const spec: ModelSpec = header
        ? {
            ...base,
            isMoe: header.isMoe || base.isMoe,
            isUltraLowBit:
              (header.estimatedBpw !== undefined && header.estimatedBpw <= 2.75) ||
              base.isUltraLowBit,
            description: [
              base.description,
              header.architecture ? header.architecture : "",
              header.isMoe ? `MoE (${header.expertCount}E)` : "",
              header.contextLength ? `${Math.round(header.contextLength / 1024)}K ctx` : "",
            ]
              .filter(Boolean)
              .join(" · "),
          }
        : base;
      store.customModels.update((prev) => [spec, ...prev.filter((m) => m.id !== spec.id)]);
      await refreshModelsAndGgufs();
      showNotice(tr(store.locale(), "notices.ggufImported", { name: spec.name, size: spec.sizeLabel }));
    } catch (err) {
      showNotice(tr(store.locale(), "notices.ggufImportFailed", { error: err instanceof Error ? err.message : String(err) }), true);
    }
  }

  async function handleImportLocalGguf() {
    if (!desktop) return;
    try {
      const picked = await FileDialog.openFile({
        title: store.t().importGguf,
        filters: [{ name: "GGUF Models", extensions: ["gguf"] }],
      });
      if (picked) await handleImportLocalGgufPath(picked);
    } catch {
      // cancelled
    }
  }

  let modelStart: Promise<string | null> | null = null;
  let startingModelId = "";
  let modelStartCancelled = false;
  /** The model that could not start because the engine is not installed. */
  let waitingForEngine: ModelSpec | null = null;
  let startingInBackground = false;
  let modelDownloadInFlight = false;

  /** Starts a model. Resolves with what went wrong, or null once it answers. */
  function handleStartModel(model: ModelSpec, opts?: { background?: boolean }): Promise<string | null> {
    if (!desktop) {
      const msg = tr(store.locale(), "notices.desktopOnlyEngine");
      if (!opts?.background) showNotice(msg);
      return Promise.resolve(msg);
    }
    if (modelStart) {
      if (!opts?.background && startingModelId === model.id) {
        startingInBackground = false;
      }
      const busy = tr(store.locale(), "notices.modelStarting");
      if (!opts?.background) showNotice(busy);
      // Another model is on its way, and its success says nothing about this one
      return startingModelId === model.id ? modelStart : modelStart.then(() => busy);
    }
    startingModelId = model.id;
    startingInBackground = Boolean(opts?.background);
    modelStart = startModel(model).finally(() => {
      modelStart = null;
      startingInBackground = false;
    });
    return modelStart;
  }

  async function engineInstalled(): Promise<boolean> {
    if (store.engineBackend() === "mlx") return true;
    const deps = await inspectRuntimeDependencies().catch(() => []);
    return deps.find((d) => d.id === "llama-server")?.installed ?? true;
  }

  let engineInstall: ReturnType<typeof installRuntimeDependencies> | null = null;

  /** Installs a missing engine before gigabytes of model are downloaded for it. */
  async function prepareEngine(isCancelled: () => boolean): Promise<void> {
    if (!engineInstall && (await engineInstalled())) return;
    showNotice(tr(store.locale(), "notices.installingEngine"));
    engineInstall ??= installRuntimeDependencies(["llama-server"], (ev) =>
      store.engineLog.set([ev.phase, ev.detail].filter(Boolean).join(" · ")),
    ).finally(() => {
      engineInstall = null;
    });
    // The install itself cannot be stopped; the next download joins it
    let watch: ReturnType<typeof setInterval> | undefined;
    const cancelled = new Promise<{ failed: never[] }>((resolve) => {
      watch = setInterval(() => isCancelled() && resolve({ failed: [] }), 200);
    });
    const { failed } = await Promise.race([engineInstall, cancelled]).finally(() => clearInterval(watch));
    if (failed.length === 0 || isCancelled()) return;
    // The model is still useful: starting it opens the engine page again
    showNotice(tr(store.locale(), "notices.engineInstallFailed", { error: failed[0].error }), true);
  }

  async function startModel(model: ModelSpec): Promise<string | null> {
    modelStartCancelled = false;
    if (startingInBackground && !(await engineInstalled())) {
      if (modelStartCancelled) return tr(store.locale(), "notices.modelStartStopped");
      if (startingInBackground) return null;
    }
    if (modelStartCancelled) return tr(store.locale(), "notices.modelStartStopped");
    if (startingInBackground) {
      showNotice(tr(store.locale(), "notices.autoWarming", { model: model.name }));
    }
    waitingForEngine = null;
    store.busyModelId.set(model.id);
    const prevId = store.runningModelId();
    if (prevId && prevId !== model.id) {
      store.engineLog.set(`Saving KV slot for ${prevId}…`);
      await saveKvSlot(store.baseUrl(), `stoa-${prevId}.bin`).catch(() => undefined);
    }
    if (modelStartCancelled) {
      store.busyModelId.set(null);
      return tr(store.locale(), "notices.modelStartStopped");
    }
    store.engineLog.set(`Starting ${model.name}…`);
    try {
      await startManagedEngine({
        model,
        backend: store.engineBackend(),
        port: parsePort(store.baseUrl()),
        contextMode: store.contextMode(),
        specMode: store.specMode(),
        cpuMoeOffload: store.cpuMoeOffload(),
        ecoMode: store.ecoMode(),
        onLog: (line) => store.engineLog.set(line),
        onExit: () => {
          if (store.runningModelId() === model.id) store.runningModelId.set(null);
        },
      });
      if (modelStartCancelled) {
        stopManagedEngine();
        return tr(store.locale(), "notices.modelStartStopped");
      }
      store.runningModelId.set(model.id);
      store.lastModelId.set(model.id);
      onActivity();
      // Refresh UI badges off the critical path so the first prompt starts immediately
      void refreshHealth().catch(() => undefined);
      void refreshModelsAndGgufs().catch(() => undefined);
      if (modelStartCancelled || store.runningModelId() !== model.id) {
        return tr(store.locale(), "notices.modelStartStopped");
      }
      void restoreKvSlot(store.baseUrl(), `stoa-${model.id}.bin`).catch(() => undefined);
      return null;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      store.engineLog.set(error);
      if (modelStartCancelled) return tr(store.locale(), "notices.modelStartStopped");
      const usesExternalBackend =
        store.engineBackend() === "mlx" || model.preferredBackend === "fermion";
      if (!usesExternalBackend && (err instanceof EngineMissingError || !(await engineInstalled()))) {
        waitingForEngine = model;
        if (!startingInBackground) openNeededPrograms();
        const missing = tr(store.locale(), "notices.missingLlamaServer");
        if (!startingInBackground) showNotice(missing, true);
        return missing;
      }
      const failed = tr(store.locale(), "notices.modelStartFailed", {
        name: model.name,
        error: explainStartError(error, err instanceof EngineStoppedError, store.locale()),
      });
      showNotice(failed, true);
      return failed;
    } finally {
      store.busyModelId.set(null);
    }
  }

  /** Picks up the model that was waiting for the engine. */
  function handleEngineInstalled() {
    const model = waitingForEngine;
    waitingForEngine = null;
    if (model) void handleStartModel(model);
  }

  function handleStopEngine() {
    modelStartCancelled = true;
    stopManagedEngine();
    store.runningModelId.set(null);
    store.engineRssMb.set(null);
    store.engineLog.set("");
    void refreshHealth();
  }

  async function handleDownloadModel(model: ModelSpec) {
    if (modelDownloadInFlight) {
      showNotice(tr(store.locale(), "notices.modelDownloading"));
      return;
    }
    modelDownloadInFlight = true;
    const isCancelled = watchForCancel();
    store.downloadProgress.set({ modelId: model.id, percent: 0, detail: "" });
    try {
      await prepareEngine(isCancelled);
      if (isCancelled()) return;
      await downloadModelResumable(model, (line, prog) => {
        store.engineLog.set(line);
        if (prog) store.downloadProgress.set(prog);
      });
      await refreshModelsAndGgufs();
      showNotice(tr(store.locale(), "notices.modelDownloaded", { name: model.name }));
      notifyIfBackground(
        "Stoa",
        tr(store.locale(), "notices.modelDownloaded", { name: `${model.name} (${model.quant})` }),
      );
      if (model.mmproj && store.runningModelId() === model.id) {
        // It was started without the vision file that has just arrived, and reads it only at the start
        if (store.ownWork().runningIds.length === 0) void handleStartModel(model);
        else showNotice(tr(store.locale(), "notices.restartForVision", { name: model.name }));
      }
      // The first model is what the person is waiting to talk to
      if (store.routeTarget() === "local" && !store.runningModelId() && !modelStart) {
        void handleStartModel(model);
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      store.engineLog.set(error);
      // The model itself may have arrived before its vision file failed
      await refreshModelsAndGgufs().catch(() => undefined);
      if (error !== "Download cancelled") {
        const reason =
          err instanceof DiskFullError
            ? tr(store.locale(), "errors.noSpace", {
                needed: (err.neededBytes / 1e9).toFixed(1),
                free: (err.freeBytes / 1e9).toFixed(1),
              })
            : explainDownloadError(error, store.locale());
        const local = store.cachedModels()[model.id];
        const key = model.mmproj && local && !local.mmprojPath ? "notices.visionDownloadFailed" : "notices.modelDownloadFailed";
        showNotice(tr(store.locale(), key, { name: model.name, error: reason }), true);
      }
    } finally {
      modelDownloadInFlight = false;
      store.downloadProgress.set(null);
    }
  }

  // Starting, stopping and renewing credentials run one at a time: overlapping starts kill each other's process
  let gatewayQueue: Promise<unknown> = Promise.resolve();
  let gatewayBusy = false;
  function runGatewayTask<T>(task: () => Promise<T>): Promise<T> {
    const run = gatewayQueue.then(async () => {
      gatewayBusy = true;
      try {
        return await task();
      } finally {
        gatewayBusy = false;
      }
    });
    gatewayQueue = run.catch(() => undefined);
    return run;
  }

  async function runGatewayClick(task: () => Promise<void>): Promise<void> {
    if (gatewayBusy) showNotice(tr(store.locale(), "notices.gatewayBusy"), true);
    else await runGatewayTask(task);
  }

  let pairingRetry: ReturnType<typeof setTimeout> | null = null;
  let pairingRetryMs = PAIRING_RETRY_MIN_MS;
  function clearPairingRetry() {
    if (pairingRetry) {
      clearTimeout(pairingRetry);
      pairingRetry = null;
    }
    pairingRetryMs = PAIRING_RETRY_MIN_MS;
  }
  effect(() => cleanup(clearPairingRetry));
  /** The keychain may only be locked right now, with nobody at the computer to turn phone access on again. */
  function retryPairingLater() {
    if (pairingRetry) return;
    pairingRetry = setTimeout(async () => {
      pairingRetry = null;
      const isWaiting = () => store.gatewayRunning() && store.phoneAccess() && store.pairingUnreadable();
      if (!isWaiting()) return;
      try {
        await loadOrCreateCompanionSecrets();
      } catch {
        pairingRetryMs = Math.min(pairingRetryMs * 2, PAIRING_RETRY_MAX_MS);
        retryPairingLater();
        return;
      }
      pairingRetryMs = PAIRING_RETRY_MIN_MS;
      await runGatewayTask(async () => {
        if (!isWaiting()) return;
        const authToken = getGatewayAuthToken() ?? undefined;
        store.gatewayRunning.set(false);
        try {
          await startGatewayWithCurrentConfig(authToken);
        } catch (err) {
          gatewayRestarter.ended(authToken);
          throw err;
        }
      }).catch((err) => showNotice(err instanceof Error ? err.message : String(err), true));
    }, pairingRetryMs);
  }

  const gatewayRestarter = createGatewayRestarter({
    start: (authToken) =>
      runGatewayTask(async () => {
        if (!store.gatewayRunning()) await startGatewayWithCurrentConfig(authToken);
      }),
    onGiveUp: () => {
      const text = tr(store.locale(), "notices.gatewayLost");
      showNotice(text);
      notifyIfBackground("Stoa", text);
    },
  });
  effect(() => cleanup(() => gatewayRestarter.cancel()));

  async function startGatewayWithCurrentConfig(
    preserveAuthToken?: string,
    forceRotateCompanion = false,
  ): Promise<string> {
    const relayOrigin = store.customRelayUrl().trim() || undefined;
    let pairing: Awaited<ReturnType<typeof loadOrCreateCompanionSecrets>> | null = null;
    if (store.phoneAccess() || forceRotateCompanion) {
      try {
        pairing = await loadOrCreateCompanionSecrets(forceRotateCompanion);
        store.pairingUnreadable.set(false);
      } catch (err) {
        if (!(err instanceof SecretReadError)) throw err;
        // Programs on this computer need no pairing, so they keep their gateway. The user's choice stays on
        store.pairingUnreadable.set(true);
        showNotice(tr(store.locale(), "notices.pairingUnreadable"), true);
        retryPairingLater();
      }
    } else {
      store.pairingUnreadable.set(false);
    }
    const rfbCreds = await loadRfbCredentialsSecure().catch(() => ({ username: "", password: "" }));
    // The clients of this start keep working after a restart only with the same token
    const authToken = preserveAuthToken || generateGatewayToken();
    const url = await startLocalGateway({
      localUpstream: store.baseUrl(),
      cloudUpstream: store.cloudConfig().baseUrl,
      cloudApiKey: store.cloudConfig().apiKey,
      cloudModel: store.cloudConfig().model,
      authToken,
      companionToken: pairing?.companionToken,
      e2eeKey: pairing?.e2eeKey,
      relayRoomId: pairing?.relayRoomId,
      desktopSecret: pairing?.desktopSecret,
      onPhonePaired: (name) => showNotice(tr(store.locale(), "notices.phonePaired", { name })),
      phoneAccess: store.phoneAccess() && pairing !== null,
      phoneScreenControl: store.phoneScreenControl(),
      rfbUsername: rfbCreds.username,
      rfbPassword: rfbCreds.password,
      relayOrigin,
      onRemoteCommand: hooks.onRemoteCommand,
      onPeersChange: (peers) => store.connectedMobilePeers.set(peers),
      onExit: () => {
        const wasRunning = store.gatewayRunning();
        store.gatewayRunning.set(false);
        store.connectedMobilePeers.set([]);
        if (wasRunning) gatewayRestarter.ended(authToken);
      },
    });
    gatewayRestarter.started();
    store.gatewayRunning.set(true);
    if (forceRotateCompanion && !pairing?.saved) showNotice(tr(store.locale(), "notices.pairingNotSaved"), true);
    return url;
  }

  /** Phones share one credential, so only new credentials keep a removed phone out. The others must pair again. */
  async function handleRevokeMobilePeer(clientId: string) {
    revokeGatewayPeer(clientId);
    store.connectedMobilePeers.update((list) => list.filter((p) => p.id !== clientId));
    await runGatewayTask(async () => {
      // Leave the relay a moment to close that phone's socket before this room goes away
      await new Promise((r) => setTimeout(r, 300));
      await rotatePairing("settings.peerRevokedNotice");
    });
  }

  async function rotatePairing(doneNotice: I18nKey) {
    await retireRelayRoom(store.customRelayUrl());
    if (!store.gatewayRunning()) {
      // Stopped meanwhile: the old credentials must still not work after the next start
      const { saved } = await loadOrCreateCompanionSecrets(true);
      store.pairingUnreadable.set(false);
      showNotice(tr(store.locale(), saved ? doneNotice : "notices.pairingNotSaved"));
      return;
    }
    // Preserve developer API authToken so Cursor / Claude Code / MCP stay connected
    const existingAuthToken = getGatewayAuthToken() ?? undefined;
    stopLocalGateway();
    store.gatewayRunning.set(false);
    store.connectedMobilePeers.set([]);
    try {
      showNotice(tr(store.locale(), doneNotice));
      await startGatewayWithCurrentConfig(existingAuthToken, true);
    } catch (err) {
      gatewayRestarter.ended(existingAuthToken);
      showNotice(err instanceof Error ? err.message : String(err), true);
    }
  }

  /** Opens the gateway to phones or closes it again. API clients on this computer keep their token. */
  async function togglePhoneAccess() {
    clearPairingRetry();
    const plannedAuthToken = gatewayRestarter.cancel();
    const next = !(store.gatewayRunning() && store.phoneAccess() && !store.pairingUnreadable());
    const existingAuthToken = getGatewayAuthToken() ?? plannedAuthToken;
    store.phoneAccess.set(next);
    store.gatewayRunning.set(false);
    store.connectedMobilePeers.set([]);
    try {
      await startGatewayWithCurrentConfig(existingAuthToken);
      store.gatewayAutoStart.set(true);
      if (!store.pairingUnreadable()) {
        showNotice(tr(store.locale(), next ? "notices.phoneAccessOn" : "notices.phoneAccessOff"));
      }
    } catch (err) {
      store.phoneAccess.set(false);
      showNotice(err instanceof Error ? err.message : String(err), true);
    }
  }

  let gatewayStopArmedAt = 0;
  async function toggleGateway() {
    const plannedAuthToken = gatewayRestarter.cancel();
    if (store.gatewayRunning()) {
      if (store.phoneAccess() && !store.pairingUnreadable() && Date.now() - gatewayStopArmedAt > 4000) {
        gatewayStopArmedAt = Date.now();
        showNotice(tr(store.locale(), "notices.gatewayStopCutsPhones"));
        return;
      }
      gatewayStopArmedAt = 0;
      clearPairingRetry();
      stopLocalGateway();
      store.gatewayRunning.set(false);
      store.gatewayAutoStart.set(false);
      store.phoneAccess.set(false);
      store.connectedMobilePeers.set([]);
      showNotice(tr(store.locale(), "notices.gatewayStopped"));
      return;
    }
    try {
      const url = await startGatewayWithCurrentConfig(plannedAuthToken);
      store.gatewayAutoStart.set(true);
      showNotice(tr(store.locale(), "notices.gatewayOnline", { url }));
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err), true);
    }
  }

  async function handleSaveCustomRelayUrl(nextUrl: string) {
    const clean = nextUrl.trim();
    if (clean) {
      let valid = false;
      try {
        const parsed = new URL(clean);
        const isLoopback =
          parsed.hostname === "localhost" ||
          parsed.hostname === "127.0.0.1" ||
          parsed.hostname === "[::1]";
        valid = parsed.protocol === "https:" || (parsed.protocol === "http:" && isLoopback);
      } catch {
        valid = false;
      }
      if (!valid) {
        showNotice(tr(store.locale(), "remote.invalidRelayUrl"), true);
        return;
      }
    }
    await saveCustomRelayUrl(clean);
    store.customRelayUrl.set(clean);
    if (store.gatewayRunning() || gatewayBusy) {
      await runGatewayTask(async () => {
        if (!store.gatewayRunning()) return;
        const existingAuthToken = getGatewayAuthToken() ?? undefined;
        store.gatewayRunning.set(false);
        store.connectedMobilePeers.set([]);
        try {
          await startGatewayWithCurrentConfig(existingAuthToken);
          const info = formatDisplayRemoteHost(clean);
          showNotice(
            info.host
              ? tr(store.locale(), "remote.switchedRelay", { host: info.host })
              : tr(store.locale(), "remote.switchedLan"),
          );
        } catch (err) {
          gatewayRestarter.ended(existingAuthToken);
          showNotice(err instanceof Error ? err.message : String(err), true);
        }
      });
    } else {
      showNotice(
        clean
          ? tr(store.locale(), "remote.savedRelay")
          : tr(store.locale(), "remote.clearedRelay"),
      );
    }
  }

  /** Counts "clear all", which also applies to credentials that were being read meanwhile. */
  let credentialClears = 0;
  async function readCredentials(owner: Parameters<typeof loadCredentials>[0]): Promise<McpCredentials> {
    const clears = credentialClears;
    const saved = await loadCredentials(owner);
    return clears === credentialClears ? saved : {};
  }

  /** Listed apps are services like the user's own, so they connect side by side and again at every start. */
  async function handleConnectApp(appId: string) {
    const app = CONNECTOR_CATALOG.find((c) => c.id === appId);
    // A second click would open a second sign-in and drop the first
    if (!app || (!app.defaultMcpUrl && !app.defaultCommand) || connectingApps.has(appId)) return;
    connectingApps.add(appId);
    try {
      await connectApp(app);
    } finally {
      connectingApps.delete(appId);
    }
  }

  const connectingApps = new Set<string>();
  async function connectApp(app: ConnectorCatalogEntry) {
    const services = store.mcpRegistryEntries();
    const existing = appServiceOf(app, services);
    const name = services.some((e) => e.name === app.name) ? `${app.name} (${app.id})` : app.name;
    const isStdio = app.kind === "mcp-stdio" && Boolean(app.defaultCommand);
    const entry: McpRegistryEntry = existing
      ? { ...existing, enabled: true }
      : isStdio
        ? {
            id: mcpServerId(name),
            name,
            transport: "stdio",
            command: app.defaultCommand,
            args: app.defaultArgs,
            enabled: true,
          }
        : { id: mcpServerId(name), name, transport: "http", url: app.defaultMcpUrl, enabled: true };
    batch(() => {
      store.mcpRegistryEntries.set([...services.filter((e) => e !== existing), entry]);
      // Without a connection the app shows as being connected
      store.mcpRegistryConns.update((list) => list.filter((c) => c.id !== entry.id));
    });
    const { conn, kept } = await connectMcpEntry(entry, true);
    if (!isInUse(entry)) return;
    showEntryConnection(entry, conn, kept);
    // One that never worked is not tried again at every start
    if (!existing && conn.status === "error") {
      disconnectRegistryServer(entry.id);
      store.mcpRegistryEntries.update((list) => list.filter((e) => e !== entry));
      store.mcpRegistryConns.update((list) => list.filter((c) => c.id !== entry.id));
      // The sign-in may have worked, and nothing would list its token any more
      await saveMcpCredentials(entry, {});
      return;
    }
    await saveServices();
  }

  /** What an app was signed in with; earlier versions saved that under its address. */
  async function readAppCredentials(entry: McpRegistryEntry, signIn: boolean): Promise<McpCredentials> {
    const clears = credentialClears;
    const own = await readCredentials(entry);
    const app = CONNECTOR_CATALOG.find((c) => c.defaultMcpUrl !== undefined && c.defaultMcpUrl === entry.url);
    if (!app || own.accessToken || hasOwnSignIn(entry) || clears !== credentialClears) return own;
    const earlier = await readCredentials(earlierOwner(entry));
    if (earlier.accessToken || app.cliTokenFallback !== "gh") return earlier;
    const accessToken = await tryReadLocalGhToken();
    if (accessToken && signIn) showNotice(tr(store.locale(), "connectors.githubGhReused"));
    return accessToken ? { accessToken } : own;
  }

  /** Whoever wrote the service into mcp.json gave it an account, which no other may take the place of. */
  const hasOwnSignIn = ({ headers = {} }: McpRegistryEntry) =>
    Object.keys(headers).some((name) => name.toLowerCase() === "authorization");

  const earlierOwner = ({ url = "" }: { url?: string }) => ({ name: url, url });

  function describeMcpError(err: unknown): string {
    if (err instanceof McpCredentialsUnreadableError) {
      return tr(store.locale(), "notices.mcpCredentialsUnreadable");
    }
    return err instanceof Error ? err.message : String(err);
  }

  function showConnected(conn: { name?: string; serverName?: string; tools: unknown[] }, kept = true) {
    const name = conn.name ?? conn.serverName ?? "MCP";
    showNotice(
      kept
        ? tr(store.locale(), "notices.mcpConnected", { name, count: conn.tools.length })
        : tr(store.locale(), "notices.mcpTokenNotKept", { name }),
    );
  }

  async function handleToggleChromeMcp() {
    if (store.chromeMcpConn()) {
      disconnectChromeMcp();
      store.chromeMcpConn.set(null);
      store.chromeMcpAutoConnect.set(false);
      showNotice(tr(store.locale(), "notices.chromeDisconnected"));
      return;
    }
    showNotice(tr(store.locale(), "notices.chromeConnecting"));
    try {
      const conn = await connectChromeMcp(() => store.chromeMcpConn.set(null));
      store.chromeMcpConn.set(conn);
      store.chromeMcpAutoConnect.set(true);
      showNotice(tr(store.locale(), "notices.chromeConnected", { count: conn.tools.length }));
    } catch (err) {
      showNotice(tr(store.locale(), "notices.mcpError", { name: "Chrome", error: err instanceof Error ? err.message : String(err) }), true);
    }
  }

  async function handleExportSession(sessionId?: string) {
    const target = sessionId
      ? store.sessions().find((s) => s.id === sessionId) ?? store.activeSession()
      : store.activeSession();
    try {
      const [loaded] = await withLoadedMessages([target]);
      const md = exportSessionToMarkdown(loaded);
      if (!desktop && (await Share.available().catch(() => false))) {
        try {
          await Share.show({ title: loaded.title || "Stoa", text: md });
          return;
        } catch {
          // Dismissed share sheet or transient OS error — fall back to clipboard copy
        }
      }
      await Clipboard.writeText(md);
      showNotice(tr(store.locale(), "notices.exportedMarkdown"));
    } catch {
      showNotice(tr(store.locale(), "notices.threadReadFailed"), true);
    }
  }

  function handleEditAndBranch(msgId: string, editedContent?: string) {
    const res = forkSessionAtMessage(
      store.activeSession(),
      msgId,
      nextId("session"),
      tr(store.locale(), "chatExtra.branchSuffix"),
    );
    if (!res) return;
    const forked: Session = { ...res.forked, updatedAt: Date.now() };
    store.attachedDocs.set(store.attachedDocs(), forked.id);
    store.sessions.set([forked, ...store.sessions()]);
    store.activeSessionId.set(forked.id);
    const isWorkLeft = forked.messages.some((m) => m.filesElsewhere === "original");
    if (editedContent !== undefined) {
      showNotice(tr(store.locale(), isWorkLeft ? "workCopy.forkedWithout" : "notices.branchedEdited"));
      onSendPrompt(editedContent, res.images.length > 0 ? res.images : undefined);
    } else {
      store.draft.set(res.draftText);
      if (res.images.length > 0) store.pendingImages.set(res.images, forked.id);
      showNotice(tr(store.locale(), isWorkLeft ? "workCopy.forkedWithout" : "notices.branchedTurn"));
    }
  }

  /** Connects with the given or saved credentials; `signIn` lets a refusal open the browser to get new ones. */
  async function connectMcpEntry(
    entry: McpRegistryEntry,
    signIn: boolean,
    given?: McpCredentials,
  ): Promise<{ conn: McpRegistryConnection; kept: boolean }> {
    const failed = (err: unknown): McpRegistryConnection => ({
      id: entry.id,
      name: entry.name,
      transport: entry.transport,
      url: entry.url,
      tools: [],
      leftOutTools: 0,
      status: "error",
      error: describeMcpError(err),
    });
    const connect = (value: McpCredentials) =>
      connectMcpRegistryEntry(
        { ...entry, env: { ...entry.env, ...value.env } },
        mcpTokenSource(entry, value),
      );
    try {
      const credentials = given ?? (await readAppCredentials(entry, signIn));
      // Connecting now would take the place of a newer service with this id
      if (!isInUse(entry)) return { conn: failed(new McpClosedError()), kept: true };
      const conn = await connect(credentials);
      const wantsSignIn = signIn && entry.transport === "http" && /\b40[13]\b/.test(conn.error ?? "");
      if (!wantsSignIn || !entry.url) return { conn, kept: true };
      const oauth = await runMcpOAuthFlow(entry.url, showNotice);
      if (!isInUse(entry)) return { conn, kept: true };
      const kept = await saveMcpCredentials(entry, oauth);
      return { conn: await connect(oauth), kept };
    } catch (err) {
      return { conn: failed(err), kept: true };
    }
  }

  /** The user may turn off, replace or remove a service while it is being connected. */
  function isInUse(entry: McpRegistryEntry): boolean {
    return entry.enabled && store.mcpRegistryEntries().includes(entry);
  }

  function takeEntryConnection(entry: McpRegistryEntry, conn: McpRegistryConnection): boolean {
    if (!isInUse(entry)) {
      const isReplaced = store.mcpRegistryEntries().some((e) => e.id === entry.id && e.enabled);
      if (!isReplaced) disconnectRegistryServer(entry.id);
      return false;
    }
    store.mcpRegistryConns.update((list) => [...list.filter((c) => c.id !== entry.id), conn]);
    return true;
  }

  function showEntryConnection(entry: McpRegistryEntry, conn: McpRegistryConnection, kept: boolean) {
    if (!takeEntryConnection(entry, conn)) return;
    if (conn.status === "connected") showConnected(conn, kept);
    else showNotice(tr(store.locale(), "notices.mcpError", { name: entry.name, error: conn.error ?? "" }), true);
  }

  async function clearMcpTokens() {
    credentialClears++;
    const apps = CONNECTOR_CATALOG.filter((c) => c.defaultMcpUrl);
    const owners = [
      ...apps.map((c) => earlierOwner({ url: c.defaultMcpUrl })),
      ...store.mcpRegistryEntries(),
    ];
    // Connections, also those being opened, hold their token in memory and could save a renewed one
    for (const entry of store.mcpRegistryEntries()) {
      if (entry.transport === "http") disconnectRegistryServer(entry.id);
    }
    batch(() => {
      store.mcpRegistryConns.update((list) => list.filter((c) => c.transport !== "http"));
      // Left on, an app could sign itself in again at the next start, with what the GitHub CLI has
      const signedIn = new Set(apps.map((app) => appServiceOf(app, store.mcpRegistryEntries())));
      store.mcpRegistryEntries.update((list) =>
        list.map((e) => (signedIn.has(e) && !hasOwnSignIn(e) ? { ...e, enabled: false } : e)),
      );
    });
    await Promise.all(owners.map((owner) => saveMcpCredentials(owner, {})));
    await saveServices();
    // An account written into mcp.json was not cleared, so its service goes on
    for (const entry of store.mcpRegistryEntries()) {
      if (entry.transport !== "http" || !entry.enabled || !hasOwnSignIn(entry)) continue;
      void connectMcpEntry(entry, false).then(({ conn }) => takeEntryConnection(entry, conn));
    }
  }

  /** Stays in the list of notifications, as the notices of the services that connect next take its place. */
  function showServiceListProblem(text: string) {
    showNotice(text, true);
    pushAppNotification({ category: "error", title: text });
  }

  /** Saves the list as it is by now: another service may have changed meanwhile. */
  async function saveServices(): Promise<boolean> {
    try {
      await saveMcpRegistryEntries(store.mcpRegistryEntries());
      return true;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      showServiceListProblem(tr(store.locale(), "notices.mcpListNotSaved", { error }));
      return false;
    }
  }

  async function handleLoadMcpRegistry() {
    const { entries, unreadable } = await loadMcpRegistryEntries();
    if (unreadable) {
      showServiceListProblem(tr(store.locale(), "notices.mcpListUnreadable", { path: unreadable }));
    }
    store.mcpRegistryEntries.set(entries);
    // Each on its own: a first start may download the server for a minute
    await Promise.all(
      entries
        .filter((e) => e.enabled)
        .map(async (e) => takeEntryConnection(e, (await connectMcpEntry(e, false)).conn)),
    );
  }

  /** Adds a service typed in the app, whose token and variables are secrets. */
  async function handleAddMcpRegistryEntry({ authToken, env, ...entry }: McpRegistryEntry) {
    const typed: McpCredentials = { accessToken: authToken, env };
    // A service of this name is replaced
    disconnectRegistryServer(entry.id);
    // Empty credentials also clear the ones left by an earlier service of this name
    const saving = saveMcpCredentials(entry, typed);
    store.mcpRegistryEntries.update((list) => [...list.filter((e) => e.name !== entry.name), entry]);
    const typedKept = await saving;
    await saveServices();
    if (entry.enabled) {
      showNotice(tr(store.locale(), "notices.mcpConnecting", { name: entry.name }));
      const { conn, kept } = await connectMcpEntry(entry, !authToken, typed);
      showEntryConnection(entry, conn, kept && (typedKept || !(authToken || env)));
    }
  }

  async function handleToggleMcpRegistryEntry(id: string) {
    const current = store.mcpRegistryEntries().find((e) => e.id === id);
    if (!current) return;
    const updated: McpRegistryEntry = { ...current, enabled: !current.enabled };
    const next = store.mcpRegistryEntries().map((e) => (e.id === id ? updated : e));
    store.mcpRegistryEntries.set(next);
    const isSaved = await saveServices();
    if (!updated.enabled) {
      disconnectRegistryServer(id);
      store.mcpRegistryConns.update((list) => list.filter((c) => c.id !== id));
      if (isSaved) showNotice(tr(store.locale(), "notices.mcpDisabled", { name: updated.name }));
    } else {
      const { conn, kept } = await connectMcpEntry(updated, true);
      showEntryConnection(updated, conn, kept);
    }
  }

  async function handleRemoveMcpRegistryEntry(id: string) {
    disconnectRegistryServer(id);
    const removed = store.mcpRegistryEntries().find((e) => e.id === id);
    store.mcpRegistryEntries.update((list) => list.filter((e) => e.id !== id));
    store.mcpRegistryConns.update((list) => list.filter((c) => c.id !== id));
    if (removed) await saveMcpCredentials(removed, {});
    if (removed?.url) await saveMcpCredentials(earlierOwner(removed), {});
    if (await saveServices()) showNotice(tr(store.locale(), "notices.mcpRemoved"));
  }

  function handleAddHfModel(spec: ModelSpec) {
    if (!store.allModels().some((m) => m.id === spec.id)) {
      store.customModels.update((list) => [spec, ...list]);
    }
    void handleDownloadModel(spec);
  }

  return {
    notifyIfBackground,
    handleSelectPreset,
    refreshWorkspaceFiles,
    handleChooseWorkspaceDir,
    refreshHealth,
    refreshModelsAndGgufs,
    handleImportLocalGgufPath,
    handleImportLocalGguf,
    handleStartModel,
    handleStopEngine,
    handleEngineInstalled,
    handleDownloadModel,
    autoStartGateway: () =>
      runGatewayTask(async () => {
        try {
          await startGatewayWithCurrentConfig();
        } catch (err) {
          // Retry transient boot failures (e.g. port 11435 still closing after an OTA restart or busy CPU)
          if (store.gatewayAutoStart() && !store.gatewayRunning()) {
            gatewayRestarter.ended(undefined);
          }
          throw err;
        }
      }),
    // A click while the gateway is changing is not queued: it would undo what is just happening
    handleToggleGateway: () => runGatewayClick(toggleGateway),
    handleTogglePhoneAccess: () => runGatewayClick(togglePhoneAccess),
    handleRevokeMobilePeer,
    handleResetPairingCode: () => runGatewayTask(() => rotatePairing("settings.pairingResetNotice")),
    handleSaveCustomRelayUrl,
    handleConnectApp,
    clearMcpTokens,
    handleLoadMcpRegistry,
    handleAddMcpRegistryEntry,
    handleToggleMcpRegistryEntry,
    handleRemoveMcpRegistryEntry,
    handleAddHfModel,
    handleToggleChromeMcp,
    handleExportSession,
    handleEditAndBranch,
  };
}
