import * as fs from "fs/promises";
import { Clipboard, Notifications } from "nsh";
import { FileDialog, Window } from "nsh/desktop";
import { checkServerHealth, restoreKvSlot, saveKvSlot } from "../client";
import {
  discoverExternalGgufs,
  downloadModelResumable,
  scanCachedModels,
  startManagedEngine,
  stopManagedEngine,
} from "../engine";
import { startLocalGateway, stopLocalGateway } from "../gateway";
import { connectMcpServer } from "../mcp";
import { connectChromeMcp, disconnectChromeMcp } from "../mcp-stdio";
import { createCustomModelSpec, type ModelSpec } from "../models";
import { PRESETS } from "../presets";
import { exportSessionToMarkdown, forkSessionAtMessage } from "../session-utils";
import { nextId, parsePort, type AppStore } from "../store/useAppStore";
import type { Session } from "../types";
import { recordAndTranscribeOffline } from "../voice";

export interface EngineActionHooks {
  desktop: boolean;
  store: AppStore;
  showNotice: (msg: string) => void;
  onActivity: () => void;
  onSendPrompt: (text: string) => void;
}

export function createEngineActions(hooks: EngineActionHooks) {
  const { desktop, store, showNotice, onActivity, onSendPrompt } = hooks;

  function notifyIfBackground(title: string, body: string) {
    if (!desktop) return;
    try {
      const focused = Window.get("main")?.state()?.focused ?? true;
      if (!focused) {
        void Notifications.show({ id: nextId("notif"), title, body: body.slice(0, 160) });
      }
    } catch {
      // Notifications unavailable in headless test runner
    }
  }

  function handleSelectPreset(presetId: string) {
    const p = PRESETS.find((item) => item.id === presetId);
    if (!p) return;
    store.activePresetId.set(p.id);
    store.enableThinking.set(p.enableThinking);
    store.cachePrompt.set(p.cachePrompt);
    store.maxTokens.set(p.maxTokens);
    store.temperature.set(p.temperature);
    store.systemPrompt.set(p.systemPrompt);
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
      showNotice(`Imported ${spec.name} (${spec.sizeLabel})`);
    } catch (err) {
      showNotice(`Import GGUF failed: ${err instanceof Error ? err.message : String(err)}`);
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

  async function handleStartModel(model: ModelSpec) {
    if (!desktop) {
      showNotice("Local engine launching is desktop-only.");
      return;
    }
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
    } catch (err) {
      store.engineLog.set(err instanceof Error ? err.message : String(err));
    } finally {
      store.busyModelId.set(null);
    }
  }

  function handleStopEngine() {
    stopManagedEngine();
    store.runningModelId.set(null);
    store.engineRssMb.set(null);
    store.engineLog.set("Engine stopped (RAM freed)");
    void refreshHealth();
  }

  async function handleDownloadModel(model: ModelSpec) {
    try {
      await downloadModelResumable(model, (line, prog) => {
        store.engineLog.set(line);
        if (prog) store.downloadProgress.set(prog);
      });
      await refreshModelsAndGgufs();
      showNotice(`Downloaded ${model.name}`);
      notifyIfBackground("Stoa · Model Ready", `${model.name} (${model.quant}) finished downloading.`);
    } catch (err) {
      store.engineLog.set(err instanceof Error ? err.message : String(err));
    } finally {
      store.downloadProgress.set(null);
    }
  }

  async function handleToggleGateway() {
    if (store.gatewayRunning()) {
      stopLocalGateway();
      store.gatewayRunning.set(false);
      showNotice("Local AI Gateway stopped");
      return;
    }
    try {
      const url = await startLocalGateway({
        localUpstream: store.baseUrl(),
        cloudUpstream: store.cloudConfig().baseUrl,
        cloudApiKey: store.cloudConfig().apiKey,
        cloudModel: store.cloudConfig().model,
        onExit: () => store.gatewayRunning.set(false),
      });
      store.gatewayRunning.set(true);
      showNotice(`Gateway online at ${url}`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleConnectMcp() {
    const url = store.mcpUrl().trim();
    if (!url) {
      store.mcpConn.set(null);
      return;
    }
    try {
      const conn = await connectMcpServer(url);
      store.mcpConn.set(conn);
      showNotice(`MCP connected: ${conn.serverName} (${conn.tools.length} tools)`);
    } catch (err) {
      showNotice(`MCP error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleToggleChromeMcp() {
    if (store.chromeMcpConn()) {
      disconnectChromeMcp();
      store.chromeMcpConn.set(null);
      showNotice(store.locale() === "zh" ? "已断开本地 Chrome MCP" : "Disconnected Chrome MCP");
      return;
    }
    showNotice(store.locale() === "zh" ? "正在连接本地 Chrome…" : "Connecting to local Chrome…");
    try {
      const conn = await connectChromeMcp(() => store.chromeMcpConn.set(null));
      store.chromeMcpConn.set(conn);
      showNotice(
        store.locale() === "zh"
          ? `已连接本地 Chrome（${conn.tools.length} 个工具）`
          : `Connected to Local Chrome (${conn.tools.length} tools)`,
      );
    } catch (err) {
      showNotice(`Chrome MCP: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleExportSession(sessionId?: string) {
    const target = sessionId
      ? store.sessions().find((s) => s.id === sessionId) ?? store.activeSession()
      : store.activeSession();
    const md = exportSessionToMarkdown(target);
    await Clipboard.writeText(md);
    showNotice("Exported thread Markdown to clipboard");
  }

  function handleEditAndBranch(msgId: string, editedContent?: string) {
    const res = forkSessionAtMessage(store.activeSession(), msgId, nextId("session"));
    if (!res) return;
    const forked: Session = { ...res.forked, updatedAt: Date.now() };
    store.sessions.set([forked, ...store.sessions()]);
    store.activeSessionId.set(forked.id);
    if (editedContent !== undefined) {
      showNotice("Branched thread with edited message");
      onSendPrompt(editedContent);
    } else {
      store.draft.set(res.draftText);
      showNotice("Branched thread at selected turn");
    }
  }

  async function handleVoiceInput() {
    if (store.isRecordingVoice()) return;
    store.isRecordingVoice.set(true);
    showNotice("Listening offline (5s)…");
    try {
      const res = await recordAndTranscribeOffline(5);
      if (res.ok && res.transcript) {
        store.draft.set(store.draft() ? `${store.draft()} ${res.transcript}` : res.transcript);
        showNotice("Voice transcribed locally");
      } else {
        showNotice(res.error ?? "Offline STT unavailable");
      }
    } finally {
      store.isRecordingVoice.set(false);
    }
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
    handleDownloadModel,
    handleToggleGateway,
    handleConnectMcp,
    handleToggleChromeMcp,
    handleExportSession,
    handleEditAndBranch,
    handleVoiceInput,
  };
}
