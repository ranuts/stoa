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
import { Application, GlobalShortcut, Window } from "nsh/desktop";
import { promptForUpdate } from "nsh/updater";
import appIcon from "./assets/icon.png";
import { checkServerHealth, restoreKvSlot, saveKvSlot, streamChat } from "./src/client";
import {
  commandDesc,
  commandLabel,
  matchSlashCommands,
  resolveExactSlashCommand,
  type SlashCommandId,
} from "./src/commands";
import { EngineDrawer, type SettingsTab } from "./src/components/EngineDrawer";
import { Icon } from "./src/components/Icon";
import { MessageList } from "./src/components/MessageList";
import { Sidebar } from "./src/components/Sidebar";
import {
  discoverExternalGgufs,
  downloadModelResumable,
  scanCachedModels,
  startManagedEngine,
  stopManagedEngine,
  type DiscoveredGguf,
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
  RepeatCallGuard,
  spillAndCompactToolOutput,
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
import { MODELS, type ModelSpec } from "./src/models";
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
  pickLocalDocuments,
  retrieveFromDocuments,
  type AttachedDocument,
} from "./src/rag";
import { recommendRoute } from "./src/router";
import { isContextOverflowError, maskSecretsForCloud } from "./src/secret-mask";
import { exportSessionToMarkdown, forkSessionAtMessage } from "./src/session-utils";
import { loadPersistedState, savePersistedState } from "./src/storage";
import { clearSystemBars, syncSystemBars } from "./src/system-bar";
import { parseStoaUrl } from "./src/url-handler";
import { applyThemePreference, getMonoFontFamily, type ThemePreference } from "./src/theme";
import type {
  ChatMessage,
  CloudConfig,
  EngineBackend,
  ImageAttachment,
  RouteTarget,
  ServerStatus,
  Session,
} from "./src/types";
import { recordAndTranscribeOffline, speakOffline, stopSpeaking } from "./src/voice";

