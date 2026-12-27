import * as fs from "fs/promises";
import { batch, Clipboard } from "nsh";
import { FileDialog } from "nsh/desktop";
import { checkServerHealth, restoreKvSlot, saveKvSlot } from "../client";
import {
  discoverExternalGgufs,
  downloadModelResumable,
  EngineMissingError,
  scanCachedModels,
  startManagedEngine,
  stopManagedEngine,
} from "../engine";
import {
  getGatewayAuthToken,
  loadOrCreateCompanionSecrets,
  retireRelayRoom,
  revokeGatewayPeer,
  startLocalGateway,
  stopLocalGateway,
  type RemoteIncomingCommand,
} from "../gateway";
import { SecretReadError } from "../gateway-credentials";
import { type I18nKey, tr } from "../i18n";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "../keychain";
import { isThreadOnScreen, notifyUser } from "../notifications";
import { formatDisplayRemoteHost, saveCustomRelayUrl } from "../remote-client";
import { connectMcpServer } from "../mcp";
import {
  connectMcpRegistryEntry,
  disconnectRegistryStdio,
  loadMcpRegistryEntries,
  saveMcpRegistryEntries,
  type McpRegistryEntry,
} from "../mcp-registry";
import { sha256Hex } from "../gateway-credentials";
import { runMcpOAuthFlow, tryReadLocalGhToken } from "../mcp-oauth";
import { connectChromeMcp, disconnectChromeMcp } from "../mcp-stdio";
import { createCustomModelSpec, type ModelSpec } from "../models";
import { PRESETS } from "../presets";
import { inspectRuntimeDependencies, installRuntimeDependencies } from "../runtime-installer";
import { exportSessionToMarkdown, forkSessionAtMessage } from "../session-utils";
import { withLoadedMessages } from "../storage";
import { nextId, parsePort, type AppStore } from "../store/useAppStore";
import type { Session } from "../types";

const GITHUB_TOKEN_SLOT = "mcp-github";
/** The name is what mcp.json keeps; the id is rebuilt from it at every start. */
const mcpTokenSlot = async (entry: McpRegistryEntry) =>
  `mcp-server-${(await sha256Hex(entry.name)).slice(0, 32)}`;

async function saveMcpToken(entry: McpRegistryEntry, token: string): Promise<boolean> {
  if (entry.transport !== "http") return true;
  return saveCloudApiKeySecure(token ? `${entry.url} ${token}` : "", await mcpTokenSlot(entry));
}

/** mcp.json can be edited by hand, so a token only goes to the address it was saved for. */
async function loadMcpToken(entry: McpRegistryEntry): Promise<string> {
  const [url, token] = (await loadCloudApiKeySecure(await mcpTokenSlot(entry))).split(" ");
  return url === entry.url ? (token ?? "") : "";
}

const PAIRING_RETRY_MIN_MS = 60_000;
// Asking a locked keychain may show the system's unlock dialog, so not too often
const PAIRING_RETRY_MAX_MS = 30 * 60_000;

export interface EngineActionHooks {
  desktop: boolean;
  store: AppStore;
  showNotice: (msg: string) => void;
  onActivity: () => void;
  onSendPrompt: (text: string) => void;
  onRemoteCommand?: (cmd: RemoteIncomingCommand) => void;
}

