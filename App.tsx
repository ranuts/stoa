import * as fs from "fs/promises";
import {
  cleanup,
  Clipboard,
  computed,
  effect,
  mount,
  Notifications,
  signal,
  Text,
  View,
} from "nsh";
import { Application, FileDialog, Window } from "nsh/desktop";
import { promptForUpdate } from "nsh/updater";
import { executeAssistantTurn } from "./src/agent-runner";
import { checkServerHealth, restoreKvSlot, saveKvSlot } from "./src/client";
import {
  DEFAULT_CUSTOM_SKILLS,
  matchSlashCommands,
  resolveExactSlashCommand,
  type CustomSkill,
  type SlashCommand,
} from "./src/commands";
import { ApprovalModal } from "./src/components/ApprovalModal";
import { CommandPalette } from "./src/components/CommandPalette";
import { Composer } from "./src/components/Composer";
import { EngineDrawer, type SettingsTab } from "./src/components/EngineDrawer";
import { Icon } from "./src/components/Icon";
import { MessageList, type StreamingOverlay } from "./src/components/MessageList";
import { ScheduledPage } from "./src/components/ScheduledPage";
import { Sidebar } from "./src/components/Sidebar";
import { TopBar } from "./src/components/TopBar";
import { WelcomeStage } from "./src/components/WelcomeStage";
import { WorkspacePanel, type RightDockTab } from "./src/components/WorkspacePanel";
import { cleanModelDisplayName, registerDesktopBridge } from "./src/desktop-bridge";
import {
  cancelActiveDownload,
  discoverExternalGgufs,
  downloadModelResumable,
  getEngineRssMb,
  scanCachedModels,
  startManagedEngine,
  stopManagedEngine,
  type DiscoveredGguf,
  type DownloadProgress,
  type LocalModelPaths,
  type SpecMode,
} from "./src/engine";
import {
  buildHardwareProfile,
  detectHardwareProfile,
  type ContextMode,
  type HardwareProfile,
} from "./src/fit";
import { isGatewayRunning, startLocalGateway, stopLocalGateway } from "./src/gateway";
import type { ApprovalDecision, ApprovalRequest } from "./src/harness";
import { detectDefaultLocale, getStrings, toggleLocale, type Locale } from "./src/i18n";
import { pasteClipboardImage, pickLocalImages } from "./src/images";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./src/keychain";
import { connectMcpServer, type McpServerConnection } from "./src/mcp";
import {
  connectChromeMcp,
  disconnectChromeMcp,
  type StdioMcpConnection,
} from "./src/mcp-stdio";
import { createCustomModelSpec, MODELS, type ModelSpec } from "./src/models";
import {
  detectPlatform,
  isDesktopPlatform,
  isMobilePlatform,
  platformDisplayName,
  quickAskShortcutLabel,
} from "./src/platform";
import { DEFAULT_BASE_URL, PRESETS } from "./src/presets";
import { QuickAskPanel } from "./src/QuickAsk";
import {
  compactConversationHistory,
  mountFileFromPath,
  pickLocalDocuments,
  type AttachedDocument,
} from "./src/rag";
import { exportSessionToMarkdown, forkSessionAtMessage } from "./src/session-utils";
import { loadPersistedState, savePersistedState } from "./src/storage";
import { syncSystemBars } from "./src/system-bar";
import { applyThemePreference, type ThemePreference } from "./src/theme";
import type {
  ArtifactItem,
  ChatMessage,
  CloudConfig,
  EngineBackend,
  ImageAttachment,
  MemoryItem,
  RouteTarget,
  ScheduledTask,
  ServerStatus,
  Session,
} from "./src/types";
import { recordAndTranscribeOffline, speakOffline } from "./src/voice";