let seq = 1;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${seq++}`;

function makeSession(title = "New Thread"): Session {
  return { id: nextId("session"), title, messages: [] };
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
  const searchQuery = signal<string>("");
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
  const contextMode = signal<ContextMode>("16k");
  const cpuMoeOffload = signal<boolean>(false);
  const ecoMode = signal<boolean>(false);
  const idleUnloadMins = signal<number>(10);
  const specMode = signal<SpecMode>("ngram");
  const autoRoute = signal<boolean>(true);
  const localRag = signal<boolean>(true);
  const strictJson = signal<boolean>(false);
  const toolsEnabled = signal<boolean>(false);
  const mcpUrl = signal<string>("");
  const mcpConn = signal<McpServerConnection | null>(null);
  const gatewayRunning = signal<boolean>(isGatewayRunning());
  const maxTokens = signal<number>(PRESETS[0].maxTokens);
  const temperature = signal<number>(PRESETS[0].temperature);
  const systemPrompt = signal<string>(PRESETS[0].systemPrompt);

  const cachedModels = signal<Record<string, LocalModelPaths>>({});
  const externalGgufs = signal<DiscoveredGguf[]>([]);
  const runningModelId = signal<string | null>(null);
  const busyModelId = signal<string | null>(null);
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
  const progressStep = signal<number>(0);
  const progressDots = computed(() => ".".repeat((progressStep() % 3) + 1));
  const canSend = computed(() => draft().trim().length > 0 || pendingImages().length > 0);
  const isRecordingVoice = signal<boolean>(false);
  const quickAskOpen = signal<boolean>(false);
  const expandedThinking = signal<Record<string, boolean>>({});
  const hydrated = signal<boolean>(false);

  let activeAbort: AbortController | null = null;
  let lastActivityAt = Date.now();
  let idleUnloadedModelId: string | null = null;

  const activeSession = computed(
    () => sessions().find((s) => s.id === activeSessionId()) ?? sessions()[0],
  );

  const currentModelDisplay = computed(() => {
    if (routeTarget() === "cloud") return cloudConfig().model;
    const running = MODELS.find((m) => m.id === runningModelId());
    if (running) return running.name;
    if (status().state === "online" && status().modelName) return status().modelName;
    return t().selectModel;
  });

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
      scanCachedModels(MODELS),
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
    engineLog.set("Engine stopped (RAM freed)");
    void refreshHealth();
  }

  async function handleDownloadModel(model: ModelSpec) {
    try {
      await downloadModelResumable(model, (line) => engineLog.set(line));
      await refreshModelsAndGgufs();
      showNotice(`Downloaded ${model.name}`);
      notifyIfBackground("Stoa · Model Ready", `${model.name} (${model.quant}) finished downloading.`);
    } catch (err) {
      engineLog.set(err instanceof Error ? err.message : String(err));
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

  async function handleExportMarkdown() {
    const md = exportSessionToMarkdown(activeSession());
    await Clipboard.writeText(md);
    showNotice("Exported thread Markdown to clipboard");
  }

  function handleEditAndBranch(msgId: string) {
    const res = forkSessionAtMessage(activeSession(), msgId, nextId("session"));
    if (!res) return;
    sessions.set([res.forked, ...sessions()]);
    activeSessionId.set(res.forked.id);
    draft.set(res.draftText);
    showNotice("Branched thread at selected turn");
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

  function executeSlashCommand(id: SlashCommandId) {
    draft.set("");
    if (id === "new") {
      const s = makeSession();
      sessions.set([s, ...sessions()]);
      activeSessionId.set(s.id);
      return;
    }
    if (id === "clear") {
      updateSession(activeSession().id, (s) => ({ ...s, messages: [] }));
      showNotice(locale() === "zh" ? "已清空当前会话" : "Cleared thread");
      return;
    }
    if (id === "compact") {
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
    if (id === "thinking") {
      enableThinking.update((v) => !v);
      showNotice(enableThinking() ? "Thinking: ON" : "Thinking: OFF");
      return;
    }
    if (id === "models") {
      openDrawer("models");
      return;
    }
    if (id === "export") {
      void handleExportMarkdown();
      return;
    }
    if (id === "stop") {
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

    let effectiveRoute: RouteTarget = routeTarget();
    if (autoRoute()) {
      const rec = recommendRoute(userText, images.length > 0);
      enableThinking.set(rec.enableThinking);
      maxTokens.set(rec.maxTokens);
      if (rec.suggestedRoute === "cloud" && cloudConfig().apiKey) {
        effectiveRoute = "cloud";
      }
    }

    // Secret masking before outbound Cloud API requests (DSH ui-secret-mask)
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
    const openAiTools = [
      ...(toolsEnabled() ? CURATED_TOOLS : []),
      ...(conn ? mcpToolsToOpenAI(conn.tools) : []),
    ];

    isGenerating.set(true);
    activeAbort = new AbortController();
    const targetBaseUrl = effectiveRoute === "cloud" ? cloudConfig().baseUrl : baseUrl();
    const apiKey = effectiveRoute === "cloud" ? cloudConfig().apiKey : undefined;
    const modelId = effectiveRoute === "cloud" ? cloudConfig().model : undefined;

    const invokeStream = (hist: ChatMessage[], extra?: Array<Record<string, unknown>>) =>
      streamChat({
        route: effectiveRoute,
        baseUrl: targetBaseUrl,
        apiKey,
        modelId,
        history: hist,
        extraMessages: extra,
        systemPrompt: systemPrompt(),
        enableThinking: enableThinking(),
        cachePrompt: cachePrompt(),
        strictJson: strictJson(),
        maxTokens: maxTokens(),
        temperature: temperature(),
        tools: !extra && openAiTools.length > 0 ? openAiTools : undefined,
        signal: activeAbort!.signal,
        onDelta: (delta) => {
          updateSession(sessionId, (s) => ({
            ...s,
            messages: s.messages.map((m) =>
              m.id === assistantMsg.id
                ? {
                    ...m,
                    content: m.content + (delta.content ?? ""),
                    reasoning: (m.reasoning ?? "") + (delta.reasoning ?? ""),
                  }
                : m,
            ),
          }));
        },
      });

    try {
      let res;
      try {
        res = await invokeStream(messagesForApi);
      } catch (firstErr) {
        const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
        // DSH two-phase compaction: on canonical context overflow, aggressively compact and retry in-place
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

      if (res.toolCalls && res.toolCalls.length > 0) {
        const guard = new RepeatCallGuard();
        const extraMessages: Array<Record<string, unknown>> = [
          {
            role: "assistant",
            content: null,
            tool_calls: res.toolCalls.map((tc) => ({
              id: tc.id,
              type: "function",
              function: { name: tc.name, arguments: tc.args },
            })),
          },
        ];

        for (const tc of res.toolCalls) {
          const check = guard.check(tc.name, tc.args);
          let output: string;
          if (check.repeated && check.advisory) {
            output = check.advisory;
          } else {
            const isMcp = tc.name.startsWith("mcp__") && conn !== null;
            const rawOut = isMcp
              ? await callMcpTool(conn.url, tc.name, tc.args)
              : await executeLocalTool(tc.name, tc.args);
            output = await spillAndCompactToolOutput(tc.name, rawOut);
          }
          extraMessages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.name,
            content: output,
          });
        }

        const followUp = await invokeStream(messagesForApi, extraMessages);
        updateSession(sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id ? { ...m, metrics: followUp.metrics } : m,
          ),
        }));
      } else {
        updateSession(sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id ? { ...m, metrics: res.metrics } : m,
          ),
        }));
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      updateSession(sessionId, (s) => ({
        ...s,
        messages: s.messages.map((m) =>
          m.id === assistantMsg.id ? { ...m, content: m.content || `Error: ${msg}` } : m,
        ),
      }));
    } finally {
      isGenerating.set(false);
      activeAbort = null;
      lastActivityAt = Date.now();
      const latest = sessions().find((s) => s.id === sessionId)?.messages.slice(-1)[0];
      if (latest && latest.role === "assistant" && latest.content) {
        notifyIfBackground("Stoa · Reply Ready", latest.content);
      }
    }
  }

  async function sendPrompt(overrideText?: string) {
    const text = (overrideText ?? draft()).trim();
    if (!text || isGenerating()) return;

    // Dispatch inline `/` slash commands (DSH ui-commands pattern)
    const slash = resolveExactSlashCommand(text);
    if (slash) {
      executeSlashCommand(slash.id);
      return;
    }

    // Auto-wake or auto-start a cached local model if local server is currently offline
    if (desktop && routeTarget() === "local") {
      const currentHealth = await checkServerHealth(baseUrl());
      status.set(currentHealth);
      if (currentHealth.state !== "online") {
        let targetSpec: ModelSpec | undefined;
        let shouldRestoreKv = false;
        if (idleUnloadedModelId) {
          targetSpec = MODELS.find((m) => m.id === idleUnloadedModelId);
          idleUnloadedModelId = null;
          shouldRestoreKv = true;
        } else {
          // Pick the first cached model on disk (prefers Qwen3.5-9B daily driver)
          const cached = cachedModels();
          targetSpec = MODELS.find((m) => Boolean(cached[m.id]));
          if (!targetSpec) {
            await refreshModelsAndGgufs();
            const rescanned = cachedModels();
            targetSpec = MODELS.find((m) => Boolean(rescanned[m.id]));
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

    updateSession(cur.id, (s) => ({ ...s, title: nextTitle, messages: [...s.messages, userMsg] }));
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
    })();
  });

  // Debounced persistence
  effect(() => {
    if (!hydrated()) return;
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
    const runningSpec = MODELS.find((m) => m.id === runningModelId()) ?? null;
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
      onExportMarkdown: () => void handleExportMarkdown(),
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

  // Global Shortcut, URL Scheme (stoa://), Finder Open Files, Notifications + clean shutdown
  effect(() => {
    if (!desktop) return;
    const shortcut = "mod+shift+k";
    let unsubUrl: (() => void) | undefined;
    let unsubFiles: (() => void) | undefined;
    let unsubNotif: (() => void) | undefined;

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
            try {
              const raw = await fs.readFile(filePath, "utf8");
              const text = raw.replace(/\u0000/g, "").trim();
              if (!text) continue;
              const name = filePath.split("/").pop() ?? filePath;
              mounted.push({
                id: nextId("doc"),
                name,
                text,
                chars: text.length,
              });
            } catch {
              // ignore unreadable or binary files
            }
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
      try {
        void GlobalShortcut.unregister(shortcut);
      } catch {
        // ignore
      }
      clearSystemBars();
      stopSpeaking();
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

  // Subtle Context Occupancy indicator (inspired by DeepSeek Harness context-occupancy.ts)
  const contextOccupancyLabel = computed(() => {
    const msgs = activeSession().messages;
    if (msgs.length === 0) return "";
    const chars = msgs.reduce((sum, m) => sum + m.content.length + (m.reasoning?.length ?? 0), 0);
    const estTokens = Math.max(1, Math.round(chars / 2.2));
    const maxK = contextMode() === "64k-q4" ? "64K" : contextMode() === "16k" ? "16K" : "32K";
    const tokStr = estTokens >= 1000 ? `${(estTokens / 1000).toFixed(1)}k` : `${estTokens}`;
    return `${tokStr} / ${maxK}`;
  });

  const slashMatches = computed(() => matchSlashCommands(draft()));

  const renderComposer = () => (
    <View class="max-w-[680px] w-full self-center flex-col gap-2">
      {/* Inline `/` Slash Command Menu (DSH R12 menu + R8 items) */}
      <If when={slashMatches().length > 0}>
        <View class="rounded-[12px] bg-card border border-border shadow-md p-1 flex-col">
          <Each of={slashMatches()}>
            {(cmd) => (
              <View
                role="button"
                class="px-3 py-2 rounded-[8px] hover:bg-muted/80 active:bg-muted flex-row items-center justify-between gap-3 transition-colors"
                onPress={() => executeSlashCommand(cmd().id)}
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

      <View class="w-full rounded-[24px] bg-card border border-border shadow-md px-4 pt-3.5 pb-3">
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
        {/* Compact R8 controls (DSH ui-radius.md — tactile hover + press feedback) */}
        <View class="flex-row items-center gap-1.5">
          <View
            role="button"
            class="px-2.5 py-1.5 rounded-[8px] bg-muted/70 hover:bg-muted active:opacity-80 flex-row items-center gap-1.5 transition-colors"
            onPress={() => {
              void pickLocalDocuments().then((picked) => {
                if (picked.length > 0) {
                  attachedDocs.update((list) => [...list, ...picked]);
                  showNotice(`Mounted ${picked.length} local file(s) for RAG`);
                }
              });
            }}
          >
            <Icon name="paperclip" size={13} tone="muted" />
            <Text class="text-[12px] text-muted-foreground">{t().docBtn}</Text>
          </View>

          <View
            role="button"
            class="px-2.5 py-1.5 rounded-[8px] bg-muted/70 hover:bg-muted active:opacity-80 flex-row items-center gap-1.5 transition-colors"
            onPress={() => {
              void pickLocalImages().then((picked) => {
                if (picked.length > 0) pendingImages.update((list) => [...list, ...picked]);
              });
            }}
          >
            <Icon name="image" size={13} tone="muted" />
            <Text class="text-[12px] text-muted-foreground">{t().imgBtn}</Text>
          </View>

          <View
            role="button"
            class={`px-2.5 py-1.5 rounded-[8px] border flex-row items-center gap-1.5 transition-colors ${
              enableThinking()
                ? "bg-primary border-primary hover:opacity-90"
                : "bg-transparent border-border hover:bg-muted/60"
            }`}
            onPress={() => enableThinking.update((v) => !v)}
          >
            <Icon
              name="sparkles"
              size={13}
              tone={enableThinking() ? "primary-foreground" : "muted"}
            />
            <Text
              class={`text-[12px] font-medium ${
                enableThinking() ? "text-primary-foreground" : "text-muted-foreground"
              }`}
            >
              {enableThinking() ? t().thinkingOn : t().thinkingOff}
            </Text>
          </View>
        </View>

        <View class="flex-row items-center gap-1.5">
          <If when={desktop}>
            <View
              role="button"
              class={`w-8 h-8 rounded-full items-center justify-center transition-colors ${
                isRecordingVoice()
                  ? "bg-destructive"
                  : "bg-muted/70 hover:bg-muted active:opacity-80"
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
            class={`w-8 h-8 rounded-full items-center justify-center transition-colors ${
              isGenerating()
                ? "bg-destructive hover:opacity-90"
                : canSend()
                  ? "bg-primary hover:opacity-90 active:opacity-80"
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
    <View class="flex-1 flex-row bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      <If when={sidebarOpen()}>
        <Sidebar
          t={t}
          sessions={sessions}
          activeSessionId={activeSessionId}
          searchQuery={searchQuery}
          onSearchChange={(q) => searchQuery.set(q)}
          onNewThread={() => {
            const s = makeSession();
            sessions.set([s, ...sessions()]);
            activeSessionId.set(s.id);
          }}
          onSelectSession={(id) => activeSessionId.set(id)}
          onDeleteSession={(id) => {
            const next = sessions().filter((s) => s.id !== id);
            if (next.length === 0) return;
            sessions.set(next);
            if (activeSessionId() === id) activeSessionId.set(next[0].id);
          }}
          onOpenSettings={() => openDrawer("general")}
        />
      </If>

      {/* Main Column */}
      <View class="flex-1 flex-col min-w-0 bg-background relative">
        {/* Shared Top Bar Axis (aligned with Sidebar pt-11, Lucide monochrome icons) */}
        <View class="px-5 pt-11 pb-3 flex-row items-center justify-between gap-2">
          <View class="flex-1 min-w-0 flex-row items-center gap-2">
            <View
              role="button"
              class="w-7 h-7 rounded-[8px] bg-muted/70 items-center justify-center"
              onPress={() => sidebarOpen.update((v) => !v)}
            >
              <Icon name="panel-left" size={14} tone="foreground" />
            </View>

            <View
              role="button"
              class="px-2.5 py-1 rounded-[8px] flex-row items-center gap-1.5"
              onPress={() => openDrawer("models")}
            >
              <View
                class="w-2 h-2 rounded-full"
                style={{
                  backgroundColor:
                    status().state === "online" || routeTarget() === "cloud"
                      ? "#28a948"
                      : "#8a8a94",
                }}
              />
              <Text class="text-[13px] font-medium text-foreground" style={{ numberOfLines: 1 }}>
                {currentModelDisplay()}
              </Text>
              <Icon name="chevron-down" size={13} tone="muted" />
            </View>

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
          when={isEmptyThread()}
          else={
            <View class="flex-1 flex-col">
              <MessageList
                t={t}
                messages={() => activeSession().messages}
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
                onCopied={showNotice}
              />
              <View class="px-6 pb-5 pt-2">{renderComposer()}</View>
            </View>
          }
        >
          {/* Optically Centered Home Stage (DSH weight <= 500 + Lucide icons + R8 starter buttons) */}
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
                      class="px-3 py-1.5 rounded-[8px] bg-secondary border border-border hover:bg-muted/80 active:opacity-80 flex-row items-center gap-1.5 transition-colors"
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

        {/* Floating Overlay Toast (DSH spec: never shifts chat layout) */}
        <If when={Boolean(notice())}>
          <View class="absolute top-14 self-center px-3.5 py-2 rounded-[10px] bg-card border border-border shadow-md">
            <Text class="text-[12px] text-foreground">{notice()}</Text>
          </View>
        </If>
      </View>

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
          onExportMarkdown={() => void handleExportMarkdown()}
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
    </View>
  );
}

mount(() =>
  isDesktopPlatform() ? (
    <Window
      id="main"
      title="Stoa — Local LLM Workbench"
      titleBar={{ style: "hidden", height: 48 }}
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
