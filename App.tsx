import * as fs from "fs/promises";
import {
  cleanup,
  Clipboard,
  computed,
  effect,
  Image,
  mount,
  Notifications,
  signal,
  Text,
  UrlScheme,
  View,
} from "nsh";
import { Input } from "nsh/base";
import { Application, FileDialog, GlobalShortcut, Window } from "nsh/desktop";
import { promptForUpdate } from "nsh/updater";
import appIcon from "./assets/icon.png";
import { checkServerHealth, restoreKvSlot, saveKvSlot, streamChat } from "./src/client";
import {
  commandDesc,
  commandLabel,
  DEFAULT_CUSTOM_SKILLS,
  matchSlashCommands,
  resolveExactSlashCommand,
  type CustomSkill,
  type SlashCommand,
} from "./src/commands";
import { CommandPalette } from "./src/components/CommandPalette";
import { EngineDrawer, type SettingsTab } from "./src/components/EngineDrawer";
import { Icon } from "./src/components/Icon";
import { MessageList, type StreamingOverlay } from "./src/components/MessageList";
import { ScheduledPage } from "./src/components/ScheduledPage";
import { Sidebar } from "./src/components/Sidebar";
import { WorkspacePanel, type RightDockTab } from "./src/components/WorkspacePanel";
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
import {
  CURATED_TOOLS,
  executeLocalTool,
  isMutatingTool,
  MAX_AGENT_STEPS,
  RepeatCallGuard,
  spillAndCompactToolOutput,
  WEB_TOOLS,
  type ApprovalDecision,
  type ApprovalRequest,
} from "./src/harness";
import { detectDefaultLocale, getStrings, toggleLocale, type Locale } from "./src/i18n";
import { pasteClipboardImage, pickLocalImages } from "./src/images";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./src/keychain";
import {
  callMcpTool,
  connectMcpServer,
  mcpToolsToOpenAI,
  type McpServerConnection,
} from "./src/mcp";
import {
  callChromeMcpTool,
  chromeMcpToolsToOpenAI,
  connectChromeMcp,
  disconnectChromeMcp,
  isChromeMcpConnected,
  searchInConnectedChrome,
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
  applyLocalRagIfLong,
  compactConversationHistory,
  mountFileFromPath,
  pickLocalDocuments,
  retrieveFromDocuments,
  type AttachedDocument,
} from "./src/rag";
import { recommendRoute } from "./src/router";
import { isContextOverflowError, maskSecretsForCloud } from "./src/secret-mask";
import { exportSessionToMarkdown, forkSessionAtMessage } from "./src/session-utils";
import { loadPersistedState, savePersistedState } from "./src/storage";
import { createStreamPacer } from "./src/stream-smooth";
import { clearSystemBars, syncSystemBars } from "./src/system-bar";
import { parseStoaUrl } from "./src/url-handler";
import { applyThemePreference, getMonoFontFamily, type ThemePreference } from "./src/theme";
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
  ToolCallRecord,
  WebSource,
} from "./src/types";
import { recordAndTranscribeOffline, speakOffline, stopSpeaking } from "./src/voice";
import { buildWebGroundingContext, rewriteSearchQuery } from "./src/web";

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

  function cleanModelDisplayName(raw: string): string {
    const lower = raw.toLowerCase();
    const matched = allModels().find(
      (m) =>
        lower.includes(m.id.toLowerCase()) ||
        lower.includes(m.name.toLowerCase()) ||
        (m.hfFileHint && lower.includes(m.hfFileHint.toLowerCase())),
    );
    if (matched) return matched.name;
    return raw
      .replace(/\.gguf$/i, "")
      .replace(/-(Uncensored|HauhauCS|Aggressive|Balanced|Instruct|Heretic|GGUF|Q\d_[A-Z0-9_]+|IQ\d_[A-Z0-9_]+)+/gi, "")
      .replace(/[-_]+$/, "")
      .trim() || raw;
  }

  const currentModelDisplay = computed(() => {
    if (routeTarget() === "cloud") return cloudConfig().model;
    const running = allModels().find((m) => m.id === runningModelId());
    if (running) return running.name;
    if (status().state === "online" && status().modelName) {
      return cleanModelDisplayName(status().modelName);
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

    const assistantMsg: ChatMessage = { id: nextId("msg"), role: "assistant", content: "" };
    updateSession(sessionId, (s) => ({ ...s, messages: [...s.messages, assistantMsg] }));
    isGenerating.set(true);
    activeAbort = new AbortController();

    let promptToSend = userText;
    if (localRag() && attachedDocs().length > 0) {
      const rag = retrieveFromDocuments(attachedDocs(), userText, 5);
      if (rag.contextBlock) {
        promptToSend = `${rag.contextBlock}\n\nUser request:\n${userText}`;
        showNotice(`Local RAG: ${rag.keptChunks}/${rag.totalChunks} file chunks`);
      }
    } else if (localRag()) {
      const rag = applyLocalRagIfLong(userText);
      if (rag.compacted) {
        promptToSend = rag.prompt;
        showNotice(`Local RAG: ${rag.keptChunks}/${rag.totalChunks} chunks`);
      }
    }

    let groundedSources: WebSource[] = [];
    // Proactive Search-Then-Inject Web Grounding with LLM Query Rewrite
    if (webSearchEnabled()) {
      try {
        const queryBaseUrl = routeTarget() === "cloud" ? cloudConfig().baseUrl : baseUrl();
        const queryApiKey = routeTarget() === "cloud" ? cloudConfig().apiKey : undefined;
        const queryModelId = routeTarget() === "cloud" ? cloudConfig().model : undefined;
        const rewritten = await rewriteSearchQuery({
          baseUrl: queryBaseUrl,
          apiKey: queryApiKey,
          modelId: queryModelId,
          recentTurns: session.messages.slice(-5, -1).filter((m) => m.content.trim().length > 0),
          userText,
          hasWorkspace: Boolean(workspaceDir()),
        });
        if (rewritten) {
          showNotice(
            locale() === "zh" ? `正在联网检索：${rewritten}` : `Searching: ${rewritten}`,
          );
          const grounded = await buildWebGroundingContext(
            rewritten,
            isChromeMcpConnected() ? searchInConnectedChrome : undefined,
          );
          if (grounded.contextBlock) {
            groundedSources = grounded.sources;
            promptToSend = `${grounded.contextBlock}\n\nUser request:\n${promptToSend}`;
            updateSession(sessionId, (s) => ({
              ...s,
              messages: s.messages.map((m) =>
                m.id === assistantMsg.id ? { ...m, sources: groundedSources } : m,
              ),
            }));
            showNotice(
              locale() === "zh"
                ? grounded.provider === "weather"
                  ? "已获取实时气象数据"
                  : grounded.provider === "market"
                    ? "已获取实时股市行情"
                    : grounded.provider === "chrome"
                      ? `已通过本地 Chrome 检索 ${grounded.sources.length} 条结果`
                      : `已联网检索 ${grounded.sources.length} 条结果`
                : grounded.provider === "weather"
                  ? "Live weather grounded"
                  : grounded.provider === "market"
                    ? "Live market quotes grounded"
                    : grounded.provider === "chrome"
                      ? `Searched via Local Chrome (${grounded.sources.length} results)`
                      : `Grounded with ${grounded.sources.length} web results`,
            );
          }
        }
      } catch {
        // Offline or network timeout — proceed with local inference seamlessly
      }
    }

    let effectiveRoute: RouteTarget = routeTarget();
    if (autoRoute()) {
      const rec = recommendRoute(userText, images.length > 0);
      enableThinking.set(rec.enableThinking);
      maxTokens.set(rec.maxTokens);
      if (rec.suggestedRoute === "cloud" && cloudConfig().apiKey) {
        effectiveRoute = "cloud";
      }
    }

    // Secret masking before outbound Cloud API requests
    if (effectiveRoute === "cloud") {
      const masked = maskSecretsForCloud(promptToSend);
      if (masked.maskedCount > 0) {
        promptToSend = masked.text;
        showNotice(
          locale() === "zh"
            ? `已自动脱敏 ${masked.maskedCount} 处敏感密钥后再发送至云端`
            : `Masked ${masked.maskedCount} secret(s) before Cloud send`,
        );
      }
    }

    const history = compactConversationHistory(session.messages);
    const messagesForApi: ChatMessage[] = [
      ...history.slice(0, -1),
      { ...history[history.length - 1], content: promptToSend, images },
    ];

    const conn = mcpConn();
    const chromeConn = chromeMcpConn();
    const openAiTools = [
      ...(webSearchEnabled() ? WEB_TOOLS : []),
      ...(toolsEnabled() ? CURATED_TOOLS : []),
      ...(conn ? mcpToolsToOpenAI(conn.tools) : []),
      ...(chromeConn ? chromeMcpToolsToOpenAI(chromeConn.tools) : []),
    ];

    const targetBaseUrl = effectiveRoute === "cloud" ? cloudConfig().baseUrl : baseUrl();
    const apiKey = effectiveRoute === "cloud" ? cloudConfig().apiKey : undefined;
    const modelId = effectiveRoute === "cloud" ? cloudConfig().model : undefined;

    const wsDir = workspaceDir();
    const wsContext = wsDir
      ? `\n\n[Bound Local Workspace]\nDirectory: ${wsDir}\nTop-level entries (${workspaceFiles().length}): ${workspaceFiles().join(", ")}\nYou can inspect files in this workspace using list_directory and read_text_file.`
      : "";
    const activeMemories = memories().filter((m) => m.enabled);
    const memoryContext =
      activeMemories.length > 0
        ? `\n\n[User Long-Term Memory]\n${activeMemories.map((m) => `- ${m.content}`).join("\n")}`
        : "";
    const effectiveSystem = `${customSystemPrompt().trim() || systemPrompt()}${memoryContext}${wsContext}`;

    let streamedContent = "";
    let streamedReasoning = "";
    streamingOverlay.set({ msgId: assistantMsg.id, content: "", reasoning: "" });

    const pacer = createStreamPacer((contentDelta, reasoningDelta) => {
      streamedContent += contentDelta;
      streamedReasoning += reasoningDelta;
      streamingOverlay.set({
        msgId: assistantMsg.id,
        content: streamedContent,
        reasoning: streamedReasoning,
      });
    }, 40);

    const invokeStream = async (
      hist: ChatMessage[],
      extra?: Array<Record<string, unknown>>,
      allowTools = true,
    ) => {
      try {
        const result = await streamChat({
          route: effectiveRoute,
          baseUrl: targetBaseUrl,
          apiKey,
          modelId,
          history: hist,
          extraMessages: extra,
          systemPrompt: effectiveSystem,
          enableThinking: enableThinking(),
          cachePrompt: cachePrompt(),
          strictJson: strictJson(),
          maxTokens: maxTokens(),
          temperature: temperature(),
          tools: allowTools && openAiTools.length > 0 ? openAiTools : undefined,
          signal: activeAbort!.signal,
          onDelta: (delta) => {
            pacer.push(delta.content ?? "", delta.reasoning ?? "");
          },
        });
        pacer.flushAll();
        return result;
      } catch (err) {
        pacer.flushAll();
        throw err;
      }
    };

    try {
      let res;
      try {
        res = await invokeStream(messagesForApi);
      } catch (firstErr) {
        const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        // Two-phase compaction: on context overflow, aggressively compact and retry in-place
        if (isContextOverflowError(firstMsg) && messagesForApi.length > 2) {
          showNotice(
            locale() === "zh"
              ? "上下文超限，已自动压缩历史并重试…"
              : "Context overflow — auto-compacting history and retrying…",
          );
          const compacted = compactConversationHistory(messagesForApi, 2000, 2);
          updateSession(sessionId, (s) => ({
            ...s,
            messages: s.messages.map((m) =>
              m.id === assistantMsg.id ? { ...m, content: "", reasoning: "" } : m,
            ),
          }));
          res = await invokeStream(compacted);
        } else {
          throw firstErr;
        }
      }

      // Autonomous N-step Agent Loop (up to MAX_AGENT_STEPS with RepeatCallGuard, Spill & Approval)
      const guard = new RepeatCallGuard();
      const extraMessages: Array<Record<string, unknown>> = [];
      const executedTools: ToolCallRecord[] = [];
      let currentRes = res;
      let step = 0;

      while (currentRes.toolCalls && currentRes.toolCalls.length > 0 && step < MAX_AGENT_STEPS) {
        step++;
        extraMessages.push({
          role: "assistant",
          content: null,
          tool_calls: currentRes.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: tc.args },
          })),
        });

        for (const tc of currentRes.toolCalls) {
          const check = guard.check(tc.name, tc.args);
          let output: string;
          if (check.repeated && check.advisory) {
            output = check.advisory;
          } else {
            let approved = true;
            if (isMutatingTool(tc.name)) {
              const mode = permissionMode();
              if (mode === "readonly") {
                approved = false;
              } else if (mode === "ask") {
                const formatApprovalDetail = (name: string, raw: string) => {
                  try {
                    const parsed = JSON.parse(raw) as Record<string, unknown>;
                    if (name === "run_shell") return `$ ${String(parsed.command ?? "")}`;
                    if (name === "run_applescript") return String(parsed.script ?? "").slice(0, 600);
                    if (name === "open_app_or_url") return `open ${String(parsed.target ?? "")}`;
                    if (name === "write_text_file") {
                      const p = String(parsed.path ?? "");
                      const c = String(parsed.content ?? "");
                      const lines = c.split(/\r?\n/).length;
                      return `File: ${p} (${lines} lines, ${c.length} bytes)\n\n${c.slice(0, 520)}${c.length > 520 ? "\n…" : ""}`;
                    }
                  } catch {
                    // fallback
                  }
                  return raw.slice(0, 600);
                };
                const decision = await requestToolApproval({
                  toolName: tc.name,
                  summary:
                    tc.name === "run_shell"
                      ? "Run shell command"
                      : tc.name === "run_applescript"
                        ? "Run AppleScript"
                        : tc.name === "open_app_or_url"
                          ? "Open app or URL"
                          : "Write local file",
                  detail: formatApprovalDetail(tc.name, tc.args),
                });
                approved = decision !== "deny";
              }
            }
            if (!approved) {
              output =
                permissionMode() === "readonly"
                  ? `Blocked: Stoa is in Read-Only permission mode ("${tc.name}" denied).`
                  : `User denied execution of "${tc.name}". Continue without running this tool.`;
            } else {
              const isMcp = tc.name.startsWith("mcp__") && conn !== null;
              const isChrome = tc.name.startsWith("chrome__") && chromeConn !== null;
              const rawOut = isMcp
                ? await callMcpTool(conn.url, tc.name, tc.args)
                : isChrome
                  ? await callChromeMcpTool(tc.name, tc.args)
                  : await executeLocalTool(tc.name, tc.args, workspaceDir() || undefined);
              output = await spillAndCompactToolOutput(tc.name, rawOut);
            }
          }
          executedTools.push({
            id: tc.id || nextId("tc"),
            name: tc.name,
            args: tc.args,
            result: output,
          });
          updateSession(sessionId, (s) => ({
            ...s,
            messages: s.messages.map((m) =>
              m.id === assistantMsg.id ? { ...m, toolCalls: [...executedTools] } : m,
            ),
          }));
          extraMessages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.name,
            content: output,
          });
        }

        const allowMoreTools = step < MAX_AGENT_STEPS - 1;
        currentRes = await invokeStream(messagesForApi, extraMessages, allowMoreTools);
      }

      updateSession(sessionId, (s) => ({
        ...s,
        updatedAt: Date.now(),
        messages: s.messages.map((m) =>
          m.id === assistantMsg.id
            ? {
                ...m,
                content: streamedContent,
                reasoning: streamedReasoning || undefined,
                toolCalls: executedTools.length > 0 ? executedTools : m.toolCalls,
                metrics: currentRes.metrics,
              }
            : m,
        ),
      }));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateSession(sessionId, (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === assistantMsg.id
            ? {
                ...m,
                content: streamedContent || `Error: ${msg}`,
                reasoning: streamedReasoning || undefined,
              }
            : m,
        ),
      }));
    } finally {
      pacer.flushAll();
      if (streamedContent || streamedReasoning) {
        updateSession(sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id
              ? {
                  ...m,
                  content: m.content || streamedContent,
                  reasoning: m.reasoning || streamedReasoning || undefined,
                }
              : m,
          ),
        }));
      }
      streamingOverlay.set(null);
      isGenerating.set(false);
      activeAbort = null;
      lastActivityAt = Date.now();
      const latest = sessions().find((s) => s.id === sessionId)?.messages.slice(-1)[0];
      if (latest && latest.role === "assistant" && latest.content) {
        notifyIfBackground("Stoa · Reply Ready", latest.content);
      }
      // Drain next queued follow-up prompt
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
    const shortcut = "mod+shift+k";
    let unsubUrl: (() => void) | undefined;
    let unsubFiles: (() => void) | undefined;
    let unsubNotif: (() => void) | undefined;
    let unsubReopen: (() => void) | undefined;

    try {
      unsubReopen = Application.on("reopen", () => {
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
      });
    } catch {
      // ignore in headless test runner
    }

    try {
      void GlobalShortcut.register(shortcut, () => {
        quickAskOpen.update((v) => !v);
      });
    } catch {
      // ignore in headless test runner
    }
    try {
      unsubUrl = UrlScheme.on("open", (e) => {
        const parsed = parseStoaUrl(e.url);
        if (parsed.action === "quick-ask") {
          quickAskOpen.set(true);
        } else if (parsed.action === "new") {
          const s = makeSession();
          sessions.set([s, ...sessions()]);
          activeSessionId.set(s.id);
          Window.get("main")?.focus();
        } else if (parsed.action === "ask") {
          Window.get("main")?.focus();
          if (parsed.query) {
            void sendPrompt(parsed.query);
          }
        }
      });
    } catch {
      // ignore in headless test runner
    }
    try {
      unsubFiles = Application.on("openFiles", (e) => {
        void (async () => {
          const mounted: AttachedDocument[] = [];
          for (const filePath of e.paths) {
            if (filePath.toLowerCase().endsWith(".gguf")) {
              await handleImportLocalGgufPath(filePath);
              continue;
            }
            const doc = await mountFileFromPath(filePath);
            if (doc) mounted.push(doc);
          }
          if (mounted.length > 0) {
            attachedDocs.update((list) => [...list, ...mounted]);
            Window.get("main")?.focus();
            showNotice(`Mounted ${mounted.length} file(s) from Finder for Local RAG`);
          }
        })();
      });
    } catch {
      // ignore in headless test runner
    }
    try {
      unsubNotif = Notifications.on("press", () => {
        Window.get("main")?.focus();
      });
    } catch {
      // ignore in headless test runner
    }

    cleanup(() => {
      unsubUrl?.();
      unsubFiles?.();
      unsubNotif?.();
      unsubReopen?.();
      try {
        void GlobalShortcut.unregister(shortcut);
      } catch {
        // ignore
      }
      clearSystemBars();
      stopSpeaking();
      disconnectChromeMcp();
      stopLocalGateway();
      stopManagedEngine();
    });
  });

  const activeSettingsCount = computed(() => {
    let n = 0;
    if (engineBackend() === "mlx") n++;
    if (contextMode() !== "16k") n++;
    if (ecoMode()) n++;
    if (autoRoute()) n++;
    if (localRag()) n++;
    if (toolsEnabled()) n++;
    if (strictJson()) n++;
    if (mcpConn()) n++;
    if (gatewayRunning()) n++;
    return n;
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
    <View class="max-w-[680px] w-full self-center flex-col gap-2 relative">
      {/* Queued Follow-Up Bar */}
      <If when={queuedPrompts().length > 0}>
        <View class="rounded-[12px] bg-secondary border border-border px-3 py-2 flex-row items-center justify-between gap-2">
          <Text class="flex-1 text-[12px] text-foreground" style={{ numberOfLines: 1 }}>
            {t().queuedLabel} ({queuedPrompts().length}): {queuedPrompts()[0]}
          </Text>
          <View class="flex-row items-center gap-1.5">
            <View
              role="button"
              class="px-2 py-0.5 rounded-[6px] bg-primary"
              onPress={handleSteerNow}
            >
              <Text class="text-[11px] font-medium text-primary-foreground">{t().steerNow}</Text>
            </View>
            <View
              role="button"
              class="px-1.5 py-0.5"
              onPress={() => queuedPrompts.set([])}
            >
              <Text class="text-[12px] text-muted-foreground">×</Text>
            </View>
          </View>
        </View>
      </If>

      {/* Inline `@file` Reference Picker (floating overlay — zero layout shift) */}
      <If when={atMentionMatches().length > 0}>
        <View class="absolute bottom-full left-0 right-0 mb-2 rounded-[14px] bg-card border border-border shadow-xl p-1 flex-col">
          <Each of={atMentionMatches()}>
            {(item) => (
              <View
                role="button"
                class="px-3 py-1.5 rounded-[8px] hover:bg-muted/80 active:bg-muted flex-row items-center justify-between gap-2"
                onPress={() => insertAtMention(item())}
              >
                <View class="flex-row items-center gap-2">
                  <Icon name="paperclip" size={12} tone="muted" />
                  <Text class="text-[12px] font-medium text-foreground">@{item().label}</Text>
                </View>
                <Text class="text-[11px] text-muted-foreground">
                  {item().attached ? "RAG" : "Workspace"}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Inline `/` Slash Command Menu (floating overlay — zero layout shift) */}
      <If when={slashMatches().length > 0}>
        <View class="absolute bottom-full left-0 right-0 mb-2 rounded-[14px] bg-card border border-border shadow-xl p-1 flex-col">
          <Each of={slashMatches()}>
            {(cmd) => (
              <View
                role="button"
                class="px-3 py-2 rounded-[8px] hover:bg-muted/80 active:bg-muted flex-row items-center justify-between gap-3 transition-colors"
                onPress={() => executeSlashCommand(cmd())}
              >
                <View class="flex-row items-center gap-2.5">
                  <Icon name={cmd().icon} size={13} tone="muted" />
                  <Text
                    class="text-[12px] font-medium text-foreground"
                    style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                  >
                    {cmd().command}
                  </Text>
                  <Text class="text-[12px] text-muted-foreground">
                    {commandLabel(cmd(), locale())}
                  </Text>
                </View>
                <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {commandDesc(cmd(), locale())}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>

      {/* Inline Lightweight Model & Mode Popover (zero heavy Settings dialog) */}
      <If when={modelMenuOpen()}>
        <View class="absolute bottom-full left-10 mb-2 w-[280px] rounded-[16px] bg-card border border-border shadow-xl p-1.5 flex-col gap-0.5">
          <Text class="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
            {locale() === "zh" ? "快速切换模型" : "Quick Model Switch"}
          </Text>
          <Each of={allModels().slice(0, 5)}>
            {(m) => {
              const isRun = () => routeTarget() === "local" && runningModelId() === m().id;
              const isCached = () => Boolean(cachedModels()[m().id]);
              return (
                <View
                  role="button"
                  class={`px-2.5 py-2 rounded-[10px] flex-row items-center justify-between gap-2 transition-colors ${
                    isRun() ? "bg-muted" : "hover:bg-muted/70"
                  }`}
                  onPress={() => {
                    modelMenuOpen.set(false);
                    routeTarget.set("local");
                    if (!isRun()) void handleStartModel(m());
                  }}
                >
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <View
                      class="w-1.5 h-1.5 rounded-full"
                      style={{
                        backgroundColor: isRun() ? "#28a948" : isCached() ? "#0a6cff" : "#8a8a94",
                      }}
                    />
                    <Text class="text-[12.5px] font-medium text-foreground" style={{ numberOfLines: 1 }}>
                      {m().name}
                    </Text>
                  </View>
                  <Text class="text-[11px] text-muted-foreground">{m().sizeLabel}</Text>
                </View>
              );
            }}
          </Each>
          <View
            role="button"
            class={`px-2.5 py-2 rounded-[10px] flex-row items-center justify-between transition-colors ${
              routeTarget() === "cloud" ? "bg-muted" : "hover:bg-muted/70"
            }`}
            onPress={() => {
              modelMenuOpen.set(false);
              routeTarget.set("cloud");
            }}
          >
            <Text class="text-[12.5px] text-foreground">
              {t().cloud} · {cloudConfig().model}
            </Text>
            <If when={routeTarget() === "cloud"}>
              <Text class="text-[11px] text-accent">✓</Text>
            </If>
          </View>
          <View class="h-[1px] bg-border my-1" />
          <View
            role="button"
            class="px-2.5 py-1.5 rounded-[10px] hover:bg-muted/70 flex-row items-center justify-between"
            onPress={() => {
              modelMenuOpen.set(false);
              openDrawer("models");
            }}
          >
            <Text class="text-[12px] text-muted-foreground">
              {locale() === "zh" ? "管理全部模型 / 导入 GGUF…" : "Manage All Models / Import GGUF…"}
            </Text>
          </View>
        </View>
      </If>

      {/* Sculptural `+` Attachments & Tools Popover (floating overlay — zero layout shift) */}
      <If when={plusMenuOpen()}>
        <View class="absolute bottom-full left-0 mb-2 w-[264px] rounded-[16px] bg-card border border-border shadow-xl p-1.5 flex-col gap-0.5">
          <If when={desktop}>
            <View
              role="button"
              class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between gap-2 transition-colors"
              onPress={() => {
                plusMenuOpen.set(false);
                void handleChooseWorkspaceDir();
              }}
            >
              <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                <Icon name="folder" size={14} tone={workspaceDir() ? "accent" : "muted"} />
                <Text class="text-[13px] text-foreground" style={{ numberOfLines: 1 }}>
                  {workspaceDir()
                    ? workspaceDir().split(/[/\\]/).pop() ?? workspaceDir()
                    : locale() === "zh"
                      ? "打开本地目录 (⌘O)"
                      : "Open Local Folder (⌘O)"}
                </Text>
              </View>
              <If when={Boolean(workspaceDir())}>
                <Text class="text-[11px] text-accent">
                  {workspaceFiles().length} {locale() === "zh" ? "项" : "files"}
                </Text>
              </If>
            </View>
          </If>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              plusMenuOpen.set(false);
              void pickLocalDocuments().then((picked) => {
                if (picked.length > 0) {
                  attachedDocs.update((list) => [...list, ...picked]);
                  showNotice(`Mounted ${picked.length} local file(s) for RAG`);
                }
              });
            }}
          >
            <Icon name="paperclip" size={14} tone="muted" />
            <Text class="text-[13px] text-foreground">
              {locale() === "zh" ? "添加文件 (PDF / DOCX / 代码)" : "Attach Files (PDF / DOCX / Code)"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              plusMenuOpen.set(false);
              void pickLocalImages().then((picked) => {
                if (picked.length > 0) pendingImages.update((list) => [...list, ...picked]);
              });
            }}
          >
            <Icon name="image" size={14} tone="muted" />
            <Text class="text-[13px] text-foreground">
              {locale() === "zh" ? "添加图片 (离线识图)" : "Attach Images"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              plusMenuOpen.set(false);
              void pasteClipboardImage().then((img) => {
                if (img) pendingImages.update((list) => [...list, img]);
                else showNotice(locale() === "zh" ? "剪贴板中未检测到图片" : "No image in clipboard");
              });
            }}
          >
            <Icon name="copy" size={14} tone="muted" />
            <Text class="text-[13px] text-foreground">
              {locale() === "zh" ? "粘贴剪贴板截图" : "Paste Screenshot"}
            </Text>
          </View>
          <View class="h-[1px] bg-border my-1" />
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={() => {
              webSearchEnabled.update((v) => !v);
            }}
          >
            <View class="flex-row items-center gap-2.5">
              <Icon name="plug" size={14} tone={webSearchEnabled() ? "accent" : "muted"} />
              <Text class="text-[13px] text-foreground">
                {locale() === "zh" ? "实时联网搜索" : "Live Web Search"}
              </Text>
            </View>
            <Text
              class={`text-[11.5px] font-medium ${
                webSearchEnabled() ? "text-accent" : "text-muted-foreground"
              }`}
            >
              {webSearchEnabled() ? "ON" : "OFF"}
            </Text>
          </View>
          <If when={desktop}>
            <View
              role="button"
              class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
              onPress={() => {
                plusMenuOpen.set(false);
                void handleToggleChromeMcp();
              }}
            >
              <View class="flex-row items-center gap-2.5">
                <Icon name="cpu" size={14} tone={chromeMcpConn() ? "accent" : "muted"} />
                <Text class="text-[13px] text-foreground">
                  {locale() === "zh" ? "连接本地 Chrome (MCP)" : "Local Chrome (MCP)"}
                </Text>
              </View>
              <Text
                class={`text-[11.5px] font-medium ${
                  chromeMcpConn() ? "text-accent" : "text-muted-foreground"
                }`}
              >
                {chromeMcpConn() ? "ON" : "OFF"}
              </Text>
            </View>
          </If>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center justify-between transition-colors"
            onPress={() => {
              enableThinking.update((v) => !v);
            }}
          >
            <View class="flex-row items-center gap-2.5">
              <Icon name="sparkles" size={14} tone={enableThinking() ? "accent" : "muted"} />
              <Text class="text-[13px] text-foreground">{t().thinkingOn}</Text>
            </View>
            <Text
              class={`text-[11.5px] font-medium ${
                enableThinking() ? "text-accent" : "text-muted-foreground"
              }`}
            >
              {enableThinking() ? "ON" : "OFF"}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] hover:bg-muted/80 flex-row items-center gap-2.5 transition-colors"
            onPress={() => {
              plusMenuOpen.set(false);
              draft.set("/");
            }}
          >
            <Icon name="pen-line" size={14} tone="muted" />
            <Text class="text-[13px] text-foreground">
              {locale() === "zh" ? "使用 / 快捷技能…" : "Use / Skill…"}
            </Text>
          </View>
        </View>
      </If>

      <View class="w-full rounded-[20px] bg-card border border-border shadow-md px-4 pt-3.5 pb-3">
      <If when={attachedDocs().length > 0 || pendingImages().length > 0}>
        <View class="flex-row flex-wrap gap-1.5 mb-2.5">
          <Each of={attachedDocs()}>
            {(doc) => (
              <View class="px-2.5 py-1 rounded-[8px] bg-muted flex-row items-center gap-1.5">
                <Icon name="paperclip" size={12} tone="muted" />
                <Text class="text-[12px] text-foreground">
                  {doc().name} ({Math.ceil(doc().chars / 1000)}k)
                </Text>
                <View
                  role="button"
                  onPress={() =>
                    attachedDocs.update((list) => list.filter((d) => d.id !== doc().id))
                  }
                >
                  <Text class="text-[12px] text-muted-foreground">×</Text>
                </View>
              </View>
            )}
          </Each>
          <Each of={pendingImages()}>
            {(img) => (
              <View class="flex-row items-center gap-1.5 px-2 py-1 rounded-[8px] bg-muted">
                <Image src={img().dataUrl} class="w-[18px] h-[18px] rounded-[4px]" />
                <Text class="text-[12px] text-foreground">{img().name}</Text>
                <View
                  role="button"
                  onPress={() =>
                    pendingImages.update((list) => list.filter((i) => i.id !== img().id))
                  }
                >
                  <Text class="text-[12px] text-muted-foreground">×</Text>
                </View>
              </View>
            )}
          </Each>
        </View>
      </If>

      <Input
        multiline
        submitBehavior="submit"
        class="w-full min-h-[36px] max-h-[150px] py-1 bg-transparent text-[14px] text-foreground"
        placeholder={t().composerPlaceholder}
        value={draft()}
        onChange={(e) => draft.set(e.value)}
        onSubmit={() => void sendPrompt()}
      />

      <View class="flex-row items-center justify-between pt-3">
        {/* Sculptural 2+2 Composer Bottom Axis: `+` menu + single authoritative Model/Mode capsule */}
        <View class="flex-row items-center gap-2">
          <View
            role="button"
            class={`w-8 h-8 rounded-full border items-center justify-center transition-all duration-150 active:scale-[0.92] ${
              plusMenuOpen()
                ? "bg-muted border-foreground/20"
                : "bg-muted/70 border-transparent hover:bg-muted"
            }`}
            onPress={() => plusMenuOpen.update((v) => !v)}
          >
            <Icon name="plus" size={15} tone="foreground" />
          </View>

          <View
            role="button"
            class="h-8 px-3 rounded-full bg-secondary hover:bg-muted/80 hover:border-foreground/20 active:scale-[0.97] border border-border flex-row items-center gap-1.5 transition-all duration-150"
            onPress={() => {
              plusMenuOpen.set(false);
              modelMenuOpen.update((v) => !v);
            }}
          >
            <View
              class="w-1.5 h-1.5 rounded-full"
              style={{
                backgroundColor:
                  status().state === "online" || routeTarget() === "cloud"
                    ? "#28a948"
                    : "#8a8a94",
              }}
            />
            <Text class="text-[12.5px] font-medium text-foreground">
              {currentModelDisplay()}
            </Text>
            <If when={enableThinking()}>
              <Text class="text-[11.5px] text-accent">· {t().thinkingOn}</Text>
            </If>
            <If when={webSearchEnabled()}>
              <Text class="text-[11.5px] text-muted-foreground">· {t().webSearch}</Text>
            </If>
          </View>

          <If when={desktop}>
            <View
              role="button"
              class={`h-8 px-2.5 rounded-full border flex-row items-center gap-1.5 transition-all duration-150 active:scale-[0.97] ${
                workspaceDir()
                  ? "bg-secondary border-border hover:bg-muted/80"
                  : "bg-transparent border-border/70 hover:bg-muted/60"
              }`}
              onPress={() => void handleChooseWorkspaceDir()}
            >
              <Icon name="folder" size={13} tone={workspaceDir() ? "accent" : "muted"} />
              <Text
                class={`text-[12px] max-w-[130px] ${
                  workspaceDir() ? "font-medium text-foreground" : "text-muted-foreground"
                }`}
                style={{ numberOfLines: 1 }}
              >
                {workspaceDir()
                  ? workspaceDir().split(/[/\\]/).pop() ?? workspaceDir()
                  : locale() === "zh"
                    ? "选择目录"
                    : "Folder"}
              </Text>
              <If when={Boolean(workspaceDir())}>
                <View
                  role="button"
                  class="pl-0.5 opacity-60 hover:opacity-100"
                  onPress={() => {
                    workspaceDir.set("");
                    workspaceFiles.set([]);
                  }}
                >
                  <Text class="text-[12px] text-muted-foreground">×</Text>
                </View>
              </If>
            </View>
          </If>
        </View>

        <View class="flex-row items-center gap-1.5">
          <If when={desktop}>
            <View
              role="button"
              class={`w-8 h-8 rounded-full items-center justify-center transition-all duration-150 active:scale-[0.92] ${
                isRecordingVoice()
                  ? "bg-destructive"
                  : "bg-muted/70 hover:bg-muted"
              }`}
              onPress={() => void handleVoiceInput()}
            >
              <Icon
                name="mic"
                size={14}
                tone={isRecordingVoice() ? "destructive-foreground" : "muted"}
              />
            </View>
          </If>

          <View
            role="button"
            class={`w-8 h-8 rounded-full items-center justify-center transition-all duration-150 active:scale-[0.92] ${
              isGenerating()
                ? "bg-destructive hover:opacity-90"
                : canSend()
                  ? "bg-primary hover:opacity-90"
                  : "bg-muted"
            }`}
            onPress={() => {
              if (isGenerating()) activeAbort?.abort();
              else if (canSend()) void sendPrompt();
            }}
          >
            <Icon
              name={isGenerating() ? "square" : "arrow-up"}
              size={14}
              tone={isGenerating() || canSend() ? "primary-foreground" : "muted"}
            />
          </View>
        </View>
      </View>
      </View>
    </View>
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
        {/* Shared Top Bar Axis (aligned with Sidebar pt-10) */}
        <View class="px-5 pt-10 pb-2.5 flex-row items-center justify-between gap-2">
          <View class="flex-1 min-w-0 flex-row items-center gap-2">
            <View
              role="button"
              class="w-7 h-7 rounded-[10px] bg-muted/70 hover:bg-muted active:scale-[0.93] items-center justify-center transition-all duration-150"
              onPress={() => sidebarOpen.update((v) => !v)}
            >
              <Icon name="panel-left" size={14} tone="foreground" />
            </View>

            <If when={!isEmptyThread()}>
              <Text class="text-[13px] font-medium text-foreground px-1" style={{ numberOfLines: 1 }}>
                {activeSession().title}
              </Text>
            </If>

            <If when={isGenerating()}>
              <View class="px-2 py-0.5 rounded-[8px] bg-muted flex-row items-center gap-1.5">
                <View class="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: "#0a6cff" }} />
                <Text class="text-[11px] text-muted-foreground">
                  {t().streamingLabel}
                  {progressDots()}
                </Text>
              </View>
            </If>
          </View>

          <View class="flex-row items-center gap-2">
            <If when={engineRssMb() !== null}>
              <View
                role="button"
                class="px-2 py-1 rounded-[8px] bg-secondary border border-border hover:bg-muted/70 transition-colors"
                onPress={() => openDrawer("models")}
              >
                <Text
                  class="text-[11px] text-muted-foreground"
                  style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                >
                  {((engineRssMb() ?? 0) / 1024).toFixed(1)} GB RAM
                </Text>
              </View>
            </If>

            <If when={Boolean(contextOccupancyLabel())}>
              <View
                role="button"
                class="px-2 py-1 rounded-[8px] bg-secondary border border-border hover:bg-muted/70 transition-colors"
                onPress={() => openDrawer("advanced")}
              >
                <Text
                  class="text-[11px] text-muted-foreground"
                  style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                >
                  {contextOccupancyLabel()}
                </Text>
              </View>
            </If>

            <If when={desktop && Boolean(workspaceDir())}>
              <View
                role="button"
                class={`w-7 h-7 rounded-[8px] border items-center justify-center transition-all duration-150 active:scale-[0.93] ${
                  workspacePanelOpen()
                    ? "bg-primary border-primary"
                    : "bg-secondary border-border hover:bg-muted/70"
                }`}
                onPress={() => workspacePanelOpen.update((v) => !v)}
              >
                <Icon
                  name="folder"
                  size={14}
                  tone={workspacePanelOpen() ? "primary-foreground" : "muted"}
                />
              </View>
            </If>

            <View
              role="button"
              accessibilityLabel="Settings"
              class={`w-7 h-7 rounded-[8px] border items-center justify-center transition-colors ${
                drawerOpen() && drawerTab() !== "models"
                  ? "bg-primary border-primary"
                  : "bg-secondary border-border hover:bg-muted/70"
              }`}
              onPress={() => openDrawer("general")}
            >
              <Icon
                name="settings"
                size={14}
                tone={drawerOpen() && drawerTab() !== "models" ? "primary-foreground" : "muted"}
              />
            </View>
          </View>
        </View>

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
              {/* Optically Centered Home Stage */}
              <View class="flex-1 items-center justify-center px-6 pb-16">
                <View class="w-full max-w-[680px] items-center">
                  <Image src={appIcon} class="w-[46px] h-[46px] rounded-[12px] mb-4" />
                  <Text class="text-[24px] font-medium text-foreground mb-1.5">
                    {t().welcomeTitle}
                  </Text>
                  <Text class="text-[13px] text-muted-foreground mb-7">
                    {t().welcomeSub}
                  </Text>

                  {renderComposer()}

                  {/* Feather-light R8 Starter Controls with Lucide monochrome icons */}
                  <View class="flex-row flex-wrap items-center justify-center gap-2 mt-4">
                    <Each of={t().starterChips}>
                      {(chip) => (
                        <View
                          role="button"
                          class="px-3 py-1.5 rounded-[10px] bg-secondary border border-border hover:bg-muted/80 hover:border-foreground/20 active:scale-[0.97] flex-row items-center gap-1.5 transition-all duration-150"
                          onPress={() => {
                            if (chip().prompt.endsWith("\n\n")) {
                              draft.set(chip().prompt);
                            } else {
                              void sendPrompt(chip().prompt);
                            }
                          }}
                        >
                          <Icon name={chip().icon} size={13} tone="muted" />
                          <Text class="text-[12px] text-foreground">{chip().label}</Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              </View>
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
        <View class="absolute inset-0 items-center justify-center p-6">
          <View
            class="absolute inset-0"
            style={{ backgroundColor: "rgba(0, 0, 0, 0.35)" }}
          />
          <View class="w-[460px] max-w-full rounded-[20px] bg-background border border-border shadow-2xl p-5 flex-col gap-3">
            <View class="flex-row items-center gap-2">
              <Icon name="terminal" size={16} tone="accent" />
              <Text class="text-[15px] font-medium text-foreground">{t().approvalTitle}</Text>
            </View>
            <Text class="text-[13px] text-muted-foreground">
              {pendingApproval()?.req.summary} ({pendingApproval()?.req.toolName})
            </Text>
            <View class="p-3 rounded-[12px] bg-secondary border border-border">
              <Text
                class="text-[12px] text-foreground"
                style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
              >
                {pendingApproval()?.req.detail ?? ""}
              </Text>
            </View>
            <View class="flex-row justify-end gap-2 pt-1">
              <View
                role="button"
                class="px-3 py-1.5 rounded-[10px] bg-secondary border border-border"
                onPress={() => pendingApproval()?.resolve("deny")}
              >
                <Text class="text-[12px] text-foreground">{t().deny}</Text>
              </View>
              <View
                role="button"
                class="px-3 py-1.5 rounded-[10px] bg-muted border border-border"
                onPress={() => pendingApproval()?.resolve("allow-session")}
              >
                <Text class="text-[12px] font-medium text-foreground">{t().allowSession}</Text>
              </View>
              <View
                role="button"
                class="px-3 py-1.5 rounded-[10px] bg-primary"
                onPress={() => pendingApproval()?.resolve("allow-once")}
              >
                <Text class="text-[12px] font-medium text-primary-foreground">
                  {t().allowOnce}
                </Text>
              </View>
            </View>
          </View>
        </View>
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