let seq = 1;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${seq++}`;
const mainWindowOpen = signal<boolean>(true);

function makeSession(title = "New Thread"): Session {
  return { id: nextId("session"), title, messages: [], updatedAt: Date.now() };
}

function parsePort(url: string): number {
  const match = url.match(/:(\d+)/);
  const parsed = match ? Number(match[1]) : 8080;
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 8080;
}

function App() {
  const platform = detectPlatform();
  const desktop = isDesktopPlatform(platform);
  const mobile = isMobilePlatform(platform);
  const shortcutLabel = quickAskShortcutLabel(platform);

  const firstSession = makeSession("Local Workbench");
  const sessions = signal<Session[]>([firstSession]);
  const activeSessionId = signal<string>(firstSession.id);
  const searchOpen = signal<boolean>(false);
  const plusMenuOpen = signal<boolean>(false);
  const modelMenuOpen = signal<boolean>(false);
  const mainView = signal<"chat" | "scheduled">("chat");
  const rightDockTab = signal<RightDockTab>("files");
  const activeArtifact = signal<ArtifactItem | null>(null);
  const memories = signal<MemoryItem[]>([]);
  const scheduledTasks = signal<ScheduledTask[]>([]);
  const sidebarOpen = signal<boolean>(!mobile);
  const drawerOpen = signal<boolean>(false);
  const drawerTab = signal<SettingsTab>("general");
  const themePref = signal<ThemePreference>("system");
  const locale = signal<Locale>(detectDefaultLocale());
  const t = computed(() => getStrings(locale()));

  const baseUrl = signal<string>(DEFAULT_BASE_URL);
  const routeTarget = signal<RouteTarget>("local");
  const engineBackend = signal<EngineBackend>("llama.cpp");
  const cloudConfig = signal<CloudConfig>({
    baseUrl: "https://api.openai.com",
    apiKey: "",
    model: "gpt-4o-mini",
  });
  const hardware = signal<HardwareProfile>(buildHardwareProfile(16, false));
  const activePresetId = signal<string>(PRESETS[0].id);
  const enableThinking = signal<boolean>(PRESETS[0].enableThinking);
  const cachePrompt = signal<boolean>(PRESETS[0].cachePrompt);
  const contextMode = signal<ContextMode>("32k-q8");
  const cpuMoeOffload = signal<boolean>(true);
  const ecoMode = signal<boolean>(false);
  const idleUnloadMins = signal<number>(10);
  const specMode = signal<SpecMode>("ngram");
  const autoRoute = signal<boolean>(true);
  const localRag = signal<boolean>(true);
  const strictJson = signal<boolean>(false);
  const toolsEnabled = signal<boolean>(true);
  const webSearchEnabled = signal<boolean>(true);
  const permissionMode = signal<"ask" | "readonly" | "auto">("ask");
  const workspacePanelOpen = signal<boolean>(false);
  const autoStartModel = signal<boolean>(true);
  const backgroundMode = signal<boolean>(true);
  const lastModelId = signal<string>("");
  const customSkills = signal<CustomSkill[]>(DEFAULT_CUSTOM_SKILLS);
  const mcpUrl = signal<string>("");
  const mcpConn = signal<McpServerConnection | null>(null);
  const chromeMcpConn = signal<StdioMcpConnection | null>(null);
  const gatewayRunning = signal<boolean>(isGatewayRunning());
  const maxTokens = signal<number>(PRESETS[0].maxTokens);
  const temperature = signal<number>(PRESETS[0].temperature);
  const systemPrompt = signal<string>(PRESETS[0].systemPrompt);
  const customSystemPrompt = signal<string>("");
  const workspaceDir = signal<string>("");
  const workspaceFiles = signal<string[]>([]);
  const customModels = signal<ModelSpec[]>([]);
  const allModels = computed(() => [...MODELS, ...customModels()]);

  const cachedModels = signal<Record<string, LocalModelPaths>>({});
  const externalGgufs = signal<DiscoveredGguf[]>([]);
  const runningModelId = signal<string | null>(null);
  const busyModelId = signal<string | null>(null);
  const downloadProgress = signal<DownloadProgress | null>(null);
  const engineRssMb = signal<number | null>(null);
  const engineLog = signal<string>("");
  const status = signal<ServerStatus>({
    state: "checking",
    modelName: "Checking…",
    detail: "",
  });
  const notice = signal<string>("");

  const draft = signal<string>("");
  const pendingImages = signal<ImageAttachment[]>([]);
  const attachedDocs = signal<AttachedDocument[]>([]);
  const isGenerating = signal<boolean>(false);
  const streamingOverlay = signal<StreamingOverlay | null>(null);
  const progressStep = signal<number>(0);
  const progressDots = computed(() => ".".repeat((progressStep() % 3) + 1));
  const canSend = computed(() => draft().trim().length > 0 || pendingImages().length > 0);
  const isRecordingVoice = signal<boolean>(false);
  const quickAskOpen = signal<boolean>(false);
  const expandedThinking = signal<Record<string, boolean>>({});
  const hydrated = signal<boolean>(false);
  const isFileDragOver = signal<boolean>(false);
  const queuedPrompts = signal<string[]>([]);
  const pendingApproval = signal<{
    req: ApprovalRequest;
    resolve: (d: ApprovalDecision) => void;
  } | null>(null);

  let activeAbort: AbortController | null = null;
  let lastActivityAt = Date.now();
  let idleUnloadedModelId: string | null = null;
  const sessionApprovedTools = new Set<string>();

  const activeSession = computed(
    () => sessions().find((s) => s.id === activeSessionId()) ?? sessions()[0],
  );

  const currentModelDisplay = computed(() => {
    if (routeTarget() === "cloud") return cloudConfig().model;
    const running = allModels().find((m) => m.id === runningModelId());
    if (running) return running.name;
    if (status().state === "online" && status().modelName) {
      const lower = status().modelName.toLowerCase();
      const matched = allModels().find(
        (m) =>
          lower.includes(m.id.toLowerCase()) ||
          lower.includes(m.name.toLowerCase()) ||
          (m.hfFileHint && lower.includes(m.hfFileHint.toLowerCase())),
      );
      return matched ? matched.name : cleanModelDisplayName(status().modelName);
    }
    return t().selectModel;
  });

  function handleSelectPreset(presetId: string) {
    const p = PRESETS.find((item) => item.id === presetId);
    if (!p) return;
    activePresetId.set(p.id);
    enableThinking.set(p.enableThinking);
    cachePrompt.set(p.cachePrompt);
    maxTokens.set(p.maxTokens);
    temperature.set(p.temperature);
    systemPrompt.set(p.systemPrompt);
    showNotice(`${t().agentPreset}: ${p.label}`);
  }

  async function refreshWorkspaceFiles(dir: string) {
    if (!dir) {
      workspaceFiles.set([]);
      return;
    }
    try {
      const entries = await fs.readdir(dir);
      workspaceFiles.set(entries.filter((n) => !n.startsWith(".")).slice(0, 30));
    } catch {
      workspaceFiles.set([]);
    }
  }

  async function handleChooseWorkspaceDir() {
    if (!desktop) return;
    try {
      const picked = await FileDialog.openFolder({ title: t().workspaceFolder });
      if (!picked) return;
      workspaceDir.set(picked);
      workspacePanelOpen.set(true);
      await refreshWorkspaceFiles(picked);
      showNotice(`${t().workspaceFolder}: ${picked.split(/[/\\]/).pop() ?? picked}`);
    } catch {
      // cancelled
    }
  }

  async function handleImportLocalGgufPath(filePath: string) {
    try {
      const st = await fs.stat(filePath);
      const spec = createCustomModelSpec(filePath, st.size ?? 0);
      customModels.update((prev) => [spec, ...prev.filter((m) => m.id !== spec.id)]);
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
        title: t().importGguf,
        filters: [{ name: "GGUF Models", extensions: ["gguf"] }],
      });
      if (picked) await handleImportLocalGgufPath(picked);
    } catch {
      // cancelled
    }
  }

  function requestToolApproval(req: ApprovalRequest): Promise<ApprovalDecision> {
    if (sessionApprovedTools.has(req.toolName)) {
      return Promise.resolve("allow-session");
    }
    return new Promise<ApprovalDecision>((resolve) => {
      pendingApproval.set({
        req,
        resolve: (decision) => {
          pendingApproval.set(null);
          if (decision === "allow-session") {
            sessionApprovedTools.add(req.toolName);
          }
          resolve(decision);
        },
      });
    });
  }

  function showNotice(msg: string) {
    notice.set(msg);
    setTimeout(() => {
      if (notice() === msg) notice.set("");
    }, 3500);
  }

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

  function openDrawer(tab: SettingsTab) {
    if (drawerOpen() && drawerTab() === tab) {
      drawerOpen.set(false);
    } else {
      drawerTab.set(tab);
      drawerOpen.set(true);
    }
  }

  function updateSession(id: string, fn: (s: Session) => Session) {
    sessions.set(sessions().map((s) => (s.id === id ? fn(s) : s)));
  }

  async function refreshHealth() {
    status.set(await checkServerHealth(baseUrl()));
  }

  async function refreshModelsAndGgufs() {
    if (!desktop) return;
    const [cached, external] = await Promise.all([
      scanCachedModels(allModels()),
      discoverExternalGgufs(),
    ]);
    cachedModels.set(cached);
    externalGgufs.set(external);
  }

  async function handleStartModel(model: ModelSpec) {
    if (!desktop) {
      showNotice("Local engine launching is desktop-only.");
      return;
    }
    busyModelId.set(model.id);
    engineLog.set(`Starting ${model.name}…`);
    try {
      await startManagedEngine({
        model,
        backend: engineBackend(),
        port: parsePort(baseUrl()),
        contextMode: contextMode(),
        specMode: specMode(),
        cpuMoeOffload: cpuMoeOffload(),
        ecoMode: ecoMode(),
        onLog: (line) => engineLog.set(line),
        onExit: () => {
          if (runningModelId() === model.id) runningModelId.set(null);
        },
      });
      runningModelId.set(model.id);
      lastModelId.set(model.id);
      lastActivityAt = Date.now();
      await refreshHealth();
      await refreshModelsAndGgufs();
    } catch (err) {
      engineLog.set(err instanceof Error ? err.message : String(err));
    } finally {
      busyModelId.set(null);
    }
  }

  function handleStopEngine() {
    stopManagedEngine();
    runningModelId.set(null);
    engineRssMb.set(null);
    engineLog.set("Engine stopped (RAM freed)");
    void refreshHealth();
  }

  async function handleDownloadModel(model: ModelSpec) {
    try {
      await downloadModelResumable(model, (line, prog) => {
        engineLog.set(line);
        if (prog) downloadProgress.set(prog);
      });
      await refreshModelsAndGgufs();
      showNotice(`Downloaded ${model.name}`);
      notifyIfBackground("Stoa · Model Ready", `${model.name} (${model.quant}) finished downloading.`);
    } catch (err) {
      engineLog.set(err instanceof Error ? err.message : String(err));
    } finally {
      downloadProgress.set(null);
    }
  }

  async function handleToggleGateway() {
    if (gatewayRunning()) {
      stopLocalGateway();
      gatewayRunning.set(false);
      showNotice("Local AI Gateway stopped");
      return;
    }
    try {
      const url = await startLocalGateway({
        localUpstream: baseUrl(),
        cloudUpstream: cloudConfig().baseUrl,
        cloudApiKey: cloudConfig().apiKey,
        cloudModel: cloudConfig().model,
        onExit: () => gatewayRunning.set(false),
      });
      gatewayRunning.set(true);
      showNotice(`Gateway online at ${url}`);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err));
    }
  }

  async function handleConnectMcp() {
    const url = mcpUrl().trim();
    if (!url) {
      mcpConn.set(null);
      return;
    }
    try {
      const conn = await connectMcpServer(url);
      mcpConn.set(conn);
      showNotice(`MCP connected: ${conn.serverName} (${conn.tools.length} tools)`);
    } catch (err) {
      showNotice(`MCP error: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function handleToggleChromeMcp() {
    if (chromeMcpConn()) {
      disconnectChromeMcp();
      chromeMcpConn.set(null);
      showNotice(locale() === "zh" ? "已断开本地 Chrome MCP" : "Disconnected Chrome MCP");
      return;
    }
    showNotice(locale() === "zh" ? "正在连接本地 Chrome…" : "Connecting to local Chrome…");
    try {
      const conn = await connectChromeMcp(() => chromeMcpConn.set(null));
      chromeMcpConn.set(conn);
      showNotice(
        locale() === "zh"
          ? `已连接本地 Chrome（${conn.tools.length} 个工具）`
          : `Connected to Local Chrome (${conn.tools.length} tools)`,
      );
    } catch (err) {
      showNotice(
        `Chrome MCP: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async function handleExportSession(sessionId?: string) {
    const target = sessionId
      ? sessions().find((s) => s.id === sessionId) ?? activeSession()
      : activeSession();
    const md = exportSessionToMarkdown(target);
    await Clipboard.writeText(md);
    showNotice("Exported thread Markdown to clipboard");
  }

  function handleEditAndBranch(msgId: string, editedContent?: string) {
    const res = forkSessionAtMessage(activeSession(), msgId, nextId("session"));
    if (!res) return;
    const forked: Session = { ...res.forked, updatedAt: Date.now() };
    sessions.set([forked, ...sessions()]);
    activeSessionId.set(forked.id);
    if (editedContent !== undefined) {
      showNotice("Branched thread with edited message");
      void sendPrompt(editedContent);
    } else {
      draft.set(res.draftText);
      showNotice("Branched thread at selected turn");
    }
  }

  async function handleVoiceInput() {
    if (isRecordingVoice()) return;
    isRecordingVoice.set(true);
    showNotice("Listening offline (5s)…");
    try {
      const res = await recordAndTranscribeOffline(5);
      if (res.ok && res.transcript) {
        draft.set(draft() ? `${draft()} ${res.transcript}` : res.transcript);
        showNotice("Voice transcribed locally");
      } else {
        showNotice(res.error ?? "Offline STT unavailable");
      }
    } finally {
      isRecordingVoice.set(false);
    }
  }

  function executeSlashCommand(cmd: SlashCommand, trailingText = "") {
    if (cmd.skillPrompt) {
      if (trailingText.trim()) {
        draft.set("");
        void sendPrompt(`${cmd.skillPrompt}${trailingText.trim()}`);
      } else {
        draft.set(cmd.skillPrompt);
      }
      return;
    }
    draft.set("");
    if (cmd.id === "new") {
      const s = makeSession();
      sessions.set([s, ...sessions()]);
      activeSessionId.set(s.id);
      return;
    }
    if (cmd.id === "web") {
      webSearchEnabled.update((v) => !v);
      showNotice(webSearchEnabled() ? "Web Search: ON" : "Web Search: OFF");
      return;
    }
    if (cmd.id === "clear") {
      updateSession(activeSession().id, (s) => ({ ...s, messages: [] }));
      showNotice(locale() === "zh" ? "已清空当前会话" : "Cleared thread");
      return;
    }
    if (cmd.id === "compact") {
      const cur = activeSession();
      const compacted = compactConversationHistory(cur.messages, 1000, 4);
      updateSession(cur.id, (s) => ({ ...s, messages: compacted }));
      showNotice(
        locale() === "zh"
          ? `已压缩历史至 ${compacted.length} 条消息`
          : `Compacted history to ${compacted.length} messages`,
      );
      return;
    }
    if (cmd.id === "thinking") {
      enableThinking.update((v) => !v);
      showNotice(enableThinking() ? "Thinking: ON" : "Thinking: OFF");
      return;
    }
    if (cmd.id === "models") {
      openDrawer("models");
      return;
    }
    if (cmd.id === "export") {
      void handleExportSession();
      return;
    }
    if (cmd.id === "stop") {
      handleStopEngine();
    }
  }

  async function runAssistantTurn(
    sessionId: string,
    userText: string,
    images: ImageAttachment[],
  ) {
    lastActivityAt = Date.now();
    const session = sessions().find((s) => s.id === sessionId);
    if (!session) return;

    isGenerating.set(true);
    activeAbort = new AbortController();

    try {
      await executeAssistantTurn({
        sessionId,
        session,
        userText,
        images,
        abortSignal: activeAbort.signal,
        nextId,
        locale: locale(),
        routeTarget: routeTarget(),
        baseUrl: baseUrl(),
        cloudConfig: cloudConfig(),
        localRag: localRag(),
        attachedDocs: attachedDocs(),
        webSearchEnabled: webSearchEnabled(),
        autoRoute: autoRoute(),
        enableThinking: enableThinking(),
        maxTokens: maxTokens(),
        temperature: temperature(),
        cachePrompt: cachePrompt(),
        strictJson: strictJson(),
        toolsEnabled: toolsEnabled(),
        permissionMode: permissionMode(),
        workspaceDir: workspaceDir(),
        workspaceFiles: workspaceFiles(),
        memories: memories(),
        systemPrompt: systemPrompt(),
        customSystemPrompt: customSystemPrompt(),
        mcpConn: mcpConn(),
        chromeMcpConn: chromeMcpConn(),
        setEnableThinking: (v) => enableThinking.set(v),
        setMaxTokens: (v) => maxTokens.set(v),
        setStreamingOverlay: (v) => streamingOverlay.set(v),
        updateSession,
        requestToolApproval,
        showNotice,
      });
    } finally {
      isGenerating.set(false);
      activeAbort = null;
      lastActivityAt = Date.now();
      const latest = sessions().find((s) => s.id === sessionId)?.messages.slice(-1)[0];
      if (latest && latest.role === "assistant" && latest.content) {
        notifyIfBackground("Stoa · Reply Ready", latest.content);
      }
      const q = queuedPrompts();
      if (q.length > 0) {
        const [nextPrompt, ...rest] = q;
        queuedPrompts.set(rest);
        setTimeout(() => void sendPrompt(nextPrompt), 60);
      }
    }
  }

  async function sendPrompt(overrideText?: string) {
    const text = (overrideText ?? draft()).trim();
    if (!text) return;

    // Queue follow-up while model is streaming
    if (isGenerating()) {
      queuedPrompts.update((q) => [...q, text]);
      if (!overrideText) draft.set("");
      showNotice(`${t().queuedLabel} (${queuedPrompts().length})`);
      return;
    }

    // Dispatch inline `/` slash commands & custom Skills
    const slash = resolveExactSlashCommand(text, customSkills());
    if (slash) {
      const trailing = text.slice(slash.command.length).trim();
      executeSlashCommand(slash, trailing);
      return;
    }

    // Auto-wake or auto-start a cached local model if local server is currently offline
    if (desktop && routeTarget() === "local") {
      const currentHealth = await checkServerHealth(baseUrl());
      status.set(currentHealth);
      if (currentHealth.state !== "online") {
        let targetSpec: ModelSpec | undefined;
        let shouldRestoreKv = false;
        const catalog = allModels();
        if (idleUnloadedModelId) {
          targetSpec = catalog.find((m) => m.id === idleUnloadedModelId);
          idleUnloadedModelId = null;
          shouldRestoreKv = true;
        } else {
          // Pick the first cached model on disk (prefers Qwen3.5-9B daily driver)
          const cached = cachedModels();
          targetSpec = catalog.find((m) => Boolean(cached[m.id]));
          if (!targetSpec) {
            await refreshModelsAndGgufs();
            const rescanned = cachedModels();
            targetSpec = catalog.find((m) => Boolean(rescanned[m.id]));
          }
        }

        if (targetSpec) {
          showNotice(
            locale() === "zh"
              ? `本地引擎未启动，正在自动拉起 ${targetSpec.name}…`
              : `Local engine offline — auto-starting ${targetSpec.name}…`,
          );
          await handleStartModel(targetSpec);
          if (shouldRestoreKv) {
            await restoreKvSlot(baseUrl(), `stoa-${targetSpec.id}.bin`).catch(() => undefined);
          }
        } else {
          openDrawer("models");
          showNotice(
            locale() === "zh"
              ? "未检测到已缓存模型，请在右侧「模型」面板点击启动或下载"
              : "No cached local model found — start or download one in Models",
          );
          return;
        }
      }
    }

    const imgs = pendingImages();
    if (!overrideText) draft.set("");
    pendingImages.set([]);

    const cur = activeSession();
    const userMsg: ChatMessage = {
      id: nextId("msg"),
      role: "user",
      content: text,
      images: imgs.length > 0 ? imgs : undefined,
    };
    const nextTitle =
      cur.messages.length === 0 ? text.slice(0, 32) + (text.length > 32 ? "…" : "") : cur.title;

    updateSession(cur.id, (s) => ({
      ...s,
      title: nextTitle,
      updatedAt: Date.now(),
      messages: [...s.messages, userMsg],
    }));
    await runAssistantTurn(cur.id, text, imgs);
  }

  async function handleRegenerate(assistantMsgId: string) {
    const cur = activeSession();
    const idx = cur.messages.findIndex((m) => m.id === assistantMsgId);
    if (idx <= 0) return;
    const prevUser = cur.messages[idx - 1];
    if (prevUser.role !== "user") return;
    updateSession(cur.id, (s) => ({ ...s, messages: s.messages.slice(0, idx) }));
    await runAssistantTurn(cur.id, prevUser.content, prevUser.images ?? []);
  }

  // Hydrate persisted state + hardware + Keychain on startup
  effect(() => {
    void (async () => {
      const [persisted, hw, secureKey] = await Promise.all([
        loadPersistedState(),
        detectHardwareProfile(),
        loadCloudApiKeySecure(),
      ]);
      hardware.set(hw);
      if (persisted) {
        if (persisted.sessions.length > 0) {
          sessions.set(persisted.sessions);
          activeSessionId.set(persisted.activeSessionId || persisted.sessions[0].id);
        }
        const s = persisted.settings;
        if (s.locale) locale.set(s.locale);
        if (s.themePref) {
          themePref.set(s.themePref);
          applyThemePreference(s.themePref);
        }
        baseUrl.set(s.baseUrl || DEFAULT_BASE_URL);
        routeTarget.set(s.routeTarget);
        engineBackend.set(s.engineBackend);
        cloudConfig.set({
          baseUrl: s.cloud.baseUrl,
          model: s.cloud.model,
          apiKey: secureKey,
        });
        mcpUrl.set(s.mcpUrl);
        activePresetId.set(s.activePresetId);
        const preset = PRESETS.find((p) => p.id === s.activePresetId);
        if (preset) {
          maxTokens.set(preset.maxTokens);
          temperature.set(preset.temperature);
          systemPrompt.set(preset.systemPrompt);
        }
        if (s.customSystemPrompt) customSystemPrompt.set(s.customSystemPrompt);
        if (s.workspaceDir) {
          workspaceDir.set(s.workspaceDir);
          void refreshWorkspaceFiles(s.workspaceDir);
        }
        if (Array.isArray(s.customModels) && s.customModels.length > 0) {
          customModels.set(s.customModels);
        }
        if (s.lastModelId) lastModelId.set(s.lastModelId);
        if (s.autoStartModel !== undefined) autoStartModel.set(s.autoStartModel);
        if (s.backgroundMode !== undefined) backgroundMode.set(s.backgroundMode);
        if (s.webSearchEnabled !== undefined) webSearchEnabled.set(s.webSearchEnabled);
        if (s.permissionMode) permissionMode.set(s.permissionMode);
        if (Array.isArray(s.customSkills)) customSkills.set(s.customSkills);
        if (Array.isArray(s.memories)) memories.set(s.memories);
        if (Array.isArray(s.scheduledTasks)) scheduledTasks.set(s.scheduledTasks);
        enableThinking.set(s.enableThinking);
        cachePrompt.set(s.cachePrompt);
        contextMode.set(s.contextMode);
        cpuMoeOffload.set(s.cpuMoeOffload);
        ecoMode.set(s.ecoMode);
        idleUnloadMins.set(s.idleUnloadMins);
        specMode.set(s.specMode);
        autoRoute.set(s.autoRoute);
        localRag.set(s.localRag);
        strictJson.set(s.strictJson);
        toolsEnabled.set(s.toolsEnabled);
      } else if (secureKey) {
        cloudConfig.set({ ...cloudConfig(), apiKey: secureKey });
      }
      hydrated.set(true);
      await Promise.all([refreshHealth(), refreshModelsAndGgufs()]);

      // Seamless Auto-Start: warm up last used (or first cached) local model automatically
      if (desktop && autoStartModel() && routeTarget() === "local" && status().state !== "online") {
        const cached = cachedModels();
        const catalog = allModels();
        const preferred =
          (lastModelId() ? catalog.find((m) => m.id === lastModelId() && Boolean(cached[m.id])) : undefined) ??
          catalog.find((m) => Boolean(cached[m.id]));
        if (preferred) {
          showNotice(
            locale() === "zh"
              ? `正在后台自动预热 ${preferred.name}…`
              : `Auto-warming ${preferred.name} in background…`,
          );
          void handleStartModel(preferred).then(() => {
            void restoreKvSlot(baseUrl(), `stoa-${preferred.id}.bin`).catch(() => undefined);
          });
        }
      }
    })();
  });

  // Debounced persistence (pauses during active 60fps streaming, flushes immediately on completion)
  effect(() => {
    if (!hydrated() || isGenerating()) return;
    const payload = {
      sessions: sessions(),
      activeSessionId: activeSessionId(),
      settings: {
        locale: locale(),
        themePref: themePref(),
        baseUrl: baseUrl(),
        routeTarget: routeTarget(),
        engineBackend: engineBackend(),
        cloud: {
          baseUrl: cloudConfig().baseUrl,
          model: cloudConfig().model,
        },
        mcpUrl: mcpUrl(),
        activePresetId: activePresetId(),
        customSystemPrompt: customSystemPrompt(),
        workspaceDir: workspaceDir(),
        customModels: customModels(),
        lastModelId: lastModelId(),
        autoStartModel: autoStartModel(),
        backgroundMode: backgroundMode(),
        webSearchEnabled: webSearchEnabled(),
        permissionMode: permissionMode(),
        customSkills: customSkills(),
        memories: memories(),
        scheduledTasks: scheduledTasks(),
        enableThinking: enableThinking(),
        cachePrompt: cachePrompt(),
        contextMode: contextMode(),
        cpuMoeOffload: cpuMoeOffload(),
        ecoMode: ecoMode(),
        idleUnloadMins: idleUnloadMins(),
        specMode: specMode(),
        autoRoute: autoRoute(),
        localRag: localRag(),
        strictJson: strictJson(),
        toolsEnabled: toolsEnabled(),
      },
    };
    const timer = setTimeout(() => {
      void savePersistedState(payload);
    }, 350);
    cleanup(() => clearTimeout(timer));
  });

  // Lightweight animated progress dots only while generating (0 CPU when idle)
  effect(() => {
    if (!isGenerating()) {
      progressStep.set(0);
      return;
    }
    const id = setInterval(() => {
      progressStep.update((n) => (n + 1) % 3);
    }, 360);
    cleanup(() => clearInterval(id));
  });

  // Local Scheduled Tasks runner (checks every 60s when idle)
  effect(() => {
    if (!desktop) return;
    const id = setInterval(() => {
      if (isGenerating()) return;
      const now = Date.now();
      const due = scheduledTasks().find(
        (tk) => tk.enabled && now - (tk.lastRunAt ?? 0) >= tk.intervalMins * 60_000,
      );
      if (!due) return;
      scheduledTasks.update((list) =>
        list.map((tk) => (tk.id === due.id ? { ...tk, lastRunAt: now } : tk)),
      );
      const s = makeSession(`[Auto] ${due.title}`);
      sessions.set([s, ...sessions()]);
      activeSessionId.set(s.id);
      void sendPrompt(due.prompt);
    }, 60_000);
    cleanup(() => clearInterval(id));
  });

  // Live RSS memory monitor while local engine is running
  effect(() => {
    if (!desktop || !runningModelId()) {
      engineRssMb.set(null);
      return;
    }
    const poll = () => {
      void getEngineRssMb().then((mb) => {
        if (runningModelId()) engineRssMb.set(mb);
      });
    };
    poll();
    const id = setInterval(poll, 5000);
    cleanup(() => clearInterval(id));
  });

  // Background sleep: when hidden to menu bar for 2m, save KV to SSD and reclaim RAM
  effect(() => {
    if (!desktop || mainWindowOpen() || !backgroundMode()) return;
    const timer = setTimeout(() => {
      if (!mainWindowOpen() && runningModelId() && !isGenerating()) {
        const unloadedId = runningModelId();
        void saveKvSlot(baseUrl(), `stoa-${unloadedId}.bin`)
          .catch(() => undefined)
          .finally(() => {
            idleUnloadedModelId = unloadedId;
            handleStopEngine();
          });
      }
    }, 120_000);
    cleanup(() => clearTimeout(timer));
  });

  // Idle Auto-Unload timer
  effect(() => {
    const mins = idleUnloadMins();
    if (!desktop || mins <= 0) return;
    const id = setInterval(() => {
      if (runningModelId() && !isGenerating() && Date.now() - lastActivityAt >= mins * 60_000) {
        void (async () => {
          const unloadedId = runningModelId();
          await saveKvSlot(baseUrl(), `stoa-${unloadedId}.bin`).catch(() => undefined);
          idleUnloadedModelId = unloadedId;
          handleStopEngine();
          showNotice(`Idle ${mins}m: saved KV to SSD & freed RAM (auto-wakes on next prompt)`);
        })();
      }
    }, 30_000);
    cleanup(() => clearInterval(id));
  });

  // Native macOS Menu Bar, monochrome Status Bar Tray, and Dock right-click menu (reactive)
  effect(() => {
    if (!desktop) return;
    const runningSpec = allModels().find((m) => m.id === runningModelId()) ?? null;
    syncSystemBars({
      locale: locale(),
      themePref: themePref(),
      shortcutLabel,
      runningModelName: runningSpec ? runningSpec.name : null,
      isGenerating: isGenerating(),
      enableThinking: enableThinking(),
      autoRoute: autoRoute(),
      localRag: localRag(),
      ecoMode: ecoMode(),
      gatewayRunning: gatewayRunning(),
      onNewThread: () => {
        const s = makeSession();
        sessions.set([s, ...sessions()]);
        activeSessionId.set(s.id);
      },
      onExportMarkdown: () => void handleExportSession(),
      onOpenQuickAsk: () => quickAskOpen.set(true),
      onToggleSidebar: () => sidebarOpen.update((v) => !v),
      onOpenModels: () => openDrawer("models"),
      onOpenEngine: () => openDrawer("general"),
      onSetTheme: (pref) => {
        themePref.set(pref);
        applyThemePreference(pref);
      },
      onSetLocale: (loc) => locale.set(loc),
      onToggleThinking: () => enableThinking.update((v) => !v),
      onToggleAutoRoute: () => autoRoute.update((v) => !v),
      onToggleLocalRag: () => localRag.update((v) => !v),
      onToggleEcoMode: () => ecoMode.update((v) => !v),
      onSaveKv: () => {
        void saveKvSlot(baseUrl(), "stoa-slot.bin").then((ok) =>
          showNotice(ok ? "Saved KV slot to SSD" : "KV slot save failed"),
        );
      },
      onLoadKv: () => {
        void restoreKvSlot(baseUrl(), "stoa-slot.bin").then((ok) =>
          showNotice(ok ? "Restored KV slot from SSD" : "KV slot restore failed"),
        );
      },
      onToggleGateway: () => void handleToggleGateway(),
      onStopEngine: handleStopEngine,
      onCheckUpdates: () => {
        void promptForUpdate().then(() => showNotice("Checked for Stoa updates"));
      },
    });
  });

  // Background Menu Bar mode (`quitMode: "explicit"`) + Dock reopen auto-wake
  effect(() => {
    if (!desktop) return;
    try {
      Application.setQuitMode(backgroundMode() ? "explicit" : "platform");
    } catch {
      // ignore in headless test runner
    }
  });

  // Global Shortcut, URL Scheme (stoa://), Finder Open Files, Notifications + clean shutdown
  effect(() => {
    if (!desktop) return;
    const dispose = registerDesktopBridge({
      onReopen: () => {
        mainWindowOpen.set(true);
        Window.get("main")?.focus();
        if (idleUnloadedModelId && autoStartModel() && !runningModelId()) {
          const spec = allModels().find((m) => m.id === idleUnloadedModelId);
          idleUnloadedModelId = null;
          if (spec) {
            void handleStartModel(spec).then(() => {
              void restoreKvSlot(baseUrl(), `stoa-${spec.id}.bin`).catch(() => undefined);
            });
          }
        }
      },
      onToggleQuickAsk: () => quickAskOpen.update((v) => !v),
      onOpenQuickAsk: () => quickAskOpen.set(true),
      onNewThread: () => {
        const s = makeSession();
        sessions.set([s, ...sessions()]);
        activeSessionId.set(s.id);
      },
      onAskQuery: (query) => void sendPrompt(query),
      onImportGguf: handleImportLocalGgufPath,
      onMountFiles: (mounted) => {
        attachedDocs.update((list) => [...list, ...mounted]);
        showNotice(`Mounted ${mounted.length} file(s) from Finder for Local RAG`);
      },
    });
    cleanup(dispose);
  });

  const isEmptyThread = computed(() => activeSession().messages.length === 0);

  // Subtle Context Occupancy indicator
  const contextOccupancyLabel = computed(() => {
    const msgs = activeSession().messages;
    if (msgs.length === 0) return "";
    const chars = msgs.reduce((sum, m) => sum + m.content.length + (m.reasoning?.length ?? 0), 0);
    const estTokens = Math.max(1, Math.round(chars / 2.2));
    const maxK = contextMode() === "64k-q4" ? "64K" : contextMode() === "16k" ? "16K" : "32K";
    const tokStr = estTokens >= 1000 ? `${(estTokens / 1000).toFixed(1)}k` : `${estTokens}`;
    return `${tokStr} / ${maxK}`;
  });

  const slashMatches = computed(() => matchSlashCommands(draft(), customSkills()));

  // `@` inline file mention matcher
  const atMentionMatches = computed(() => {
    const m = draft().match(/(?:^|\s)@([^\s@]*)$/);
    if (!m) return [] as Array<{ label: string; fullPath?: string; attached: boolean }>;
    const q = m[1].toLowerCase();
    const items: Array<{ label: string; fullPath?: string; attached: boolean }> = [];
    for (const d of attachedDocs()) {
      if (!q || d.name.toLowerCase().includes(q)) {
        items.push({ label: d.name, fullPath: d.path, attached: true });
      }
    }
    const dir = workspaceDir();
    if (dir) {
      for (const name of workspaceFiles()) {
        if (items.some((i) => i.label === name)) continue;
        if (!q || name.toLowerCase().includes(q)) {
          items.push({ label: name, fullPath: `${dir}/${name}`, attached: false });
        }
      }
    }
    return items.slice(0, 6);
  });

  function insertAtMention(item: { label: string; fullPath?: string; attached: boolean }) {
    draft.set(draft().replace(/(^|\s)@[^\s@]*$/, `$1@${item.label} `));
    if (!item.attached && item.fullPath) {
      void mountFileFromPath(item.fullPath).then((doc) => {
        if (doc) {
          attachedDocs.update((list) =>
            list.some((d) => d.name === doc.name) ? list : [...list, doc],
          );
          showNotice(`Mounted @${doc.name} for Local RAG`);
        }
      });
    }
  }

  function handleSteerNow() {
    const q = queuedPrompts();
    if (q.length === 0) return;
    activeAbort?.abort();
  }

  const renderComposer = () => (
    <Composer
      t={t}
      locale={locale}
      desktop={desktop}
      draft={draft}
      onDraftChange={(v) => draft.set(v)}
      queuedPrompts={queuedPrompts}
      onSteerNow={handleSteerNow}
      onClearQueue={() => queuedPrompts.set([])}
      atMentionMatches={atMentionMatches}
      onInsertAtMention={insertAtMention}
      slashMatches={slashMatches}
      onExecuteSlash={executeSlashCommand}
      modelMenuOpen={modelMenuOpen}
      onToggleModelMenu={() => modelMenuOpen.update((v) => !v)}
      onCloseModelMenu={() => modelMenuOpen.set(false)}
      plusMenuOpen={plusMenuOpen}
      onTogglePlusMenu={() => plusMenuOpen.update((v) => !v)}
      onClosePlusMenu={() => plusMenuOpen.set(false)}
      allModels={allModels}
      routeTarget={routeTarget}
      runningModelId={runningModelId}
      cachedModels={cachedModels}
      cloudConfig={cloudConfig}
      status={status}
      currentModelDisplay={currentModelDisplay}
      onSelectLocalModel={(m) => {
        const isRun = routeTarget() === "local" && runningModelId() === m.id;
        routeTarget.set("local");
        if (!isRun) void handleStartModel(m);
      }}
      onSelectCloudRoute={() => routeTarget.set("cloud")}
      onOpenModels={() => openDrawer("models")}
      workspaceDir={workspaceDir}
      workspaceFiles={workspaceFiles}
      onChooseWorkspaceDir={() => void handleChooseWorkspaceDir()}
      onClearWorkspaceDir={() => {
        workspaceDir.set("");
        workspaceFiles.set([]);
      }}
      attachedDocs={attachedDocs}
      onPickDocs={() => {
        void pickLocalDocuments().then((picked) => {
          if (picked.length > 0) {
            attachedDocs.update((list) => [...list, ...picked]);
            showNotice(`Mounted ${picked.length} local file(s) for RAG`);
          }
        });
      }}
      onRemoveDoc={(id) =>
        attachedDocs.update((list) => list.filter((d) => d.id !== id))
      }
      pendingImages={pendingImages}
      onPickImages={() => {
        void pickLocalImages().then((picked) => {
          if (picked.length > 0) pendingImages.update((list) => [...list, ...picked]);
        });
      }}
      onPasteImage={() => {
        void pasteClipboardImage().then((img) => {
          if (img) pendingImages.update((list) => [...list, img]);
          else showNotice(locale() === "zh" ? "剪贴板中未检测到图片" : "No image in clipboard");
        });
      }}
      onRemoveImage={(id) =>
        pendingImages.update((list) => list.filter((i) => i.id !== id))
      }
      webSearchEnabled={webSearchEnabled}
      onToggleWebSearch={() => webSearchEnabled.update((v) => !v)}
      chromeMcpConnected={() => Boolean(chromeMcpConn())}
      onToggleChromeMcp={() => void handleToggleChromeMcp()}
      enableThinking={enableThinking}
      onToggleThinking={() => enableThinking.update((v) => !v)}
      isRecordingVoice={isRecordingVoice}
      onVoiceInput={() => void handleVoiceInput()}
      isGenerating={isGenerating}
      canSend={canSend}
      onSend={() => void sendPrompt()}
      onStop={() => activeAbort?.abort()}
    />
  );

  return (
    <View
      class="flex-1 flex-row bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] relative"
      onKeyDown={(e) => {
        const mod = e.modifiers.platform || e.modifiers.control;
        const key = e.key.toLowerCase();
        if (mod && key === "k" && !e.modifiers.shift) {
          searchOpen.update((v) => !v);
          return;
        }
        if (mod && key === "n") {
          const s = makeSession();
          sessions.set([s, ...sessions()]);
          activeSessionId.set(s.id);
          return;
        }
        if (mod && key === "\\") {
          sidebarOpen.update((v) => !v);
          return;
        }
        if (mod && key === ",") {
          openDrawer("general");
          return;
        }
        if (mod && key === "m") {
          openDrawer("models");
          return;
        }
        if (mod && key === "o") {
          void handleChooseWorkspaceDir();
          return;
        }
        if (mod && key === "t") {
          enableThinking.update((v) => !v);
          showNotice(enableThinking() ? "Thinking: ON" : "Thinking: OFF");
          return;
        }
        if (mod && e.modifiers.shift && key === "w") {
          webSearchEnabled.update((v) => !v);
          showNotice(webSearchEnabled() ? "Web Search: ON" : "Web Search: OFF");
          return;
        }
        if (e.key === "Escape") {
          if (pendingApproval()) {
            pendingApproval()?.resolve("deny");
          } else if (searchOpen()) {
            searchOpen.set(false);
          } else if (plusMenuOpen()) {
            plusMenuOpen.set(false);
          } else if (modelMenuOpen()) {
            modelMenuOpen.set(false);
          } else if (drawerOpen()) {
            drawerOpen.set(false);
          } else if (isGenerating()) {
            activeAbort?.abort();
          }
        }
      }}
      onFileDragEnter={() => isFileDragOver.set(true)}
      onFileDragLeave={() => isFileDragOver.set(false)}
      onFileDrop={(e) => {
        isFileDragOver.set(false);
        void (async () => {
          const mounted: AttachedDocument[] = [];
          for (const uri of e.uris ?? []) {
            const clean = uri.startsWith("file://")
              ? decodeURIComponent(uri.replace(/^file:\/\//, ""))
              : uri;
            if (clean.toLowerCase().endsWith(".gguf")) {
              await handleImportLocalGgufPath(clean);
              continue;
            }
            const doc = await mountFileFromPath(clean);
            if (doc) mounted.push(doc);
          }
          if (mounted.length > 0) {
            attachedDocs.update((list) => [...list, ...mounted]);
            showNotice(`Mounted ${mounted.length} dropped file(s) for Local RAG`);
          }
        })();
      }}
    >
      <If when={sidebarOpen()}>
        <Sidebar
          t={t}
          sessions={sessions}
          activeSessionId={activeSessionId}
          onOpenSearch={() => searchOpen.set(true)}
          onNewThread={() => {
            const s = makeSession();
            sessions.set([s, ...sessions()]);
            activeSessionId.set(s.id);
            mainView.set("chat");
          }}
          onSelectSession={(id) => {
            activeSessionId.set(id);
            mainView.set("chat");
          }}
          onDeleteSession={(id) => {
            const next = sessions().filter((s) => s.id !== id);
            if (next.length === 0) return;
            sessions.set(next);
            if (activeSessionId() === id) activeSessionId.set(next[0].id);
          }}
          onRenameSession={(id, title) => {
            updateSession(id, (s) => ({ ...s, title, updatedAt: Date.now() }));
          }}
          onTogglePinSession={(id) => {
            updateSession(id, (s) => ({ ...s, pinned: !s.pinned }));
          }}
          onExportSession={(id) => void handleExportSession(id)}
          mainView={mainView}
          scheduledCount={() => scheduledTasks().filter((tk) => tk.enabled).length}
          onOpenScheduled={() =>
            mainView.set(mainView() === "scheduled" ? "chat" : "scheduled")
          }
          onOpenSettings={() => openDrawer("general")}
        />
      </If>

      {/* Main Column */}
      <View class="flex-1 flex-col min-w-0 bg-background relative">
        <TopBar
          t={t}
          desktop={desktop}
          isEmptyThread={isEmptyThread}
          sessionTitle={() => activeSession().title}
          isGenerating={isGenerating}
          progressDots={progressDots}
          engineRssMb={engineRssMb}
          contextOccupancyLabel={contextOccupancyLabel}
          workspaceDir={workspaceDir}
          workspacePanelOpen={workspacePanelOpen}
          settingsActive={() => drawerOpen() && drawerTab() !== "models"}
          onToggleSidebar={() => sidebarOpen.update((v) => !v)}
          onOpenModels={() => openDrawer("models")}
          onOpenAdvanced={() => openDrawer("advanced")}
          onToggleWorkspacePanel={() => workspacePanelOpen.update((v) => !v)}
          onOpenSettings={() => openDrawer("general")}
        />

        <If
          when={mainView() === "scheduled"}
          else={
            <If
              when={isEmptyThread()}
              else={
                <View class="flex-1 flex-col">
                  <MessageList
                    t={t}
                    messages={() => activeSession().messages}
                    streamingOverlay={streamingOverlay}
                    isGenerating={isGenerating}
                    progressDots={progressDots}
                    expandedThinking={expandedThinking}
                    onToggleThinkingCard={(id) =>
                      expandedThinking.update((prev) => ({ ...prev, [id]: !prev[id] }))
                    }
                    onSpeak={(text) => {
                      if (!speakOffline(text)) showNotice("Offline TTS unavailable on this platform");
                    }}
                    onEditAndBranch={handleEditAndBranch}
                    onRegenerate={(id) => void handleRegenerate(id)}
                    onQuickPrompt={(p) => void sendPrompt(p)}
                    onOpenArtifact={(art) => {
                      activeArtifact.set(art);
                      rightDockTab.set("artifact");
                      workspacePanelOpen.set(true);
                    }}
                    onCopied={showNotice}
                  />
                  <View class="px-6 pb-5 pt-2">{renderComposer()}</View>
                </View>
              }
            >
              <WelcomeStage
                t={t}
                onSelectStarter={(prompt) => {
                  if (prompt.endsWith("\n\n")) draft.set(prompt);
                  else void sendPrompt(prompt);
                }}
              >
                {renderComposer()}
              </WelcomeStage>
            </If>
          }
        >
          <ScheduledPage
            locale={locale}
            tasks={scheduledTasks}
            onAddTask={(title, prompt, intervalMins) => {
              scheduledTasks.update((list) => [
                { id: nextId("task"), title, prompt, intervalMins, enabled: true },
                ...list,
              ]);
              showNotice(locale() === "zh" ? `已添加定时任务：${title}` : `Added task: ${title}`);
            }}
            onToggleTask={(id) =>
              scheduledTasks.update((list) =>
                list.map((tk) => (tk.id === id ? { ...tk, enabled: !tk.enabled } : tk)),
              )
            }
            onRunTaskNow={(tk) => {
              scheduledTasks.update((list) =>
                list.map((item) =>
                  item.id === tk.id ? { ...item, lastRunAt: Date.now() } : item,
                ),
              );
              const s = makeSession(`[Task] ${tk.title}`);
              sessions.set([s, ...sessions()]);
              activeSessionId.set(s.id);
              mainView.set("chat");
              void sendPrompt(tk.prompt);
            }}
            onDeleteTask={(id) =>
              scheduledTasks.update((list) => list.filter((tk) => tk.id !== id))
            }
            onBackToChat={() => mainView.set("chat")}
          />
        </If>

        {/* Floating Overlay Toast */}
        <If when={Boolean(notice())}>
          <View class="absolute top-14 self-center px-3.5 py-2 rounded-[10px] bg-card border border-border shadow-md">
            <Text class="text-[12px] text-foreground">{notice()}</Text>
          </View>
        </If>
      </View>

      {/* Right Workspace File Inspector & Artifact Preview Dock */}
      <If when={desktop && workspacePanelOpen()}>
        <WorkspacePanel
          locale={locale}
          rootDir={workspaceDir}
          activeTab={rightDockTab}
          onSelectTab={(tab) => rightDockTab.set(tab)}
          artifact={activeArtifact}
          onChooseFolder={() => void handleChooseWorkspaceDir()}
          onAttachFile={(fullPath) => {
            void mountFileFromPath(fullPath).then((doc) => {
              if (doc) {
                attachedDocs.update((list) =>
                  list.some((d) => d.name === doc.name) ? list : [...list, doc],
                );
                showNotice(`Mounted ${doc.name} for Local RAG`);
              }
            });
          }}
          onInsertMention={(fileName, fullPath) => {
            draft.set(draft() ? `${draft()} @${fileName} ` : `@${fileName} `);
            void mountFileFromPath(fullPath).then((doc) => {
              if (doc) {
                attachedDocs.update((list) =>
                  list.some((d) => d.name === doc.name) ? list : [...list, doc],
                );
                showNotice(`Mounted @${doc.name} for Local RAG`);
              }
            });
          }}
          onNotice={showNotice}
          onClose={() => workspacePanelOpen.set(false)}
        />
      </If>

      {/* 2-Column macOS System Settings Sheet */}
      <If when={drawerOpen()}>
        <EngineDrawer
          t={t}
          locale={locale}
          desktop={desktop}
          isMac={platform === "macos"}
          shortcutLabel={shortcutLabel}
          activeTab={drawerTab}
          onSelectTab={(tab) => drawerTab.set(tab)}
          themePref={themePref}
          onSetTheme={(pref) => {
            themePref.set(pref);
            applyThemePreference(pref);
          }}
          onSetLocale={(loc) => locale.set(loc)}
          onExportMarkdown={() => void handleExportSession()}
          onOpenQuickAsk={() => quickAskOpen.set(true)}
          routeTarget={routeTarget}
          onSetRouteTarget={(target) => routeTarget.set(target)}
          hardware={hardware}
          cachedModels={cachedModels}
          externalGgufs={externalGgufs}
          onScanExternalGgufs={() => {
            void refreshModelsAndGgufs().then(() =>
              showNotice(`Found ${externalGgufs().length} local GGUFs across caches`),
            );
          }}
          runningModelId={runningModelId}
          busyModelId={busyModelId}
          engineLog={engineLog}
          onStartModel={(m) => void handleStartModel(m)}
          onStopEngine={handleStopEngine}
          onDownloadModel={(m) => void handleDownloadModel(m)}
          downloadProgress={downloadProgress}
          onCancelDownload={() => {
            cancelActiveDownload();
            downloadProgress.set(null);
            showNotice("Download cancelled");
          }}
          customModels={customModels}
          onImportLocalGguf={() => void handleImportLocalGguf()}
          engineRssMb={engineRssMb}
          activePresetId={activePresetId}
          onSelectPreset={handleSelectPreset}
          customSystemPrompt={customSystemPrompt}
          onCustomSystemPromptChange={(v) => customSystemPrompt.set(v)}
          workspaceDir={workspaceDir}
          onChooseWorkspaceDir={() => void handleChooseWorkspaceDir()}
          onClearWorkspaceDir={() => {
            workspaceDir.set("");
            workspaceFiles.set([]);
          }}
          autoStartModel={autoStartModel}
          onToggleAutoStartModel={() => autoStartModel.update((v) => !v)}
          backgroundMode={backgroundMode}
          onToggleBackgroundMode={() => backgroundMode.update((v) => !v)}
          permissionMode={permissionMode}
          onCyclePermissionMode={() => {
            const order: Array<"ask" | "readonly" | "auto"> = ["ask", "readonly", "auto"];
            permissionMode.set(order[(order.indexOf(permissionMode()) + 1) % order.length]);
          }}
          customSkills={customSkills}
          onAddCustomSkill={(sk) =>
            customSkills.update((list) => [...list.filter((i) => i.command !== sk.command), sk])
          }
          onDeleteCustomSkill={(id) =>
            customSkills.update((list) => list.filter((i) => i.id !== id))
          }
          memories={memories}
          onAddMemory={(content) =>
            memories.update((list) => [
              { id: nextId("mem"), content, enabled: true, createdAt: Date.now() },
              ...list,
            ])
          }
          onToggleMemory={(id) =>
            memories.update((list) =>
              list.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
            )
          }
          onDeleteMemory={(id) => memories.update((list) => list.filter((m) => m.id !== id))}
          engineBackend={engineBackend}
          onToggleBackend={() =>
            engineBackend.set(engineBackend() === "llama.cpp" ? "mlx" : "llama.cpp")
          }
          contextMode={contextMode}
          onCycleContextMode={() => {
            const order: ContextMode[] = ["16k", "32k-q8", "32k-q8q4", "64k-q4"];
            contextMode.set(order[(order.indexOf(contextMode()) + 1) % order.length]);
          }}
          specMode={specMode}
          onCycleSpecMode={() => {
            const order: SpecMode[] = ["ngram", "draft", "mtp"];
            specMode.set(order[(order.indexOf(specMode()) + 1) % order.length]);
          }}
          ecoMode={ecoMode}
          onToggleEcoMode={() => ecoMode.update((v) => !v)}
          idleUnloadMins={idleUnloadMins}
          onCycleIdleUnload={() => {
            const order = [0, 5, 10, 30];
            idleUnloadMins.set(order[(order.indexOf(idleUnloadMins()) + 1) % order.length]);
          }}
          cpuMoeOffload={cpuMoeOffload}
          onToggleCpuMoe={() => cpuMoeOffload.update((v) => !v)}
          autoRoute={autoRoute}
          onToggleAutoRoute={() => autoRoute.update((v) => !v)}
          localRag={localRag}
          onToggleLocalRag={() => localRag.update((v) => !v)}
          toolsEnabled={toolsEnabled}
          onToggleTools={() => toolsEnabled.update((v) => !v)}
          strictJson={strictJson}
          onToggleStrictJson={() => strictJson.update((v) => !v)}
          cachePrompt={cachePrompt}
          onToggleCachePrompt={() => cachePrompt.update((v) => !v)}
          onSaveKvSlot={() => {
            void saveKvSlot(baseUrl(), "stoa-slot.bin").then((ok) =>
              showNotice(ok ? "Saved KV slot to SSD" : "KV slot save failed"),
            );
          }}
          onRestoreKvSlot={() => {
            void restoreKvSlot(baseUrl(), "stoa-slot.bin").then((ok) =>
              showNotice(ok ? "Restored KV slot from SSD" : "KV slot restore failed"),
            );
          }}
          mcpUrl={mcpUrl}
          onMcpUrlChange={(v) => mcpUrl.set(v)}
          mcpConn={mcpConn}
          onConnectMcp={() => void handleConnectMcp()}
          chromeMcpConn={chromeMcpConn}
          onToggleChromeMcp={() => void handleToggleChromeMcp()}
          gatewayRunning={gatewayRunning}
          onToggleGateway={() => void handleToggleGateway()}
          baseUrl={baseUrl}
          onBaseUrlChange={(v) => baseUrl.set(v)}
          cloudConfig={cloudConfig}
          onCloudConfigChange={(patch) => {
            const next = { ...cloudConfig(), ...patch };
            cloudConfig.set(next);
            if (patch.apiKey !== undefined) {
              void saveCloudApiKeySecure(patch.apiKey);
            }
          }}
          onCheckUpdates={() => {
            void promptForUpdate().then(() => showNotice("Checked for Stoa updates"));
          }}
          onClose={() => drawerOpen.set(false)}
          onNotice={showNotice}
        />
      </If>

      <If when={desktop}>
        <QuickAskPanel
          t={t}
          open={quickAskOpen}
          onClose={() => quickAskOpen.set(false)}
          route={routeTarget}
          baseUrl={baseUrl}
          cloud={cloudConfig}
          modelName={currentModelDisplay}
        />
      </If>

      {/* Drag-and-Drop File Overlay */}
      <If when={isFileDragOver()}>
        <View
          class="absolute inset-0 items-center justify-center p-8"
          style={{ backgroundColor: "rgba(10, 108, 255, 0.10)" }}
        >
          <View class="px-6 py-4 rounded-[20px] bg-card border-2 border-accent shadow-lg items-center gap-2">
            <Icon name="paperclip" size={22} tone="accent" />
            <Text class="text-[14px] font-medium text-foreground">{t().dropFilesHint}</Text>
          </View>
        </View>
      </If>

      {/* Global ⌘K Command & Full-Text Search Palette */}
      <If when={searchOpen()}>
        <CommandPalette
          t={t}
          locale={locale}
          sessions={sessions}
          activeSessionId={activeSessionId}
          onSelectSession={(id) => activeSessionId.set(id)}
          onNewThread={() => {
            const s = makeSession();
            sessions.set([s, ...sessions()]);
            activeSessionId.set(s.id);
          }}
          onOpenModels={() => openDrawer("models")}
          onToggleWeb={() => {
            webSearchEnabled.update((v) => !v);
            showNotice(webSearchEnabled() ? "Web Search: ON" : "Web Search: OFF");
          }}
          onOpenSettings={() => openDrawer("general")}
          onClose={() => searchOpen.set(false)}
        />
      </If>

      {/* Human-in-the-Loop Tool Approval Modal */}
      <If when={Boolean(pendingApproval())}>
        <ApprovalModal t={t} pending={pendingApproval} />
      </If>
    </View>
  );
}

mount(() =>
  isDesktopPlatform() ? (
    <Window
      id="main"
      open={mainWindowOpen()}
      onClosePress={() => {
        mainWindowOpen.set(false);
      }}
      title="Stoa — Local LLM Workbench"
      titleBar={{ style: "hidden", height: 40 }}
      backdrop="sidebar"
      restoreBounds={true}
      defaultSize={{ width: 1120, height: 760 }}
      defaultPosition="center"
    >
      <App />
    </Window>
  ) : (
    <App />
  ),
);
