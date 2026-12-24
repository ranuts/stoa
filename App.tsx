import { computed, mount, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { checkServerHealth, streamChat } from "./src/client";
import { DEFAULT_BASE_URL, PRESETS, QUICK_PROMPTS } from "./src/presets";
import type { ChatMessage, ServerStatus, Session, TurnMetrics } from "./src/types";

let seq = 1;
const nextId = (prefix: string) => `${prefix}-${seq++}`;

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

function App() {
  const firstSession = makeSession("Local Workbench");
  const sessions = signal<Session[]>([firstSession]);
  const activeSessionId = signal<string>(firstSession.id);

  const baseUrl = signal<string>(DEFAULT_BASE_URL);
  const activePresetId = signal<string>(PRESETS[0].id);
  const enableThinking = signal<boolean>(PRESETS[0].enableThinking);
  const cachePrompt = signal<boolean>(PRESETS[0].cachePrompt);
  const maxTokens = signal<number>(PRESETS[0].maxTokens);
  const temperature = signal<number>(PRESETS[0].temperature);
  const systemPrompt = signal<string>(PRESETS[0].systemPrompt);

  const draft = signal<string>("");
  const streaming = signal<boolean>(false);
  const showReasoning = signal<boolean>(true);
  const lastMetrics = signal<TurnMetrics | null>(null);
  const serverStatus = signal<ServerStatus>({
    state: "checking",
    modelName: "Connecting…",
    detail: DEFAULT_BASE_URL,
  });

  let abortController: AbortController | null = null;

  const activeSession = computed(
    () => sessions().find((s) => s.id === activeSessionId()) ?? sessions()[0],
  );
  const activeMessages = computed(() => activeSession()?.messages ?? []);

  async function refreshHealth() {
    serverStatus.set({
      state: "checking",
      modelName: "Checking…",
      detail: baseUrl(),
    });
    const status = await checkServerHealth(baseUrl());
    serverStatus.set(status);
  }

  void refreshHealth();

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

  async function sendPrompt(overrideText?: string) {
    const text = (overrideText ?? draft()).trim();
    if (!text || streaming()) return;

    const sessionId = activeSession().id;
    const isFirstTurn = activeMessages().length === 0;
    const userMsg: ChatMessage = { id: nextId("u"), role: "user", content: text };
    const assistantId = nextId("a");
    const assistantMsg: ChatMessage = { id: assistantId, role: "assistant", content: "", reasoning: "" };

    if (!overrideText) draft.set("");

    sessions.update((list) =>
      list.map((s) =>
        s.id === sessionId
          ? {
              ...s,
              title: isFirstTurn ? text.slice(0, 26) : s.title,
              messages: [...s.messages, userMsg, assistantMsg],
            }
          : s,
      ),
    );

    const historyForRequest = [...activeMessages().slice(0, -1)];
    const controller = new AbortController();
    abortController = controller;
    streaming.set(true);

    try {
      const metrics = await streamChat({
        baseUrl: baseUrl(),
        systemPrompt: systemPrompt(),
        history: historyForRequest,
        enableThinking: enableThinking(),
        cachePrompt: cachePrompt(),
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

      lastMetrics.set(metrics);
      updateSessionMessages(sessionId, (msgs) =>
        msgs.map((m) => (m.id === assistantId ? { ...m, metrics } : m)),
      );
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

  return (
    <View class="flex-1 flex-row bg-background">
      {/* Left Sidebar */}
      <View
        class="w-[248px] border-r border-border bg-muted/30 p-3 gap-3"
        style={{ justifyContent: "space-between" }}
      >
        <View class="gap-3 flex-1">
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
                        : serverStatus().state === "checking"
                          ? "#d97706"
                          : "#c94a4a",
                  }}
                />
                <Text class="text-xs text-foreground flex-1" style={{ numberOfLines: 1 }}>
                  {serverStatus().modelName}
                </Text>
              </View>
              <View role="button" onPress={() => void refreshHealth()} class="px-1.5 py-0.5">
                <Text class="text-xs text-muted-foreground">Ping</Text>
              </View>
            </View>
          </View>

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
          <View class="gap-1.5 flex-1">
            <Text class="text-xs font-semibold text-muted-foreground">THREADS</Text>
            <Scroll class="flex-1">
              <View class="gap-1">
                <Each of={sessions()}>
                  {(session) => (
                    <View
                      role="button"
                      onPress={() => activeSessionId.set(session().id)}
                      class="rounded-md px-2.5 py-1.5"
                      style={{
                        backgroundColor:
                          activeSessionId() === session().id
                            ? "rgba(128,128,128,0.16)"
                            : "transparent",
                      }}
                    >
                      <Text class="text-xs text-foreground" style={{ numberOfLines: 1 }}>
                        {session().title}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </Scroll>
          </View>
        </View>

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
              <Text class="text-xs font-medium text-foreground">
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
              <Text class="text-xs font-medium text-foreground">
                {cachePrompt() ? "KV Cache: ON" : "KV Cache: OFF"}
              </Text>
            </View>
          </View>
          <View class="gap-1">
            <Text class="text-[11px] text-muted-foreground">llama-server URL</Text>
            <Input
              value={baseUrl()}
              onChange={(e) => baseUrl.set(e.value)}
              onSubmit={() => void refreshHealth()}
              placeholder="http://127.0.0.1:8080"
              class="rounded-md border border-border bg-background px-2 py-1 text-xs text-foreground"
            />
          </View>
        </View>
      </View>

      {/* Main Chat Pane */}
      <View class="flex-1 bg-background">
        {/* Top Telemetry Bar */}
        <View class="flex-row items-center justify-between border-b border-border px-4 py-2.5">
          <View class="flex-row items-center gap-2">
            <Text class="text-sm font-semibold text-foreground">{activeSession().title}</Text>
            <Text class="text-xs text-muted-foreground">
              max {maxTokens()} · temp {temperature().toFixed(1)}
            </Text>
          </View>
          <View class="flex-row items-center gap-3">
            <If when={lastMetrics()}>
              {(m) => <Text class="text-xs font-medium" style={{ color: "#2f855a" }}>{formatMetrics(m())}</Text>}
            </If>
            <View role="button" onPress={() => showReasoning.update((v) => !v)}>
              <Text class="text-xs text-muted-foreground">
                {showReasoning() ? "Hide Trace" : "Show Trace"}
              </Text>
            </View>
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
                    Native macOS client for llama-server with KV prefix reuse, N-gram telemetry, and Thinking controls.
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
                  <If when={serverStatus().state === "offline"}>
                    <View class="rounded-lg border border-border bg-muted/30 p-3 gap-1 max-w-[560px]">
                      <Text class="text-xs font-semibold text-foreground">
                        Start llama-server locally to connect:
                      </Text>
                      <Text class="text-xs text-muted-foreground">
                        llama-server -hf HauhauCS/Qwen3.5-9B-Uncensored-HauhauCS-Aggressive:Q6_K --port 8080 --jinja -c 16384 -fa on -ngl 99 --spec-type ngram-simple
                      </Text>
                    </View>
                  </If>
                </View>
              }
            >
              <Each of={activeMessages()}>
                {(msg) => (
                  <View
                    class="gap-1.5"
                    style={{
                      alignItems: msg().role === "user" ? "flex-end" : "flex-start",
                    }}
                  >
                    <Text class="text-[11px] font-semibold text-muted-foreground">
                      {msg().role === "user" ? "You" : serverStatus().modelName}
                    </Text>

                    <If when={showReasoning() && Boolean(msg().reasoning)}>
                      <View class="rounded-md border border-border bg-muted/30 px-3 py-2 max-w-[680px]">
                        <Text class="text-[11px] font-semibold text-muted-foreground">
                          Thinking Trace
                        </Text>
                        <Text class="text-xs text-muted-foreground">{msg().reasoning}</Text>
                      </View>
                    </If>

                    <View
                      class="rounded-xl px-3.5 py-2.5 max-w-[680px]"
                      style={{
                        backgroundColor:
                          msg().role === "user"
                            ? "#4f7da0"
                            : "rgba(128,128,128,0.12)",
                      }}
                    >
                      <Text
                        class="text-sm"
                        style={{
                          color: msg().role === "user" ? "#ffffff" : undefined,
                        }}
                      >
                        {msg().content || (msg().error ? "" : "…")}
                      </Text>
                      <If when={Boolean(msg().error)}>
                        <Text class="text-xs" style={{ color: "#c94a4a" }}>
                          {msg().error}
                        </Text>
                      </If>
                    </View>

                    <If when={msg().metrics}>
                      {(m) => (
                        <Text class="text-[11px] text-muted-foreground">{formatMetrics(m())}</Text>
                      )}
                    </If>
                  </View>
                )}
              </Each>
            </If>
          </View>
        </Scroll>

        {/* Bottom Composer */}
        <View class="border-t border-border p-3 gap-2">
          <View class="flex-row items-end gap-2">
            <Input
              value={draft()}
              onChange={(e) => draft.set(e.value)}
              onSubmit={() => void sendPrompt()}
              multiline
              submitBehavior="submit"
              placeholder="Ask your local model… (Return to send, Shift+Return for newline)"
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
    </View>
  );
}

mount(() => (
  <Window
    id="main"
    title="Stoa — Local LLM Workbench"
    defaultSize={{ width: 1040, height: 720 }}
    defaultPosition="center"
  >
    <App />
  </Window>
));