export function createEngineActions(hooks: EngineActionHooks) {
  const { desktop, store, showNotice, onActivity, onSendPrompt } = hooks;

  function notifyIfBackground(title: string, body: string, sessionId?: string) {
    const thread = store.sessions().find((s) => s.id === sessionId);
    notifyUser(store, {
      kind: "done",
      title,
      body,
      sessionId,
      failed: Boolean(thread?.messages.at(-1)?.error),
      onScreen: sessionId !== undefined && isThreadOnScreen(store, sessionId),
    });
  }

  function handleSelectPreset(presetId: string) {
    const p = PRESETS.find((item) => item.id === presetId);
    if (!p) return;
    batch(() => {
      store.activePresetId.set(p.id);
      store.enableThinking.set(p.enableThinking);
      store.cachePrompt.set(p.cachePrompt);
      store.maxTokens.set(p.maxTokens);
      store.temperature.set(p.temperature);
      store.systemPrompt.set(p.systemPrompt);
    });
    showNotice(`${store.t().agentPreset}: ${p.label}`);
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
    try {
      const picked = await FileDialog.openFolder({ title: store.t().workspaceFolder });
      if (!picked) return;
      store.workspaceDir.set(picked);
      const activeId = store.activeSessionId();
      store.sessions.update((list) =>
        list.map((s) => (s.id === activeId ? { ...s, workspaceDir: picked } : s)),
      );
      store.workspacePanelOpen.set(true);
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
    const [cached, external] = await Promise.all([
      scanCachedModels(store.allModels()),
      discoverExternalGgufs(),
    ]);
    store.cachedModels.set(cached);
    store.externalGgufs.set(external);
  }

  async function handleImportLocalGgufPath(filePath: string) {
    try {
      const st = await fs.stat(filePath);
      const spec = createCustomModelSpec(filePath, st.size ?? 0);
      store.customModels.update((prev) => [spec, ...prev.filter((m) => m.id !== spec.id)]);
      await refreshModelsAndGgufs();
      showNotice(tr(store.locale(), "notices.ggufImported", { name: spec.name, size: spec.sizeLabel }));
    } catch (err) {
      showNotice(tr(store.locale(), "notices.ggufImportFailed", { error: err instanceof Error ? err.message : String(err) }));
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
  let modelDownloadInFlight = false;

  /** Starts a model. Resolves with what went wrong, or null once it answers. */
  function handleStartModel(model: ModelSpec): Promise<string | null> {
    if (!desktop) {
      const msg = tr(store.locale(), "notices.desktopOnlyEngine");
      showNotice(msg);
      return Promise.resolve(msg);
    }
    if (modelStart) {
      const busy = tr(store.locale(), "notices.modelStarting");
      showNotice(busy);
      // Another model is on its way, and its success says nothing about this one
      return startingModelId === model.id ? modelStart : modelStart.then(() => busy);
    }
    startingModelId = model.id;
    modelStart = startModel(model).finally(() => {
      modelStart = null;
    });
    return modelStart;
  }

  async function engineInstalled(): Promise<boolean> {
    if (store.engineBackend() === "mlx") return true;
    const deps = await inspectRuntimeDependencies().catch(() => []);
    return deps.find((d) => d.id === "llama-server")?.installed ?? true;
  }

  /** Installs a missing engine before gigabytes of model are downloaded for it. */
  async function prepareEngine(): Promise<void> {
    if (await engineInstalled()) return;
    showNotice(tr(store.locale(), "notices.installingEngine"));
    const { failed } = await installRuntimeDependencies(["llama-server"], (ev) =>
      store.engineLog.set([ev.phase, ev.detail].filter(Boolean).join(" · ")),
    );
    if (failed.length === 0) return;
    // The model is still useful: starting it opens the engine page again
    showNotice(tr(store.locale(), "notices.engineInstallFailed", { error: failed[0].error }));
  }

  async function startModel(model: ModelSpec): Promise<string | null> {
    modelStartCancelled = false;
    waitingForEngine = null;
    store.busyModelId.set(model.id);
    const prevId = store.runningModelId();
    if (prevId && prevId !== model.id) {
      store.engineLog.set(`Saving KV slot for ${prevId}…`);
      await saveKvSlot(store.baseUrl(), `stoa-${prevId}.bin`).catch(() => undefined);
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
      store.runningModelId.set(model.id);
      store.lastModelId.set(model.id);
      onActivity();
      await refreshHealth();
      await refreshModelsAndGgufs();
      void restoreKvSlot(store.baseUrl(), `stoa-${model.id}.bin`).catch(() => undefined);
      return null;
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      store.engineLog.set(error);
      if (modelStartCancelled) return tr(store.locale(), "notices.modelStartStopped");
      const usesMlx = store.engineBackend() === "mlx";
      if (!usesMlx && (err instanceof EngineMissingError || !(await engineInstalled()))) {
        waitingForEngine = model;
        store.drawerTab.set("advanced");
        store.drawerOpen.set(true);
        const missing = tr(store.locale(), "notices.missingLlamaServer");
        showNotice(missing);
        return missing;
      }
      const failed = tr(store.locale(), "notices.modelStartFailed", { name: model.name, error });
      showNotice(failed);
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
    try {
      await prepareEngine();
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
      // The first model is what the person is waiting to talk to
      if (store.routeTarget() === "local" && !store.runningModelId() && !modelStart) {
        void handleStartModel(model);
      }
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      store.engineLog.set(error);
      if (!/cancel|abort/i.test(error)) {
        showNotice(tr(store.locale(), "notices.modelDownloadFailed", { name: model.name, error }));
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
    if (gatewayBusy) showNotice(tr(store.locale(), "notices.gatewayBusy"));
    else await runGatewayTask(task);
  }

  let pairingRetry: ReturnType<typeof setTimeout> | null = null;
  let pairingRetryMs = PAIRING_RETRY_MIN_MS;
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
        if (isWaiting()) await startGatewayWithCurrentConfig(getGatewayAuthToken() ?? undefined);
      }).catch((err) => showNotice(err instanceof Error ? err.message : String(err)));
    }, pairingRetryMs);
  }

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
        showNotice(tr(store.locale(), "notices.pairingUnreadable"));
        retryPairingLater();
      }
    } else {
      store.pairingUnreadable.set(false);
    }
    const url = await startLocalGateway({
      localUpstream: store.baseUrl(),
      cloudUpstream: store.cloudConfig().baseUrl,
      cloudApiKey: store.cloudConfig().apiKey,
      cloudModel: store.cloudConfig().model,
      authToken: preserveAuthToken || undefined,
      companionToken: pairing?.companionToken,
      e2eeKey: pairing?.e2eeKey,
      relayRoomId: pairing?.relayRoomId,
      desktopSecret: pairing?.desktopSecret,
      onPhonePaired: (name) => showNotice(tr(store.locale(), "notices.phonePaired", { name })),
      phoneAccess: store.phoneAccess() && pairing !== null,
      relayOrigin,
      onRemoteCommand: hooks.onRemoteCommand,
      onPeersChange: (peers) => store.connectedMobilePeers.set(peers),
      onExit: () => {
        store.gatewayRunning.set(false);
        store.connectedMobilePeers.set([]);
      },
    });
    store.gatewayRunning.set(true);
    if (forceRotateCompanion && !pairing?.saved) showNotice(tr(store.locale(), "notices.pairingNotSaved"));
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
      showNotice(err instanceof Error ? err.message : String(err));
    }
  }

  /** Opens the gateway to phones or closes it again. API clients on this computer keep their token. */
  async function togglePhoneAccess() {
    const next = !(store.gatewayRunning() && store.phoneAccess() && !store.pairingUnreadable());
    const existingAuthToken = getGatewayAuthToken() ?? undefined;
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
      showNotice(err instanceof Error ? err.message : String(err));
    }
  }

  let gatewayStopArmedAt = 0;
  async function toggleGateway() {
    if (store.gatewayRunning()) {
      if (store.phoneAccess() && !store.pairingUnreadable() && Date.now() - gatewayStopArmedAt > 4000) {
        gatewayStopArmedAt = Date.now();
        showNotice(tr(store.locale(), "notices.gatewayStopCutsPhones"));
        return;
      }
      gatewayStopArmedAt = 0;
      stopLocalGateway();
      store.gatewayRunning.set(false);
      store.gatewayAutoStart.set(false);
      store.phoneAccess.set(false);
      store.connectedMobilePeers.set([]);
      showNotice(tr(store.locale(), "notices.gatewayStopped"));
      return;
    }
    try {
      const url = await startGatewayWithCurrentConfig();
      store.gatewayAutoStart.set(true);
      showNotice(tr(store.locale(), "notices.gatewayOnline", { url }));
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleSaveCustomRelayUrl(nextUrl: string) {
    const clean = nextUrl.trim();
    if (clean && !clean.startsWith("https://") && !clean.startsWith("http://")) {
      showNotice(tr(store.locale(), "remote.invalidRelayUrl"));
      return;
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
          showNotice(err instanceof Error ? err.message : String(err));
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

  async function handleConnectMcp(url: string) {
    store.mcpUrl.set(url);
    const isGithub = url.toLowerCase().includes("github");
    let token = "";

    try {
      if (isGithub) {
        token = (await loadCloudApiKeySecure(GITHUB_TOKEN_SLOT)).trim();
        if (!token) {
          const ghTok = await tryReadLocalGhToken();
          if (ghTok) {
            token = ghTok;
            showNotice(tr(store.locale(), "connectors.githubGhReused"));
          }
        }
      }

      try {
        const conn = await connectMcpServer(url, token || undefined);
        store.mcpConn.set(conn);
        showNotice(tr(store.locale(), "notices.mcpConnected", { name: conn.serverName, count: conn.tools.length }));
        return;
      } catch (firstErr) {
        const errText = firstErr instanceof Error ? firstErr.message : String(firstErr);
        const needsOAuth = !token && (errText.includes("401") || errText.includes("403") || isGithub);
        if (!needsOAuth) throw firstErr;

        // Standard MCP OAuth 2.1 + PKCE browser sign-in
        const oauth = await runMcpOAuthFlow(url, (status) => showNotice(status));
        if (isGithub) await saveCloudApiKeySecure(oauth.accessToken, GITHUB_TOKEN_SLOT);
        const conn = await connectMcpServer(url, oauth.accessToken);
        store.mcpConn.set(conn);
        showNotice(tr(store.locale(), "notices.mcpConnected", { name: conn.serverName, count: conn.tools.length }));
      }
    } catch (err) {
      showNotice(tr(store.locale(), "notices.mcpError", { name: "MCP", error: err instanceof Error ? err.message : String(err) }));
    }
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
      showNotice(tr(store.locale(), "notices.mcpError", { name: "Chrome", error: err instanceof Error ? err.message : String(err) }));
    }
  }

  async function handleExportSession(sessionId?: string) {
    const target = sessionId
      ? store.sessions().find((s) => s.id === sessionId) ?? store.activeSession()
      : store.activeSession();
    try {
      const [loaded] = await withLoadedMessages([target]);
      await Clipboard.writeText(exportSessionToMarkdown(loaded));
      showNotice(tr(store.locale(), "notices.exportedMarkdown"));
    } catch {
      showNotice(tr(store.locale(), "notices.threadReadFailed"));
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
    if (editedContent !== undefined) {
      showNotice(tr(store.locale(), "notices.branchedEdited"));
      onSendPrompt(editedContent);
    } else {
      store.draft.set(res.draftText);
      showNotice(tr(store.locale(), "notices.branchedTurn"));
    }
  }

  /** Connects with the typed or saved token; `signIn` lets a refusal open the browser to get a new one. */
  async function connectMcpEntry(entry: McpRegistryEntry, signIn: boolean, typedToken?: string) {
    if (entry.transport !== "http" || !entry.url) return connectMcpRegistryEntry(entry);
    const token = typedToken || (await loadMcpToken(entry));
    const conn = await connectMcpRegistryEntry({ ...entry, authToken: token || undefined });
    if (!signIn || conn.status === "connected" || !/\b40[13]\b/.test(conn.error ?? "")) return conn;
    try {
      const { accessToken } = await runMcpOAuthFlow(entry.url, showNotice);
      await saveMcpToken(entry, accessToken);
      return await connectMcpRegistryEntry({ ...entry, authToken: accessToken });
    } catch (err) {
      return { ...conn, error: err instanceof Error ? err.message : String(err) };
    }
  }

  async function clearMcpTokens() {
    await saveCloudApiKeySecure("", GITHUB_TOKEN_SLOT);
    await Promise.all(store.mcpRegistryEntries().map((entry) => saveMcpToken(entry, "")));
    // Open connections hold their token in memory
    batch(() => {
      store.mcpConn.set(null);
      store.mcpRegistryConns.update((list) => list.filter((c) => c.transport !== "http"));
    });
  }

  async function handleLoadMcpRegistry() {
    const entries = await loadMcpRegistryEntries();
    store.mcpRegistryEntries.set(entries);
    const enabled = entries.filter((e) => e.enabled);
    if (enabled.length === 0) return;
    const conns = await Promise.all(enabled.map((e) => connectMcpEntry(e, false)));
    store.mcpRegistryConns.set(conns);
  }

  async function handleAddMcpRegistryEntry({ authToken, ...entry }: McpRegistryEntry) {
    // An empty token also clears the one left by an earlier service of this name
    const kept = await saveMcpToken(entry, authToken ?? "");
    const next = [...store.mcpRegistryEntries().filter((e) => e.id !== entry.id), entry];
    store.mcpRegistryEntries.set(next);
    await saveMcpRegistryEntries(next);
    if (entry.enabled) {
      showNotice(tr(store.locale(), "notices.mcpConnecting", { name: entry.name }));
      const conn = await connectMcpEntry(entry, !authToken, authToken);
      store.mcpRegistryConns.update((list) => [...list.filter((c) => c.id !== entry.id), conn]);
      if (conn.status === "connected") {
        showNotice(
          authToken && !kept
            ? tr(store.locale(), "notices.mcpTokenNotKept", { name: conn.name })
            : tr(store.locale(), "notices.mcpConnected", { name: conn.name, count: conn.tools.length }),
        );
      } else {
        showNotice(tr(store.locale(), "notices.mcpError", { name: entry.name, error: conn.error ?? "" }));
      }
    }
  }

  async function handleToggleMcpRegistryEntry(id: string) {
    const current = store.mcpRegistryEntries().find((e) => e.id === id);
    if (!current) return;
    const updated: McpRegistryEntry = { ...current, enabled: !current.enabled };
    const next = store.mcpRegistryEntries().map((e) => (e.id === id ? updated : e));
    store.mcpRegistryEntries.set(next);
    await saveMcpRegistryEntries(next);
    if (!updated.enabled) {
      disconnectRegistryStdio(id);
      store.mcpRegistryConns.update((list) => list.filter((c) => c.id !== id));
      showNotice(tr(store.locale(), "notices.mcpDisabled", { name: updated.name }));
    } else {
      const conn = await connectMcpEntry(updated, true);
      store.mcpRegistryConns.update((list) => [...list.filter((c) => c.id !== id), conn]);
      showNotice(
        conn.status === "connected"
          ? tr(store.locale(), "notices.mcpConnected", { name: conn.name, count: conn.tools.length })
          : tr(store.locale(), "notices.mcpError", { name: updated.name, error: conn.error ?? "" }),
      );
    }
  }

  async function handleRemoveMcpRegistryEntry(id: string) {
    disconnectRegistryStdio(id);
    const removed = store.mcpRegistryEntries().find((e) => e.id === id);
    if (removed) await saveMcpToken(removed, "");
    const next = store.mcpRegistryEntries().filter((e) => e.id !== id);
    store.mcpRegistryEntries.set(next);
    store.mcpRegistryConns.update((list) => list.filter((c) => c.id !== id));
    await saveMcpRegistryEntries(next);
    showNotice(tr(store.locale(), "notices.mcpRemoved"));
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
    autoStartGateway: () => runGatewayTask(() => startGatewayWithCurrentConfig()),
    // A click while the gateway is changing is not queued: it would undo what is just happening
    handleToggleGateway: () => runGatewayClick(toggleGateway),
    handleTogglePhoneAccess: () => runGatewayClick(togglePhoneAccess),
    handleRevokeMobilePeer,
    handleResetPairingCode: () => runGatewayTask(() => rotatePairing("settings.pairingResetNotice")),
    handleSaveCustomRelayUrl,
    handleConnectMcp,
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
