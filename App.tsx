import { cleanup, Clipboard, computed, effect, Image, mount, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { GlobalShortcut, Tray, Window } from "nsh/desktop";
import { checkServerHealth, restoreKvSlot, saveKvSlot, streamChat } from "./src/client";
import {
  scanCachedModels,
  startManagedEngine,
  stopManagedEngine,
  type LocalModelPaths,
  type SpecMode,
} from "./src/engine";
import {
  buildHardwareProfile,
  detectHardwareProfile,
  evaluateModelFit,
  wiredLimitCommand,
  type ContextMode,
  type HardwareProfile,
} from "./src/fit";
import { CURATED_TOOLS, executeLocalTool } from "./src/harness";
import { pasteClipboardImage, pickLocalImages } from "./src/images";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./src/keychain";
import { parseContentBlocks } from "./src/markdown";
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
import { DEFAULT_BASE_URL, PRESETS, QUICK_PROMPTS } from "./src/presets";
import { QuickAskPanel } from "./src/QuickAsk";
import { applyLocalRagIfLong, compactConversationHistory } from "./src/rag";
import { recommendRoute } from "./src/router";
import { loadPersistedState, savePersistedState } from "./src/storage";
import { speakOffline, stopSpeaking } from "./src/voice";
import type {
  ChatMessage,
  CloudConfig,
  EngineBackend,
  ImageAttachment,
  RouteTarget,
  ServerStatus,
  Session,
  TurnMetrics,
} from "./src/types";

let seq = 1;
const nextId = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${seq++}`;

function makeSession(title = "New Thread"): Session {
  return { id: nextId("session"), title, messages: [] };
}

function formatMetrics(m: TurnMetrics): string {
  const parts: string[] = [];
  if (m.predTps) parts.push(`${m.predTps.toFixed(1)} tok/s`);
  if (m.promptMs !== undefined) parts.push(`prefill ${(m.promptMs / 1000).toFixed(2)}s`);
  if (m.cacheN && m.cacheN > 0) parts.push(`cache ${m.cacheN} tok`);
  if (m.draftN && m.draftN > 0 && m.draftAccepted !== undefined) {
    const pct = Math.round((m.draftAccepted / m.draftN) * 100);
    parts.push(`ngram ${pct}%`);
  }
  parts.push(`${(m.wallMs / 1000).toFixed(2)}s`);
  return parts.join(" · ");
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
  const sidebarOpen = signal<boolean>(!mobile);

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
  const maxTokens = signal<number>(PRESETS[0].maxTokens);
  const temperature = signal<number>(PRESETS[0].temperature);
  const systemPrompt = signal<string>(PRESETS[0].systemPrompt);

  const cachedModels = signal<Record<string, LocalModelPaths>>({});
  const runningModelId = signal<string | null>(null);
  const engineBusy = signal<boolean>(false);
  const engineLog = signal<string>("Select a model to launch locally.");

  const draft = signal<string>("");
  const pendingImages = signal<ImageAttachment[]>([]);
  const quickAskOpen = signal<boolean>(false);
  const streaming = signal<boolean>(false);
  const expandedReasoning = signal<Record<string, boolean>>({});
  const copiedKey = signal<string | null>(null);
  const lastMetrics = signal<TurnMetrics | null>(null);
  const hydrated = signal<boolean>(false);
  const serverStatus = signal<ServerStatus>({
    state: "checking",
    modelName: "Checking…",
    detail: DEFAULT_BASE_URL,
  });

  let abortController: AbortController | null = null;
  let saveTimer: ReturnType<typeof setTimeout> | null = null;
  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  let keyTimer: ReturnType<typeof setTimeout> | null = null;
  let lastActivityAt = Date.now();

  const idleTimer = setInterval(() => {
    const mins = idleUnloadMins();
    if (!desktop || mins <= 0 || !runningModelId() || streaming() || engineBusy()) return;
    if (Date.now() - lastActivityAt >= mins * 60_000) {
      void (async () => {
        if (engineBackend() === "llama.cpp") {
          await saveKvSlot(baseUrl(), slotFileName());
        }
        stopManagedEngine();
        runningModelId.set(null);
        engineLog.set(`Auto-unloaded after ${mins}m idle (KV saved to SSD).`);
        void refreshHealth();
      })();
    }
  }, 60_000);

  cleanup(() => {
    abortController?.abort();
    clearInterval(idleTimer);
    if (saveTimer) clearTimeout(saveTimer);
    if (copyTimer) clearTimeout(copyTimer);
    if (keyTimer) clearTimeout(keyTimer);
    stopSpeaking();
    try {
      GlobalShortcut.unregisterAll();
      Tray.set(null);
    } catch {
      // ignore in headless/non-desktop environments
    }
    stopManagedEngine();
  });

  // Register global Quick Ask shortcut (⌘⇧K on macOS, Ctrl+⇧K on Win/Linux) & tray on desktops
  if (desktop) {
    void GlobalShortcut.register("mod+shift+k", () => {
      quickAskOpen.update((v) => !v);
    }).catch(() => false);

    effect(() => {
      const status = serverStatus();
      const label = status.state === "online" ? `Stoa · ${status.modelName}` : "Stoa";
      try {
        Tray.set({
          title: [{ text: "Stoa" }],
          tooltip: label,
          onClick: () => quickAskOpen.update((v) => !v),
          menu: [
            {
              label: `Quick Ask (${shortcutLabel})`,
              onSelect: () => quickAskOpen.set(true),
            },
            {
              label: "Show Main Window",
              onSelect: () => {
                Window.get("main")?.focus();
              },
            },
            {
              label: "Stop Local Engine",
              disabled: !runningModelId(),
              onSelect: () => stopLocalServer(),
            },
          ],
        });
      } catch {
        // Tray unavailable in headless test runner
      }
    });
  }

  const activeSession = computed(
    () => sessions().find((s) => s.id === activeSessionId()) ?? sessions()[0],
  );
  const activeMessages = computed(() => activeSession()?.messages ?? []);

  // Hydrate persisted threads & settings on startup
  void (async () => {
    const saved = await loadPersistedState();
    if (saved) {
      sessions.set(saved.sessions);
      activeSessionId.set(saved.activeSessionId);
      baseUrl.set(saved.settings.baseUrl);
      routeTarget.set(saved.settings.routeTarget);
      engineBackend.set(saved.settings.engineBackend);
      const secureKey = await loadCloudApiKeySecure();
      cloudConfig.set({
        baseUrl: saved.settings.cloud.baseUrl,
        model: saved.settings.cloud.model,
        apiKey: secureKey,
      });
      mcpUrl.set(saved.settings.mcpUrl);
      applyPreset(saved.settings.activePresetId);
      enableThinking.set(saved.settings.enableThinking);
      cachePrompt.set(saved.settings.cachePrompt);
      contextMode.set(saved.settings.contextMode);
      cpuMoeOffload.set(saved.settings.cpuMoeOffload);
      ecoMode.set(saved.settings.ecoMode);
      idleUnloadMins.set(saved.settings.idleUnloadMins);
      specMode.set(saved.settings.specMode);
      autoRoute.set(saved.settings.autoRoute);
      localRag.set(saved.settings.localRag);
      strictJson.set(saved.settings.strictJson);
      toolsEnabled.set(saved.settings.toolsEnabled);
    }
    const hw = await detectHardwareProfile();
    hardware.set(hw);
    hydrated.set(true);
  })();

  // Persist changes (debounced; Cloud API key stored in macOS Keychain, never plaintext JSON)
  effect(() => {
    if (!hydrated() || streaming()) return;
    const c = cloudConfig();
    const snapshot = {
      sessions: sessions(),
      activeSessionId: activeSessionId(),
      settings: {
        baseUrl: baseUrl(),
        routeTarget: routeTarget(),
        engineBackend: engineBackend(),
        cloud: { baseUrl: c.baseUrl, model: c.model },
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
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      void savePersistedState(snapshot);
    }, 300);
  });

  function updateCloudApiKey(nextKey: string) {
    cloudConfig.update((c) => ({ ...c, apiKey: nextKey }));
    if (keyTimer) clearTimeout(keyTimer);
    keyTimer = setTimeout(() => {
      void saveCloudApiKeySecure(nextKey);
    }, 400);
  }

  async function handleConnectMcp() {
    const url = mcpUrl().trim();
    if (!url) {
      mcpConn.set(null);
      engineLog.set("Disconnected MCP server.");
      return;
    }
    try {
      const conn = await connectMcpServer(url);
      mcpConn.set(conn);
      toolsEnabled.set(true);
      engineLog.set(`MCP connected: ${conn.serverName} (${conn.tools.length} tools)`);
    } catch (err) {
      mcpConn.set(null);
      engineLog.set(`MCP failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  async function refreshHealth() {
    serverStatus.set({
      state: "checking",
      modelName: "Checking…",
      detail: baseUrl(),
    });
    const status = await checkServerHealth(baseUrl());
    serverStatus.set(status);
  }

  async function refreshModels() {
    const found = await scanCachedModels(MODELS);
    cachedModels.set(found);
  }

  void refreshHealth();
  void refreshModels();

  function applyPreset(presetId: string) {
    const preset = PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    activePresetId.set(preset.id);
    enableThinking.set(preset.enableThinking);
    cachePrompt.set(preset.cachePrompt);
    maxTokens.set(preset.maxTokens);
    temperature.set(preset.temperature);
    systemPrompt.set(preset.systemPrompt);
  }

  async function copyText(key: string, text: string) {
    try {
      await Clipboard.writeText(text);
      copiedKey.set(key);
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        if (copiedKey() === key) copiedKey.set(null);
      }, 1500);
    } catch {
      // ignore clipboard errors in headless environments
    }
  }

  function toggleReasoningCard(messageId: string) {
    expandedReasoning.update((map) => ({ ...map, [messageId]: !map[messageId] }));
  }

  function cycleContextMode() {
    const cur = contextMode();
    contextMode.set(
      cur === "16k"
        ? "32k-q8"
        : cur === "32k-q8"
          ? "32k-q8q4"
          : cur === "32k-q8q4"
            ? "64k-q4"
            : "16k",
    );
  }

  function contextLabel(mode: ContextMode): string {
    if (mode === "32k-q8") return "32K Q8";
    if (mode === "32k-q8q4") return "32K Q8/Q4";
    if (mode === "64k-q4") return "64K Q4";
    return "16K";
  }

  function cycleSpecMode() {
    const cur = specMode();
    specMode.set(cur === "ngram" ? "draft" : cur === "draft" ? "mtp" : "ngram");
  }

  function specLabel(mode: SpecMode): string {
    if (mode === "draft") return "Spec: Draft";
    if (mode === "mtp") return "Spec: MTP";
    return "Spec: N-gram";
  }

  function slotFileName(): string {
    const safeId = activeSession().id.replace(/[^a-zA-Z0-9_-]/g, "_");
    return `stoa-${safeId}.bin`;
  }

  async function handleSaveKvSlot() {
    const file = slotFileName();
    const ok = await saveKvSlot(baseUrl(), file);
    engineLog.set(ok ? `Saved KV slot to disk (${file})` : "KV slot save unavailable (start llama-server first)");
  }

  async function handleRestoreKvSlot() {
    const file = slotFileName();
    const ok = await restoreKvSlot(baseUrl(), file);
    engineLog.set(ok ? `Restored KV slot from disk (${file})` : "No saved KV slot found for this thread");
  }

  async function launchModel(model: ModelSpec) {
    if (engineBusy()) return;
    if (streaming()) stopStream();

    // Auto-save current thread KV slot to SSD before switching models
    if (runningModelId() && engineBackend() === "llama.cpp") {
      await saveKvSlot(baseUrl(), slotFileName());
    }

    engineBusy.set(true);
    applyPreset(model.defaultPresetId);
    const fit = evaluateModelFit(model.rssGb, contextMode(), hardware().usableBudgetGb);
    const autoMoeOffload = Boolean(model.isMoe && (cpuMoeOffload() || fit.status === "swap"));
    engineLog.set(
      autoMoeOffload
        ? `Starting ${model.name} with --cpu-moe…`
        : `Starting ${model.name} (${engineBackend()})…`,
    );

    try {
      await startManagedEngine({
        model,
        backend: engineBackend(),
        port: parsePort(baseUrl()),
        contextMode: contextMode(),
        specMode: specMode(),
        cpuMoeOffload: autoMoeOffload,
        ecoMode: ecoMode(),
        onLog: (line) => engineLog.set(line),
        onExit: (code) => {
          if (runningModelId() === model.id) {
            runningModelId.set(null);
            engineLog.set(`Engine stopped (code ${code ?? "signal"}).`);
            void refreshHealth();
          }
        },
      });
      runningModelId.set(model.id);
      await refreshModels();
      await refreshHealth();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      engineLog.set(`Launch failed: ${msg.slice(0, 80)}`);
      runningModelId.set(null);
    } finally {
      engineBusy.set(false);
    }
  }

  function stopLocalServer() {
    if (streaming()) stopStream();
    stopManagedEngine();
    runningModelId.set(null);
    engineLog.set("Local engine stopped.");
    void refreshHealth();
  }

  function toggleThinking() {
    const next = !enableThinking();
    enableThinking.set(next);
    maxTokens.set(next ? Math.max(maxTokens(), 4096) : 1024);
    temperature.set(next ? 0.6 : 0.3);
  }

  function createSession() {
    if (streaming()) stopStream();
    const fresh = makeSession(`Thread ${sessions().length + 1}`);
    sessions.update((list) => [fresh, ...list]);
    activeSessionId.set(fresh.id);
    lastMetrics.set(null);
  }

  function deleteSession(sessionId: string) {
    if (streaming() && activeSessionId() === sessionId) stopStream();
    const remaining = sessions().filter((s) => s.id !== sessionId);
    if (remaining.length === 0) {
      const fresh = makeSession("Local Workbench");
      sessions.set([fresh]);
      activeSessionId.set(fresh.id);
      lastMetrics.set(null);
      return;
    }
    sessions.set(remaining);
    if (activeSessionId() === sessionId) {
      activeSessionId.set(remaining[0].id);
      lastMetrics.set(null);
    }
  }

  function updateSessionMessages(sessionId: string, updater: (msgs: ChatMessage[]) => ChatMessage[]) {
    sessions.update((list) =>
      list.map((s) => (s.id === sessionId ? { ...s, messages: updater(s.messages) } : s)),
    );
  }

  function stopStream() {
    abortController?.abort();
    abortController = null;
    streaming.set(false);
  }

  async function runCompletion(sessionId: string, historyForRequest: ChatMessage[], assistantId: string) {
    const controller = new AbortController();
    abortController = controller;
    streaming.set(true);

    try {
      lastActivityAt = Date.now();
      const route = routeTarget();
      const cloud = cloudConfig();
      const useTools = toolsEnabled();
      const activeMcp = mcpConn();
      const combinedTools = useTools
        ? [...CURATED_TOOLS, ...(activeMcp ? mcpToolsToOpenAI(activeMcp.tools) : [])]
        : undefined;
      const useJson = strictJson() && !useTools;
      const extraMessages: Array<Record<string, unknown>> = [];
      let finalMetrics: TurnMetrics | null = null;

      for (let hop = 0; hop < 4; hop++) {
        const result = await streamChat({
          route,
          baseUrl: route === "cloud" ? cloud.baseUrl : baseUrl(),
          apiKey: route === "cloud" ? cloud.apiKey : undefined,
          modelId: route === "cloud" ? cloud.model : undefined,
          systemPrompt: useJson
            ? `${systemPrompt()} Respond strictly with valid JSON.`
            : systemPrompt(),
          history: historyForRequest,
          extraMessages,
          enableThinking: enableThinking(),
          cachePrompt: cachePrompt(),
          strictJson: useJson,
          tools: combinedTools,
          maxTokens: maxTokens(),
          temperature: temperature(),
          signal: controller.signal,
          onDelta: ({ content, reasoning }) => {
            updateSessionMessages(sessionId, (msgs) =>
              msgs.map((m) =>
                m.id === assistantId
                  ? {
                      ...m,
                      content: content ? m.content + content : m.content,
                      reasoning: reasoning ? (m.reasoning ?? "") + reasoning : m.reasoning,
                    }
                  : m,
              ),
            );
          },
        });

        finalMetrics = result.metrics;
        if (!useTools || result.toolCalls.length === 0) break;

        // Execute curated local tools and feed compacted results back to the model.
        extraMessages.push({
          role: "assistant",
          content: null,
          tool_calls: result.toolCalls.map((tc) => ({
            id: tc.id,
            type: "function",
            function: { name: tc.name, arguments: tc.args || "{}" },
          })),
        });

        for (const tc of result.toolCalls) {
          const toolResult =
            tc.name.startsWith("mcp__") && activeMcp
              ? await callMcpTool(activeMcp.url, tc.name, tc.args)
              : await executeLocalTool(tc.name, tc.args);
          const record = { ...tc, result: toolResult };
          updateSessionMessages(sessionId, (msgs) =>
            msgs.map((m) =>
              m.id === assistantId
                ? { ...m, toolCalls: [...(m.toolCalls ?? []), record] }
                : m,
            ),
          );
          extraMessages.push({
            role: "tool",
            tool_call_id: tc.id,
            content: toolResult,
          });
        }
      }

      if (finalMetrics) {
        lastMetrics.set(finalMetrics);
        updateSessionMessages(sessionId, (msgs) =>
          msgs.map((m) => (m.id === assistantId ? { ...m, metrics: finalMetrics! } : m)),
        );
      }
      if (serverStatus().state !== "online") {
        void refreshHealth();
      }
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      const message = isAbort
        ? "Stopped by user."
        : err instanceof Error
          ? err.message
          : String(err);
      updateSessionMessages(sessionId, (msgs) =>
        msgs.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: m.content || (isAbort ? "[Stopped]" : ""),
                error: isAbort ? undefined : message,
              }
            : m,
        ),
      );
    } finally {
      if (abortController === controller) {
        abortController = null;
      }
      streaming.set(false);
    }
  }

  async function attachPickedImages() {
    const picked = await pickLocalImages();
    if (picked.length > 0) {
      pendingImages.update((list) => [...list, ...picked]);
    }
  }

  async function attachClipboardImage() {
    const img = await pasteClipboardImage();
    if (img) {
      pendingImages.update((list) => [...list, img]);
    }
  }

  async function sendPrompt(overrideText?: string) {
    const rawText = (overrideText ?? draft()).trim();
    const imgs = overrideText ? [] : pendingImages();
    if ((!rawText && imgs.length === 0) || streaming()) return;

    // 1. Zero-latency heuristic Auto-Router (Thinking budget + model/route hint)
    if (autoRoute()) {
      const advice = recommendRoute(rawText, imgs.length > 0);
      enableThinking.set(advice.enableThinking);
      maxTokens.set(advice.maxTokens);
      if (
        (advice.suggestedRoute === "cloud" && routeTarget() !== "cloud") ||
        (advice.suggestedModelId && runningModelId() && advice.suggestedModelId !== runningModelId())
      ) {
        engineLog.set(`Auto-Route tip: ${advice.reason}`);
      }
    }

    // 2. Local zero-RAM RAG for massive pasted documents (> 4500 chars)
    let effectivePrompt = rawText || "Describe this image concisely.";
    if (localRag() && rawText.length > 4500) {
      const rag = applyLocalRagIfLong(rawText);
      if (rag.compacted) {
        effectivePrompt = rag.prompt;
        engineLog.set(`Local RAG kept ${rag.keptChunks}/${rag.totalChunks} chunks to slash Prefill`);
      }
    }

    const sessionId = activeSession().id;
    const isFirstTurn = activeMessages().length === 0;
    const userMsg: ChatMessage = {
      id: nextId("u"),
      role: "user",
      content: effectivePrompt,
      images: imgs.length > 0 ? imgs : undefined,
    };
    const assistantId = nextId("a");
    const assistantMsg: ChatMessage = { id: assistantId, role: "assistant", content: "", reasoning: "" };

    if (!overrideText) {
      draft.set("");
      pendingImages.set([]);
    }

    sessions.update((list) =>
      list.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              title: isFirstTurn ? (rawText || "Image OCR").slice(0, 26) : s.title,
              messages: [...s.messages, userMsg, assistantMsg],
            }
          : s,
      ),
    );

    // 3. Rolling conversation compaction so long multi-turn threads stay inside KV budget
    const rawHistory = [...activeMessages().slice(0, -1)];
    const historyForRequest = localRag() ? compactConversationHistory(rawHistory) : rawHistory;
    await runCompletion(sessionId, historyForRequest, assistantId);
  }

  async function regenerateMessage(messageId: string) {
    if (streaming()) return;
    const sessionId = activeSession().id;
    const msgs = activeMessages();
    const targetIdx = msgs.findIndex((m) => m.id === messageId && m.role === "assistant");
    if (targetIdx <= 0) return;

    const prefix = msgs.slice(0, targetIdx);
    const assistantId = nextId("a");
    const freshAssistant: ChatMessage = { id: assistantId, role: "assistant", content: "", reasoning: "" };

    updateSessionMessages(sessionId, () => [...prefix, freshAssistant]);
    await runCompletion(sessionId, prefix, assistantId);
  }

  return (
    <View class="flex-1 flex-row bg-background pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
      {/* Left Sidebar (collapsible drawer on mobile / narrow windows) */}
      <If when={sidebarOpen()}>
        <View
          class="w-[268px] border-r border-border bg-muted/30 p-3 gap-3"
          style={{ justifyContent: "space-between" }}
        >
        <Scroll class="flex-1">
          <View class="gap-3">
            {/* Header & Server Status */}
            <View class="gap-1.5">
              <View class="flex-row items-center justify-between">
                <Text class="text-lg font-semibold text-foreground">Stoa</Text>
                <View
                  role="button"
                  onPress={createSession}
                  class="rounded-md bg-primary px-2.5 py-1 active:bg-primary/90"
                >
                  <Text class="text-xs font-medium text-primary-foreground">+ New</Text>
                </View>
              </View>
              <View class="flex-row items-center justify-between rounded-md border border-border bg-background px-2.5 py-1.5">
                <View class="flex-row items-center gap-1.5 flex-1">
                  <View
                    class="w-2 h-2 rounded-full"
                    style={{
                      backgroundColor:
                        serverStatus().state === "online"
                          ? "#2f855a"
                          : serverStatus().state === "checking" || engineBusy()
                            ? "#d97706"
                            : "#c94a4a",
                    }}
                  />
                  <Text class="text-xs text-foreground flex-1" style={{ numberOfLines: 1 }}>
                    {engineBusy() ? "Starting…" : serverStatus().modelName}
                  </Text>
                </View>
                <If
                  when={Boolean(runningModelId())}
                  else={
                    <View role="button" onPress={() => void refreshHealth()} class="px-1.5 py-0.5">
                      <Text class="text-xs text-muted-foreground">Ping</Text>
                    </View>
                  }
                >
                  <View role="button" onPress={stopLocalServer} class="px-1.5 py-0.5">
                    <Text class="text-xs" style={{ color: "#c94a4a" }}>
                      Stop
                    </Text>
                  </View>
                </If>
              </View>
            </View>

            {/* Route Switcher: Local vs Cloud */}
            <View class="flex-row gap-1.5">
              <View
                role="button"
                onPress={() => routeTarget.set("local")}
                class="flex-1 items-center rounded-md border px-2 py-1.5"
                style={{
                  borderColor: routeTarget() === "local" ? "#2f855a" : "rgba(128,128,128,0.25)",
                  backgroundColor:
                    routeTarget() === "local" ? "rgba(47,133,90,0.14)" : "transparent",
                }}
              >
                <Text class="text-xs font-semibold text-foreground">Local</Text>
              </View>
              <View
                role="button"
                onPress={() => routeTarget.set("cloud")}
                class="flex-1 items-center rounded-md border px-2 py-1.5"
                style={{
                  borderColor: routeTarget() === "cloud" ? "#4f7da0" : "rgba(128,128,128,0.25)",
                  backgroundColor:
                    routeTarget() === "cloud" ? "rgba(79,125,160,0.16)" : "transparent",
                }}
              >
                <Text class="text-xs font-semibold text-foreground">Cloud</Text>
              </View>
            </View>

            {/* Cloud API Fallback Config (shown when Cloud route active) */}
            <If when={routeTarget() === "cloud"}>
              <View class="rounded-md border border-border bg-background p-2.5 gap-1.5">
                <Text class="text-[11px] font-semibold text-muted-foreground">
                  CLOUD FALLBACK (OPENAI-COMPAT)
                </Text>
                <Input
                  value={cloudConfig().baseUrl}
                  onChange={(e) => cloudConfig.update((c) => ({ ...c, baseUrl: e.value }))}
                  placeholder="https://api.openai.com"
                  class="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                />
                <Input
                  value={cloudConfig().model}
                  onChange={(e) => cloudConfig.update((c) => ({ ...c, model: e.value }))}
                  placeholder="gpt-4o-mini / deepseek-chat"
                  class="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                />
                <Input
                  value={cloudConfig().apiKey}
                  onChange={(e) => updateCloudApiKey(e.value)}
                  masked
                  placeholder="API Key (stored in macOS Keychain)"
                  class="rounded border border-border bg-background px-2 py-1 text-xs text-foreground"
                />
              </View>
            </If>

            {/* Managed Local Models + Hardware Fit Guard (Desktop) / LAN & Cloud Guide (Mobile) */}
            <If
              when={desktop}
              else={
                <View class="rounded-md border border-border bg-background p-2.5 gap-1">
                  <Text class="text-xs font-semibold text-foreground">
                    {platformDisplayName(platform)} Remote Mode
                  </Text>
                  <Text class="text-[11px] text-muted-foreground">
                    Point llama-server URL to your Mac/PC on Wi-Fi (e.g. http://192.168.1.x:8080) or switch to Cloud above.
                  </Text>
                </View>
              }
            >
              <View class="gap-1.5">
                <View class="flex-row items-center justify-between">
                  <Text class="text-xs font-semibold text-muted-foreground">LOCAL MODELS</Text>
                  <Text class="text-[10px] text-muted-foreground">
                    {hardware().totalRamGb} GB RAM · ~{hardware().usableBudgetGb} GB safe
                  </Text>
                </View>
                <View class="gap-1">
                  <Each of={MODELS}>
                    {(model) => {
                      const isRunning = () => runningModelId() === model().id;
                      const isCached = () => Boolean(cachedModels()[model().id]);
                      const fit = () =>
                        evaluateModelFit(
                          model().rssGb,
                          contextMode(),
                          hardware().usableBudgetGb,
                          specMode() === "draft" && model().draftHfRepo ? 0.7 : 0,
                        );
                      return (
                        <View
                          role="button"
                          onPress={() => {
                            routeTarget.set("local");
                            void launchModel(model());
                          }}
                          class="rounded-md border px-2.5 py-1.5 gap-0.5"
                          style={{
                            borderColor: isRunning() ? "#2f855a" : "rgba(128,128,128,0.25)",
                            backgroundColor: isRunning() ? "rgba(47,133,90,0.12)" : "transparent",
                          }}
                        >
                          <View class="flex-row items-center justify-between">
                            <Text class="text-xs font-semibold text-foreground">
                              {model().name}
                            </Text>
                            <Text
                              class="text-[10px] font-medium"
                              style={{
                                color: isRunning()
                                  ? "#2f855a"
                                  : isCached()
                                    ? "#4f7da0"
                                    : "#888888",
                              }}
                            >
                              {isRunning()
                                ? "Running"
                                : isCached()
                                  ? `Cached · ${model().sizeLabel}`
                                  : `Download · ${model().sizeLabel}`}
                            </Text>
                          </View>
                          <View class="flex-row items-center justify-between gap-1">
                            <Text
                              class="text-[10px] text-muted-foreground flex-1"
                              style={{ numberOfLines: 1 }}
                            >
                              {model().description}
                            </Text>
                            <Text
                              class="text-[10px] font-medium"
                              style={{
                                color:
                                  fit().status === "fits"
                                    ? "#2f855a"
                                    : fit().status === "tight"
                                      ? "#d97706"
                                      : "#c94a4a",
                              }}
                            >
                              {fit().label}
                            </Text>
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                </View>
                <Text class="text-[10px] text-muted-foreground" style={{ numberOfLines: 2 }}>
                  {engineLog()}
                </Text>
                <If when={platform === "macos"}>
                  <View
                    role="button"
                    onPress={() => void copyText("wired-limit", wiredLimitCommand(hardware()))}
                    class="rounded border border-border bg-background px-2 py-1"
                  >
                    <Text class="text-[10px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {copiedKey() === "wired-limit"
                        ? "Copied macOS GPU unlock command!"
                        : `macOS +2 GB GPU: ${wiredLimitCommand(hardware())}`}
                    </Text>
                  </View>
                </If>
              </View>
            </If>

            {/* Presets */}
            <View class="gap-1.5">
              <Text class="text-xs font-semibold text-muted-foreground">PRESETS</Text>
              <View class="gap-1">
                <Each of={PRESETS}>
                  {(preset) => (
                    <View
                      role="button"
                      onPress={() => applyPreset(preset().id)}
                      class="rounded-md border px-2.5 py-1.5 gap-0.5"
                      style={{
                        borderColor:
                          activePresetId() === preset().id ? "#4f7da0" : "rgba(128,128,128,0.25)",
                        backgroundColor:
                          activePresetId() === preset().id
                            ? "rgba(79,125,160,0.12)"
                            : "transparent",
                      }}
                    >
                      <Text class="text-xs font-semibold text-foreground">{preset().label}</Text>
                      <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                        {preset().subtitle}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </View>

            {/* Threads */}
            <View class="gap-1.5">
              <Text class="text-xs font-semibold text-muted-foreground">THREADS</Text>
              <View class="gap-1">
                <Each of={sessions()}>
                  {(session) => (
                    <View
                      class="flex-row items-center justify-between rounded-md px-2 py-1"
                      style={{
                        backgroundColor:
                          activeSessionId() === session().id
                            ? "rgba(128,128,128,0.16)"
                            : "transparent",
                      }}
                    >
                      <View
                        role="button"
                        onPress={() => activeSessionId.set(session().id)}
                        class="flex-1 pr-2 py-0.5"
                      >
                        <Text class="text-xs text-foreground" style={{ numberOfLines: 1 }}>
                          {session().title}
                        </Text>
                      </View>
                      <View
                        role="button"
                        onPress={() => deleteSession(session().id)}
                        class="px-1 py-0.5"
                      >
                        <Text class="text-[11px] text-muted-foreground">×</Text>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </View>
        </Scroll>

        {/* Bottom Runtime Controls */}
        <View class="gap-2 border-t border-border pt-2.5">
          <View class="flex-row gap-1.5">
            <View
              role="button"
              onPress={toggleThinking}
              class="flex-1 items-center rounded-md border px-2 py-1.5"
              style={{
                borderColor: enableThinking() ? "#4f7da0" : "rgba(128,128,128,0.3)",
                backgroundColor: enableThinking() ? "rgba(79,125,160,0.16)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {enableThinking() ? "Thinking: ON" : "Thinking: OFF"}
              </Text>
            </View>
            <View
              role="button"
              onPress={() => cachePrompt.update((v) => !v)}
              class="flex-1 items-center rounded-md border px-2 py-1.5"
              style={{
                borderColor: cachePrompt() ? "#2f855a" : "rgba(128,128,128,0.3)",
                backgroundColor: cachePrompt() ? "rgba(47,133,90,0.14)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {cachePrompt() ? "KV Cache: ON" : "KV Cache: OFF"}
              </Text>
            </View>
          </View>
          <View class="flex-row gap-1.5">
            <View
              role="button"
              onPress={() => strictJson.update((v) => !v)}
              class="flex-1 items-center rounded-md border px-2 py-1"
              style={{
                borderColor: strictJson() ? "#4f7da0" : "rgba(128,128,128,0.3)",
                backgroundColor: strictJson() ? "rgba(79,125,160,0.16)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {strictJson() ? "JSON: ON" : "JSON: OFF"}
              </Text>
            </View>
            <View
              role="button"
              onPress={() => toolsEnabled.update((v) => !v)}
              class="flex-1 items-center rounded-md border px-2 py-1"
              style={{
                borderColor: toolsEnabled() ? "#2f855a" : "rgba(128,128,128,0.3)",
                backgroundColor: toolsEnabled() ? "rgba(47,133,90,0.14)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {toolsEnabled()
                  ? `Tools (${4 + (mcpConn()?.tools.length ?? 0)}): ON`
                  : "Tools: OFF"}
              </Text>
            </View>
          </View>
          <If when={toolsEnabled()}>
            <View class="flex-row gap-1 items-center">
              <Input
                value={mcpUrl()}
                onChange={(e) => mcpUrl.set(e.value)}
                onSubmit={() => void handleConnectMcp()}
                placeholder="MCP HTTP URL (optional)"
                class="flex-1 rounded border border-border bg-background px-2 py-1 text-[11px] text-foreground"
              />
              <View
                role="button"
                onPress={() => void handleConnectMcp()}
                class="rounded border border-border px-2 py-1"
              >
                <Text class="text-[10px] font-medium text-foreground">MCP</Text>
              </View>
            </View>
          </If>
          <View class="flex-row gap-1.5">
            <View
              role="button"
              onPress={() => ecoMode.update((v) => !v)}
              class="flex-1 items-center rounded-md border px-2 py-1"
              style={{
                borderColor: ecoMode() ? "#2f855a" : "rgba(128,128,128,0.3)",
                backgroundColor: ecoMode() ? "rgba(47,133,90,0.14)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {ecoMode() ? "Eco: ON" : "Eco: OFF"}
              </Text>
            </View>
            <View
              role="button"
              onPress={() => idleUnloadMins.update((m) => (m > 0 ? 0 : 10))}
              class="flex-1 items-center rounded-md border px-2 py-1"
              style={{
                borderColor: idleUnloadMins() > 0 ? "#2f855a" : "rgba(128,128,128,0.3)",
                backgroundColor: idleUnloadMins() > 0 ? "rgba(47,133,90,0.14)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {idleUnloadMins() > 0 ? `Idle: ${idleUnloadMins()}m` : "Idle: OFF"}
              </Text>
            </View>
          </View>
          <View class="flex-row gap-1.5">
            <View
              role="button"
              onPress={() => autoRoute.update((v) => !v)}
              class="flex-1 items-center rounded-md border px-2 py-1"
              style={{
                borderColor: autoRoute() ? "#2f855a" : "rgba(128,128,128,0.3)",
                backgroundColor: autoRoute() ? "rgba(47,133,90,0.14)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {autoRoute() ? "Auto-Route: ON" : "Auto-Route: OFF"}
              </Text>
            </View>
            <View
              role="button"
              onPress={() => localRag.update((v) => !v)}
              class="flex-1 items-center rounded-md border px-2 py-1"
              style={{
                borderColor: localRag() ? "#2f855a" : "rgba(128,128,128,0.3)",
                backgroundColor: localRag() ? "rgba(47,133,90,0.14)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {localRag() ? "Local RAG: ON" : "Local RAG: OFF"}
              </Text>
            </View>
          </View>
          <If when={platform === "macos"}>
            <View
              role="button"
              onPress={() =>
                engineBackend.update((b) => (b === "llama.cpp" ? "mlx" : "llama.cpp"))
              }
              class="items-center rounded-md border px-2 py-1"
              style={{
                borderColor: engineBackend() === "mlx" ? "#4f7da0" : "rgba(128,128,128,0.3)",
                backgroundColor:
                  engineBackend() === "mlx" ? "rgba(79,125,160,0.16)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                Engine: {engineBackend()}
              </Text>
            </View>
          </If>
          <View class="flex-row gap-1.5">
            <View
              role="button"
              onPress={cycleSpecMode}
              class="flex-1 items-center rounded-md border px-2 py-1"
              style={{
                borderColor: specMode() !== "ngram" ? "#4f7da0" : "rgba(128,128,128,0.3)",
                backgroundColor:
                  specMode() !== "ngram" ? "rgba(79,125,160,0.16)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {specLabel(specMode())}
              </Text>
            </View>
            <View
              role="button"
              onPress={() => cpuMoeOffload.update((v) => !v)}
              class="flex-1 items-center rounded-md border px-2 py-1"
              style={{
                borderColor: cpuMoeOffload() ? "#4f7da0" : "rgba(128,128,128,0.3)",
                backgroundColor: cpuMoeOffload() ? "rgba(79,125,160,0.16)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {cpuMoeOffload() ? "CPU MoE: ON" : "CPU MoE: Auto"}
              </Text>
            </View>
          </View>
          <View class="flex-row gap-1.5 items-center">
            <View
              role="button"
              onPress={cycleContextMode}
              class="rounded-md border px-2 py-1"
              style={{
                borderColor: contextMode() !== "16k" ? "#4f7da0" : "rgba(128,128,128,0.3)",
                backgroundColor:
                  contextMode() !== "16k" ? "rgba(79,125,160,0.16)" : "transparent",
              }}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {contextLabel(contextMode())}
              </Text>
            </View>
            <Input
              value={baseUrl()}
              onChange={(e) => baseUrl.set(e.value)}
              onSubmit={() => void refreshHealth()}
              placeholder="http://127.0.0.1:8080"
              class="flex-1 rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
            />
          </View>
        </View>
      </View>
      </If>

      {/* Main Chat Pane */}
      <View class="flex-1 bg-background">
        {/* Top Telemetry Bar */}
        <View class="flex-row items-center justify-between border-b border-border px-4 py-2.5 gap-2">
          <View class="flex-row items-center gap-2 flex-1 min-w-0">
            <View
              role="button"
              onPress={() => sidebarOpen.update((v) => !v)}
              class="rounded border border-border px-2 py-0.5"
            >
              <Text class="text-xs text-foreground">☰</Text>
            </View>
            <Text class="text-sm font-semibold text-foreground" style={{ numberOfLines: 1 }}>
              {activeSession().title}
            </Text>
            <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              max {maxTokens()} · {contextLabel(contextMode())}
            </Text>
          </View>
          <View class="flex-row items-center gap-2">
            <If when={lastMetrics()}>
              {(m) => (
                <Text class="text-xs font-medium" style={{ color: "#2f855a" }}>
                  {formatMetrics(m())}
                </Text>
              )}
            </If>
            <If when={desktop && routeTarget() === "local"}>
              <View
                role="button"
                onPress={() => void handleSaveKvSlot()}
                class="rounded-md border border-border px-2 py-1"
              >
                <Text class="text-[11px] text-muted-foreground">Save KV</Text>
              </View>
              <View
                role="button"
                onPress={() => void handleRestoreKvSlot()}
                class="rounded-md border border-border px-2 py-1"
              >
                <Text class="text-[11px] text-muted-foreground">Load KV</Text>
              </View>
            </If>
            <If when={desktop}>
              <View
                role="button"
                onPress={() => quickAskOpen.update((v) => !v)}
                class="rounded-md border border-border px-2 py-1"
              >
                <Text class="text-xs text-foreground">Quick Ask {shortcutLabel}</Text>
              </View>
            </If>
          </View>
        </View>

        {/* Messages Area */}
        <Scroll class="flex-1">
          <View class="p-5 gap-4">
            <If
              when={activeMessages().length > 0}
              else={
                <View class="gap-4 py-8 items-center">
                  <Text class="text-2xl font-semibold text-foreground">Stoa Local Workbench</Text>
                  <Text class="text-sm text-muted-foreground">
                    Click any model in the left sidebar to launch locally with N-gram speculative decoding and KV prefix reuse.
                  </Text>
                  <View class="flex-row gap-2 flex-wrap justify-center">
                    <Each of={QUICK_PROMPTS}>
                      {(item) => (
                        <View
                          role="button"
                          onPress={() => void sendPrompt(item().prompt)}
                          class="rounded-lg border border-border px-3 py-2 active:bg-muted/50"
                        >
                          <Text class="text-xs font-medium text-foreground">{item().label}</Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </View>
              }
            >
              <Each of={activeMessages()}>
                {(msg) => {
                  const blocks = () => parseContentBlocks(msg().content);
                  const isTraceOpen = () => Boolean(expandedReasoning()[msg().id]);
                  return (
                    <View
                      class="gap-1.5"
                      style={{
                        alignItems: msg().role === "user" ? "flex-end" : "flex-start",
                      }}
                    >
                      <Text class="text-[11px] font-semibold text-muted-foreground">
                        {msg().role === "user" ? "You" : serverStatus().modelName}
                      </Text>

                      {/* Collapsible Thinking Trace (collapsed by default) */}
                      <If when={Boolean(msg().reasoning)}>
                        <View class="rounded-md border border-border bg-muted/30 px-3 py-2 max-w-[700px] gap-1.5">
                          <View
                            role="button"
                            onPress={() => toggleReasoningCard(msg().id)}
                            class="flex-row items-center justify-between gap-4"
                          >
                            <Text class="text-[11px] font-semibold text-muted-foreground">
                              Thinking Trace · {(msg().reasoning ?? "").length} chars
                            </Text>
                            <Text class="text-[11px]" style={{ color: "#4f7da0" }}>
                              {isTraceOpen() ? "Collapse" : "Expand"}
                            </Text>
                          </View>
                          <If when={isTraceOpen()}>
                            <Text class="text-xs text-muted-foreground">{msg().reasoning}</Text>
                          </If>
                        </View>
                      </If>

                      {/* Tool Calls Trace */}
                      <If when={Boolean(msg().toolCalls && msg().toolCalls!.length > 0)}>
                        <View class="rounded-md border border-border bg-muted/30 px-3 py-2 max-w-[700px] gap-1.5">
                          <Text class="text-[11px] font-semibold text-muted-foreground">
                            Local Tools ({msg().toolCalls?.length ?? 0})
                          </Text>
                          <Each of={msg().toolCalls ?? []}>
                            {(tc) => (
                              <View class="gap-0.5">
                                <Text class="text-[11px] font-mono text-foreground">
                                  {tc().name}({tc().args})
                                </Text>
                                <If when={Boolean(tc().result)}>
                                  <Text
                                    class="text-[11px] text-muted-foreground"
                                    style={{ numberOfLines: 3 }}
                                  >
                                    {tc().result}
                                  </Text>
                                </If>
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>

                      {/* Message Content */}
                      <If
                        when={msg().role === "user"}
                        else={
                          <View class="rounded-xl bg-muted/40 px-3.5 py-2.5 max-w-[700px] gap-2.5">
                            <If
                              when={blocks().length > 0}
                              else={
                                <Text class="text-sm text-foreground">
                                  {msg().error ? "" : "…"}
                                </Text>
                              }
                            >
                              <Each of={blocks()}>
                                {(block) => (
                                  <If
                                    when={block().type === "code"}
                                    else={
                                      <Text class="text-sm text-foreground">{block().content}</Text>
                                    }
                                  >
                                    <View class="rounded-lg border border-border bg-background overflow-hidden">
                                      <View class="flex-row items-center justify-between border-b border-border bg-muted/50 px-3 py-1">
                                        <Text class="text-[11px] font-semibold text-muted-foreground">
                                          {(() => {
                                            const b = block();
                                            return b.type === "code" ? b.lang : "code";
                                          })()}
                                        </Text>
                                        <View
                                          role="button"
                                          onPress={() =>
                                            void copyText(`${msg().id}-${block().id}`, block().content)
                                          }
                                          class="px-1.5 py-0.5"
                                        >
                                          <Text
                                            class="text-[11px] font-medium"
                                            style={{ color: "#4f7da0" }}
                                          >
                                            {copiedKey() === `${msg().id}-${block().id}`
                                              ? "Copied"
                                              : "Copy"}
                                          </Text>
                                        </View>
                                      </View>
                                      <View class="p-3">
                                        <Text class="text-xs font-mono text-foreground">
                                          {block().content}
                                        </Text>
                                      </View>
                                    </View>
                                  </If>
                                )}
                              </Each>
                            </If>
                            <If when={Boolean(msg().error)}>
                              <Text class="text-xs" style={{ color: "#c94a4a" }}>
                                {msg().error}
                              </Text>
                            </If>
                          </View>
                        }
                      >
                        <View
                          class="rounded-xl px-3.5 py-2.5 max-w-[700px] gap-2"
                          style={{ backgroundColor: "#4f7da0" }}
                        >
                          <If when={Boolean(msg().images && msg().images!.length > 0)}>
                            <View class="flex-row gap-2 flex-wrap">
                              <Each of={msg().images ?? []}>
                                {(img) => <Image src={img().dataUrl} class="w-24 h-24 rounded-md" />}
                              </Each>
                            </View>
                          </If>
                          <Text class="text-sm" style={{ color: "#ffffff" }}>
                            {msg().content}
                          </Text>
                        </View>
                      </If>

                      {/* Assistant Footer: Metrics + Copy + Regenerate */}
                      <If when={msg().role === "assistant" && !streaming()}>
                        <View class="flex-row items-center gap-3">
                          <If when={msg().metrics}>
                            {(m) => (
                              <Text class="text-[11px] text-muted-foreground">
                                {formatMetrics(m())}
                              </Text>
                            )}
                          </If>
                          <If when={Boolean(msg().content)}>
                            <View
                              role="button"
                              onPress={() => void copyText(msg().id, msg().content)}
                            >
                              <Text class="text-[11px] text-muted-foreground">
                                {copiedKey() === msg().id ? "Copied" : "Copy"}
                              </Text>
                            </View>
                            <If when={platform === "macos"}>
                              <View
                                role="button"
                                onPress={() => speakOffline(msg().content)}
                              >
                                <Text class="text-[11px] text-muted-foreground">Speak</Text>
                              </View>
                            </If>
                          </If>
                          <View
                            role="button"
                            onPress={() => void regenerateMessage(msg().id)}
                          >
                            <Text class="text-[11px] text-muted-foreground">Regenerate</Text>
                          </View>
                        </View>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </If>
          </View>
        </Scroll>

        {/* Bottom Composer */}
        <View class="border-t border-border p-3 gap-2">
          <If when={pendingImages().length > 0}>
            <View class="flex-row gap-2 flex-wrap">
              <Each of={pendingImages()}>
                {(img) => (
                  <View class="flex-row items-center gap-1.5 rounded-md border border-border bg-muted/30 p-1">
                    <Image src={img().dataUrl} class="w-10 h-10 rounded" />
                    <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {img().name}
                    </Text>
                    <View
                      role="button"
                      onPress={() =>
                        pendingImages.update((list) => list.filter((x) => x.id !== img().id))
                      }
                      class="px-1"
                    >
                      <Text class="text-xs text-muted-foreground">×</Text>
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>
          <View class="flex-row items-end gap-2">
            <View class="flex-row gap-1">
              <View
                role="button"
                onPress={() => void attachPickedImages()}
                class="rounded-lg border border-border px-2.5 py-2.5 active:bg-muted/50"
              >
                <Text class="text-xs font-medium text-foreground">+ Img</Text>
              </View>
              <View
                role="button"
                onPress={() => void attachClipboardImage()}
                class="rounded-lg border border-border px-2.5 py-2.5 active:bg-muted/50"
              >
                <Text class="text-xs font-medium text-foreground">Paste</Text>
              </View>
            </View>
            <Input
              value={draft()}
              onChange={(e) => draft.set(e.value)}
              onSubmit={() => void sendPrompt()}
              multiline
              submitBehavior="submit"
              placeholder="Ask your local model or attach an image… (Return to send, Shift+Return for newline)"
              class="flex-1 min-h-[44px] max-h-[140px] rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
            />
            <If
              when={streaming()}
              else={
                <View
                  role="button"
                  onPress={() => void sendPrompt()}
                  class="rounded-lg bg-primary px-4 py-2.5 active:bg-primary/90"
                >
                  <Text class="text-sm font-medium text-primary-foreground">Send</Text>
                </View>
              }
            >
              <View
                role="button"
                onPress={stopStream}
                class="rounded-lg px-4 py-2.5"
                style={{ backgroundColor: "#c94a4a" }}
              >
                <Text class="text-sm font-medium" style={{ color: "#ffffff" }}>
                  Stop
                </Text>
              </View>
            </If>
          </View>
        </View>
      </View>
      <If when={desktop}>
        <QuickAskPanel
          open={quickAskOpen}
          onClose={() => quickAskOpen.set(false)}
          route={routeTarget}
          baseUrl={baseUrl}
          cloud={cloudConfig}
          modelName={() =>
            routeTarget() === "cloud"
              ? `Cloud · ${cloudConfig().model}`
              : serverStatus().modelName
          }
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
      defaultSize={{ width: 1080, height: 740 }}
      defaultPosition="center"
    >
      <App />
    </Window>
  ) : (
    <App />
  ),
);
