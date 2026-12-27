import { batch } from "nsh";
import { executeAssistantTurn } from "../agent-runner";
import { checkServerHealth, restoreKvSlot } from "../client";
import { isCloudConfigReady } from "../cloud-presets";
import { resolveExactSlashCommand, type SlashCommand } from "../commands";
import type { SettingsTab } from "../components/EngineDrawer";
import type { WebSetupDecision } from "../components/WebSetupModal";
import type { ApprovalOutcome, ApprovalRequest } from "../harness";
import { callGmailTool, GMAIL_OPENAI_TOOLS, isGmailTool } from "../gmail";
import { hydrateSessionMessages } from "../storage";
import { forkSessionAtMessage } from "./session-actions";
import { tr } from "../i18n";
import { extractExplicitMemory, extractImplicitMemories, mergeMemories, workspaceScopeName } from "../memory";
import { callRegistryMcpTool, registryToolsToOpenAI } from "../mcp-registry";
import type { ModelSpec } from "../models";
import { isWebPlatform } from "../platform";
import { sendRemoteAbort, sendRemotePrompt } from "../remote-client";
import { wholeRequest, type AttachedDocument } from "../rag";
import { nextId, titleOf, type AppStore, type QueuedItem } from "../store/useAppStore";
import type { ChatMessage, ImageAttachment, MessageVersion, Session, Supplement } from "../types";

export interface TurnControllerHooks {
  desktop: boolean;
  store: AppStore;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  openDrawer: (tab: SettingsTab) => void;
  showNotice: (msg: string) => void;
  /** `queued` is set when the command did not come from the composer. */
  executeSlashCommand: (cmd: SlashCommand, trailingText: string, queued?: QueuedPrompt) => void;
  requestToolApproval: (req: ApprovalRequest) => Promise<ApprovalOutcome>;
  requestAskUser: (question: string, options: string[]) => Promise<string>;
  requestWebSetup: (query: string) => Promise<WebSetupDecision>;
  onToggleChromeMcp: () => Promise<void>;
  onRefreshModelsAndGgufs: () => Promise<void>;
  /** Resolves with what went wrong, or null once the model answers. */
  onStartModel: (model: ModelSpec) => Promise<string | null>;
  onNotifyIfBackground: (title: string, body: string, sessionId: string) => void;
  onActivity: () => void;
  consumeIdleUnloadedModelId: () => string | null;
  /** Closes approval and question dialogs that belong to a stopped turn. */
  cancelPendingPrompts: () => void;
}

/** A prompt that waits for its turn, with everything it was sent with. */
export interface QueuedPrompt extends QueuedItem {
  images: ImageAttachment[];
  workspaceDir: string;
}

/** Names a request that is nothing but pictures. */
const requestLabel = (text: string, images: ImageAttachment[]): string =>
  text || (images.length > 0 ? `[${images.length} image${images.length > 1 ? "s" : ""}]` : "");

const titleFrom = (request: string): string =>
  request.slice(0, 32) + (request.length > 32 ? "…" : "");

export function createTurnController(hooks: TurnControllerHooks) {
  const { desktop, store, updateSession, openDrawer, showNotice } = hooks;
  let activeAbort: AbortController | null = null;
  let turnLock = false;
  const queuedEntries: QueuedPrompt[] = [];
  /** Sent, but not in its thread yet: starting a local model can take minutes. */
  let startingEntry: QueuedPrompt | null = null;

  /** A thread runs in its own folder; the window's folder only covers threads without one. */
  const workspaceForSession = (id: string): string =>
    store.sessions().find((s) => s.id === id)?.workspaceDir ?? store.workspaceDir();

  /** Reads a lazily loaded thread before it is appended to. Returns false if it cannot be read. */
  async function ensureMessagesLoaded(id: string): Promise<boolean> {
    if (store.sessions().find((s) => s.id === id)?.messagesLoaded !== false) return true;
    try {
      const messages = await hydrateSessionMessages(id);
      updateSession(id, (s) =>
        s.messagesLoaded === false
          ? { ...s, messages, messagesLoaded: true, loadError: undefined }
          : s,
      );
      return true;
    } catch {
      updateSession(id, (s) => (s.messagesLoaded === false ? { ...s, loadError: true } : s));
      showNotice(tr(store.locale(), "notices.threadReadFailed"));
      return false;
    }
  }

  function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal, fallback: T): Promise<T> {
    if (signal.aborted) return Promise.resolve(fallback);
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => resolve(fallback);
      signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (v) => {
          signal.removeEventListener("abort", onAbort);
          resolve(v);
        },
        (err) => {
          signal.removeEventListener("abort", onAbort);
          reject(err);
        },
      );
    });
  }

  const syncQueued = () =>
    store.queued.set(
      queuedEntries.map(({ id, sessionId, text, images, supplement }) => ({
        id,
        sessionId,
        text: requestLabel(text, images),
        supplement,
      })),
    );

  /** Puts something back in the composer of its thread, in front of what was typed there since. */
  const returnToComposer = (sessionId: string, text: string, images: ImageAttachment[]) => {
    batch(() => {
      store.draft.update((now) => [text, now].filter((s) => s.trim()).join("\n"), sessionId);
      if (images.length > 0) store.pendingImages.update((now) => [...images, ...now], sessionId);
    });
  };

  /** Saves what an explicit "remember …" asks for. */
  const rememberExplicit = (text: string, workspaceDir: string) => {
    const fact = extractExplicitMemory(text);
    if (!fact) return;
    const scope = workspaceScopeName(workspaceDir);
    const merged = mergeMemories(store.memories(), [
      { id: nextId("mem"), content: fact, enabled: true, createdAt: Date.now(), scope },
    ]);
    if (merged.length <= store.memories().length) return;
    store.memories.set(merged);
    showNotice(tr(store.locale(), "notices.memorySaved", { scope }));
  };

  /** Pictures cannot join a running reply, commands are not for the model, and nothing may overtake. */
  const canJoinRunningReply = (sessionId: string, text: string, images: ImageAttachment[]): boolean =>
    store.midStreamBehavior() === "supplement" &&
    (sessionId === store.generatingSessionId() || sessionId === store.startingSessionId()) &&
    images.length === 0 &&
    // The running reply only knows the files that were attached when it began
    (runningDocs === null || runningDocs === store.attachedDocs.of(sessionId)) &&
    !resolveExactSlashCommand(text, store.customSkills()) &&
    store.toolsEnabled() &&
    !(store.routeTarget() === "cloud" && store.cloudConfig().baseUrl.startsWith("cli://")) &&
    !queuedEntries.some((e) => e.sessionId === sessionId && !e.supplement);

  function takeSupplements(sessionId: string, workspaceDir: string, maxChars: number): Supplement[] {
    const taken: QueuedPrompt[] = [];
    let room = maxChars;
    for (const entry of queuedEntries) {
      if (entry.sessionId !== sessionId) continue;
      room -= entry.text.length;
      // What stays behind keeps its place, so later ones may not pass it
      if (!entry.supplement || room < 0) break;
      taken.push(entry);
    }
    if (taken.length === 0) return [];
    queuedEntries.splice(0, queuedEntries.length, ...queuedEntries.filter((e) => !taken.includes(e)));
    syncQueued();
    for (const entry of taken) rememberExplicit(entry.text, workspaceDir);
    return taken.map(({ id, text }) => ({ id, text }));
  }

  let runningDocs: AttachedDocument[] | null = null;

  async function runAssistantTurn(
    sessionId: string,
    userText: string,
    images: ImageAttachment[],
    workspaceDir: string,
    previousVersions?: MessageVersion[],
    supplements?: Supplement[],
  ) {
    hooks.onActivity();
    const session = store.sessions().find((s) => s.id === sessionId);
    if (!session) return;

    store.isGenerating.set(true);
    store.generatingSessionId.set(sessionId);
    const abort = new AbortController();
    activeAbort = abort;
    abort.signal.addEventListener("abort", hooks.cancelPendingPrompts, { once: true });
    const attachedDocs = store.attachedDocs.of(sessionId);
    runningDocs = attachedDocs;

    try {
      await executeAssistantTurn({
        sessionId,
        session,
        userText,
        images,
        abortSignal: abort.signal,
        nextId,
        previousVersions,
        supplements,
        takeSupplements: (maxChars) => takeSupplements(sessionId, workspaceDir, maxChars),
        locale: store.locale(),
        modelName: store.currentModelDisplay(),
        routeTarget: store.routeTarget(),
        baseUrl: store.baseUrl(),
        cloudConfig: store.cloudConfig(),
        cloudProviderKeys: store.cloudProviderKeys(),
        cloudProviderUrls: store.cloudProviderUrls(),
        cloudProviderModels: store.cloudProviderModels(),
        localContextTokens: store.localContextTokens(),
        localRag: store.localRag(),
        attachedDocs,
        webSearchEnabled: store.webSearchEnabled(),
        chromeMcpAutoConnect: store.chromeMcpAutoConnect(),
        searchApiConfig: {
          provider: store.searchApiProvider(),
          apiKey: store.searchApiKey(),
        },
        autoRoute: store.autoRoute(),
        enableThinking: store.enableThinking(),
        maxTokens: store.maxTokens(),
        temperature: store.temperature(),
        cachePrompt: store.cachePrompt(),
        strictJson: store.strictJson(),
        toolsEnabled: store.toolsEnabled(),
        permissionMode: store.permissionMode(),
        workspaceDir,
        workspaceFiles: workspaceDir === store.workspaceDir() ? store.workspaceFiles() : [],
        memories: store.memories(),
        systemPrompt: store.systemPrompt(),
        customSystemPrompt: store.customSystemPrompt(),
        mcpConn: store.mcpConn(),
        chromeMcpConn: store.chromeMcpConn(),
        extraMcpTools: [
          ...registryToolsToOpenAI(store.mcpRegistryConns(), store.mcpRegistryEntries()),
          ...(store.gmailSession() ? GMAIL_OPENAI_TOOLS : []),
        ],
        callExtraMcpTool: (toolName, rawArgs) =>
          isGmailTool(toolName)
            ? callGmailTool(toolName, rawArgs)
            : callRegistryMcpTool(store.mcpRegistryConns(), toolName, rawArgs),
        setMaxTokens: (v) => store.maxTokens.set(v),
        setStreamingOverlay: (v) => store.streamingOverlay.set(v),
        updateSession,
        requestToolApproval: (req) =>
          raceWithAbort(hooks.requestToolApproval(req), activeAbort!.signal, {
            decision: "deny",
            feedback: "Aborted by user",
          }),
        requestAskUser: (q, opts) =>
          raceWithAbort(hooks.requestAskUser(q, opts), activeAbort!.signal, ""),
        requestWebSetup: (q) =>
          raceWithAbort(hooks.requestWebSetup(q), activeAbort!.signal, "local-only"),
        connectChromeMcp: async () => {
          await hooks.onToggleChromeMcp();
          return Boolean(store.chromeMcpConn());
        },
        openIntegrationsSettings: () => openDrawer("integrations"),
        disableWebSearch: () => store.webSearchEnabled.set(false),
        showNotice,
        onSuggestedLocalModel: async (suggestedId, reason) => {
          if (!desktop || store.routeTarget() !== "local") return false;
          if (store.runningModelId() === suggestedId) return false;
          const cached = store.cachedModels()[suggestedId];
          const spec = store.allModels().find((m) => m.id === suggestedId);
          if (cached && spec) {
            showNotice(tr(store.locale(), "notices.autoRouted", { model: spec.name, reason }));
            if ((await hooks.onStartModel(spec)) === null) return true;
            // The model that was answering has been stopped for this one, so bring it back
            await ensureLocalModel();
          }
          return false;
        },
        onAutoExtractMemories: (uText, aText) => {
          const scope = workspaceScopeName(workspaceDir);
          const candidates = extractImplicitMemories(uText, aText, scope);
          if (candidates.length === 0) return;
          const merged = mergeMemories(store.memories(), candidates);
          if (merged.length > store.memories().length) {
            store.memories.set(merged);
          }
        },
        onPublishArtifact: (artifact) => {
          store.activeArtifact.set(artifact);
          store.rightDockTab.set("artifact");
        },
      });
    } finally {
      store.isGenerating.set(false);
      store.generatingSessionId.set(null);
      activeAbort = null;
      runningDocs = null;
      hooks.onActivity();
      if (store.activeSessionId() !== sessionId) {
        updateSession(sessionId, (s) => ({ ...s, unread: true }));
      }
      const finished = store.sessions().find((s) => s.id === sessionId);
      const latest = finished?.messages.slice(-1)[0];
      if (!abort.signal.aborted && finished && latest?.role === "assistant" && (latest.content || latest.error)) {
        hooks.onNotifyIfBackground(
          tr(store.locale(), latest.error ? "notifications.failed" : "notifications.done", {
            title: titleOf(finished, store.t()),
          }),
          latest.error || latest.content,
          sessionId,
        );
      }
    }
  }

  async function sendPrompt(
    overrideText?: string,
    targetSessionId?: string,
    overrideImages?: ImageAttachment[],
    overrideWorkspaceDir?: string,
  ) {
    const fromComposer = overrideText === undefined;
    // The person may open another thread before this one has been dealt with
    const composerId = store.activeSessionId();
    const text = (overrideText ?? store.draft()).trim();
    // A request for another thread does not take along what is attached in the open one
    const isForOpenThread = !targetSessionId || targetSessionId === composerId;
    const pendingImgs = [...(overrideImages ?? (isForOpenThread ? store.pendingImages() : []))];
    const takeComposerInput = () => {
      if (fromComposer) store.draft.set("", composerId);
      if (!overrideImages && isForOpenThread) store.pendingImages.set([], composerId);
    };
    const hasPendingImages = pendingImgs.length > 0;
    if (!text && !hasPendingImages) return;

    // Mobile Companion Mode: forward prompt directly to paired Desktop Stoa for execution
    const remoteCfg = !desktop ? store.remoteDesktop() : null;
    if (remoteCfg) {
      if (hasPendingImages) {
        showNotice(tr(store.locale(), "remote.imagesStayHere"));
        return;
      }
      const target = store.sessions().find((s) => s.id === targetSessionId) ?? store.activeSession();
      if (store.remoteOutdated() && target.messages.length === 0) {
        showNotice(tr(store.locale(), "remote.updateDesktop"));
        return;
      }
      const sent: ChatMessage = { id: nextId("msg"), role: "user", content: text };
      // While something runs the desktop queues the request, and the queue is shown instead
      const showsNow = !store.isGenerating() || target.messages.length === 0;
      if (fromComposer) store.draft.set("", composerId);
      if (showsNow) {
        updateSession(target.id, (s) => ({
          ...s,
          title: s.messages.length === 0 ? text.slice(0, 32) : s.title,
          updatedAt: Date.now(),
          messages: [...s.messages, sent],
        }));
      }
      try {
        await sendRemotePrompt(remoteCfg, text, target.id);
      } catch (err) {
        updateSession(target.id, (s) => {
          const messages = s.messages.filter((m) => m.id !== sent.id);
          return { ...s, messages, title: messages.length === 0 ? target.title : s.title };
        });
        const msg = err instanceof Error ? err.message : String(err);
        if (fromComposer) returnToComposer(composerId, text, []);
        showNotice(tr(store.locale(), "notices.desktopSendFailed", { error: msg }));
      }
      return;
    }

    const intendedSessionId = targetSessionId ?? store.activeSession().id;

    if (store.isGenerating() || turnLock) {
      const entry: QueuedPrompt = {
        id: nextId("msg"),
        sessionId: intendedSessionId,
        text,
        images: pendingImgs,
        workspaceDir: workspaceForSession(intendedSessionId),
        supplement: canJoinRunningReply(intendedSessionId, text, pendingImgs),
      };
      takeComposerInput();
      // Only loaded threads are saved, and a waiting request must survive the app closing
      void ensureMessagesLoaded(intendedSessionId);
      const isRunningThread = intendedSessionId === store.generatingSessionId();
      if (store.midStreamBehavior() === "steer" && isRunningThread) {
        queuedEntries.unshift(entry);
        syncQueued();
        activeAbort?.abort();
        showNotice(tr(store.locale(), "notices.steeringNow"));
      } else {
        queuedEntries.push(entry);
        syncQueued();
        if (!entry.supplement) showNotice(`${store.t().queuedLabel} (${queuedEntries.length})`);
      }
      return;
    }

    const slash = resolveExactSlashCommand(text, store.customSkills());
    if (slash) {
      const queued = fromComposer
        ? undefined
        : {
            id: nextId("msg"),
            sessionId: intendedSessionId,
            text,
            images: pendingImgs,
            workspaceDir: overrideWorkspaceDir ?? workspaceForSession(intendedSessionId),
            supplement: false,
          };
      hooks.executeSlashCommand(slash, text.slice(slash.command.length).trim(), queued);
      // A command that starts no turn would otherwise leave the rest of the queue waiting.
      if (!turnLock && !store.isGenerating()) drainQueuedPrompt();
      return;
    }

    const workspaceDir = overrideWorkspaceDir ?? workspaceForSession(intendedSessionId);
    rememberExplicit(text, workspaceDir);

    turnLock = true;
    startingEntry = {
      id: nextId("msg"),
      sessionId: intendedSessionId,
      text,
      images: pendingImgs,
      workspaceDir,
      supplement: false,
    };
    store.startingSessionId.set(intendedSessionId);
    takeComposerInput();
    try {
      if (!(await ensureMessagesLoaded(intendedSessionId))) {
        returnToComposer(intendedSessionId, text, pendingImgs);
        return;
      }
      const modelProblem = await ensureLocalModel();
      if (modelProblem) {
        startingEntry = null;
        if (fromComposer) {
          returnToComposer(composerId, text, pendingImgs);
        } else {
          // Nobody may be watching, so the item itself has to say why nothing happened
          updateSession(intendedSessionId, (s) => ({
            ...s,
            title: s.messages.length === 0 ? titleFrom(requestLabel(text, pendingImgs)) : s.title,
            updatedAt: Date.now(),
            messages: [
              ...s.messages,
              {
                id: nextId("msg"),
                role: "user",
                content: text,
                images: pendingImgs.length > 0 ? pendingImgs : undefined,
              },
              { id: nextId("msg"), role: "assistant", content: "", error: modelProblem },
            ],
          }));
        }
        return;
      }

      const imgs = pendingImgs;
      const cur = store.sessions().find((s) => s.id === intendedSessionId);
      if (!cur) {
        // The deletion can still be undone
        returnToComposer(intendedSessionId, text, pendingImgs);
        showNotice(tr(store.locale(), "notices.threadGone"));
        return;
      }
      const userMsg: ChatMessage = {
        id: nextId("msg"),
        role: "user",
        content: text,
        images: imgs.length > 0 ? imgs : undefined,
      };
      const nextTitle =
        cur.messages.length === 0 ? titleFrom(requestLabel(text, imgs)) : cur.title;

      startingEntry = null;
      updateSession(cur.id, (s) => ({
        ...s,
        title: nextTitle,
        updatedAt: Date.now(),
        messages: [...s.messages, userMsg],
      }));

      // Zero-friction interactive Web preview when no Cloud API key is configured yet
      if (
        isWebPlatform() &&
        !isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls())
      ) {
        const isZh = store.locale() === "zh";
        const demoId = nextId("msg");
        const demoReasoning = isZh
          ? `检测到当前处于 Stoa Web 体验模式，尚未配置云端 API Key。\n准备展示流式排版、可折叠思考过程与接入指引，帮助用户 1 分钟内切换为真实云端对话或下载原生客户端。`
          : `Detected Stoa Web preview mode with no Cloud API key configured yet.\nPreparing a live streaming walkthrough with collapsible reasoning, Markdown formatting, and quick setup steps.`;
        const demoReply = isZh
          ? [
              `你刚才问了：「**${text.slice(0, 120)}**」`,
              "",
              "当前是 **Stoa Web 体验模式**（无需注册即可预览界面与流式渲染）。接下来有两种方式开启完整实时对话：",
              "",
              "1. **在浏览器直接对话（BYOK 云端 API）**：点击左下角 **设置 → 模型**，填入 OpenRouter / DeepSeek / OpenAI / Gemini 等 API Key（仅保存在当前浏览器本地）。",
              "2. **下载原生客户端（推荐 · ~14 MB）**：前往 [stoa.chaxus.com/download](https://stoa.chaxus.com/download) 下载 **macOS / Windows / Linux / Android / iOS** 原生客户端，解锁本地 `llama.cpp` / Apple MLX 零费用离线推理、离线 Whisper 语音与 Seatbelt 工作区沙箱。",
              "",
              "```bash",
              "# macOS 一键安装",
              "brew install --cask chaxus/stoa/stoa",
              "```",
            ].join("\n")
          : [
              `You asked: "**${text.slice(0, 120)}**"`,
              "",
              "You're currently in **Stoa Web Preview Mode** (zero-friction UI & streaming preview). Two ways to unlock full live responses:",
              "",
              "1. **Chat right in the browser (BYOK Cloud API)**: Open **Settings → Models** and paste an OpenRouter, DeepSeek, OpenAI, or Gemini API key (stored locally in your browser).",
              "2. **Download the native app (Recommended · ~14 MB)**: Visit [stoa.chaxus.com/download](https://stoa.chaxus.com/download) for **macOS, Windows, Linux, Android & iOS** to run local `llama.cpp` / Apple MLX models offline with Whisper dictation and Seatbelt sandboxing.",
              "",
              "```bash",
              "# Install on macOS via Homebrew",
              "brew install --cask chaxus/stoa/stoa",
              "```",
            ].join("\n");

        updateSession(cur.id, (s) => ({
          ...s,
          messages: [
            ...s.messages,
            { id: demoId, role: "assistant", content: "", modelName: "Stoa Web Preview" },
          ],
        }));
        store.isGenerating.set(true);
        store.generatingSessionId.set(cur.id);
        const ctrl = new AbortController();
        activeAbort = ctrl;
        try {
          let rAcc = "";
          for (let i = 0; i < demoReasoning.length; i += 14) {
            if (ctrl.signal.aborted) break;
            rAcc += demoReasoning.slice(i, i + 14);
            store.streamingOverlay.set({ msgId: demoId, content: "", reasoning: rAcc });
            await new Promise((r) => setTimeout(r, 18));
          }
          let cAcc = "";
          for (let i = 0; i < demoReply.length; i += 18) {
            if (ctrl.signal.aborted) break;
            cAcc += demoReply.slice(i, i + 18);
            store.streamingOverlay.set({ msgId: demoId, content: cAcc, reasoning: rAcc });
            await new Promise((r) => setTimeout(r, 16));
          }
          updateSession(cur.id, (s) => ({
            ...s,
            updatedAt: Date.now(),
            messages: s.messages.map((m) =>
              m.id === demoId
                ? { ...m, content: cAcc || demoReply, reasoning: rAcc || demoReasoning }
                : m,
            ),
          }));
        } finally {
          store.streamingOverlay.set(null);
          store.isGenerating.set(false);
          store.generatingSessionId.set(null);
          activeAbort = null;
        }
        return;
      }

      await runAssistantTurn(cur.id, text, imgs, workspaceDir);
    } catch (err) {
      if (startingEntry) returnToComposer(intendedSessionId, text, pendingImgs);
      showNotice(err instanceof Error ? err.message : String(err));
    } finally {
      turnLock = false;
      startingEntry = null;
      store.startingSessionId.set(null);
      drainQueuedPrompt();
    }
  }

  /** Stops the running reply so that this thread's own queued prompt goes next. */
  function steerNow(sessionId: string) {
    const at = queuedEntries.findIndex((e) => e.sessionId === sessionId);
    if (at < 0 || store.generatingSessionId() !== sessionId) return;
    queuedEntries.unshift(...queuedEntries.splice(at, 1));
    syncQueued();
    activeAbort?.abort();
  }

  function drainQueuedPrompt() {
    const nextQueued = queuedEntries.shift();
    syncQueued();
    if (nextQueued) {
      void sendPrompt(
        nextQueued.text,
        nextQueued.sessionId,
        nextQueued.images,
        nextQueued.workspaceDir,
      );
    }
  }

  function removeQueued(id: string): QueuedPrompt | undefined {
    const at = queuedEntries.findIndex((e) => e.id === id);
    if (at < 0) return undefined;
    const [entry] = queuedEntries.splice(at, 1);
    syncQueued();
    return entry;
  }

  /** Takes a waiting message back into the composer of its thread. */
  function editQueued(id: string) {
    batch(() => {
      const entry = removeQueued(id);
      if (entry) returnToComposer(entry.sessionId, entry.text, entry.images);
    });
  }

  /** Stops the work of deleted threads and drops what they still had queued. Returns how to queue it again. */
  function discardSessions(ids: string[]): () => void {
    const gone = new Set(ids);
    const dropped = queuedEntries.filter((e) => gone.has(e.sessionId));
    const kept = queuedEntries.filter((e) => !gone.has(e.sessionId));
    queuedEntries.splice(0, queuedEntries.length, ...kept);
    syncQueued();
    const running = store.generatingSessionId();
    if (running && gone.has(running)) activeAbort?.abort();
    return () => {
      if (dropped.length === 0) return;
      queuedEntries.push(...dropped);
      syncQueued();
      if (!store.isGenerating() && !turnLock) drainQueuedPrompt();
    };
  }

  /** Wakes a downloaded model when none answers. Resolves with what went wrong, or null. */
  async function ensureLocalModel(): Promise<string | null> {
    if (!desktop || store.routeTarget() !== "local") return null;
    const health = await checkServerHealth(store.baseUrl());
    store.status.set(health);
    if (health.state === "online") return null;
    const catalog = store.allModels();
    const idleId = hooks.consumeIdleUnloadedModelId();
    let spec = idleId ? catalog.find((m) => m.id === idleId) : undefined;
    if (!spec) {
      // The model used last comes before whichever is listed first
      const pick = () => {
        const cached = store.cachedModels();
        const usable = catalog.filter((m) => Boolean(cached[m.id]));
        return usable.find((m) => m.id === store.lastModelId()) ?? usable[0];
      };
      spec = pick();
      if (!spec) {
        await hooks.onRefreshModelsAndGgufs();
        spec = pick();
      }
    }
    if (!spec) {
      openDrawer("models");
      showNotice(tr(store.locale(), "notices.noCachedLocal"));
      return tr(store.locale(), "task.needsModel");
    }
    showNotice(tr(store.locale(), "notices.autoStarting", { model: spec.name }));
    const problem = await hooks.onStartModel(spec);
    if (problem && (await checkServerHealth(store.baseUrl())).state === "online") return null;
    if (!problem && idleId) {
      await restoreKvSlot(store.baseUrl(), `stoa-${spec.id}.bin`).catch(() => undefined);
    }
    return problem;
  }

  async function handleRegenerate(assistantMsgId: string) {
    if (store.isGenerating() || turnLock) return;
    let cur = store.activeSession();
    const idx = cur.messages.findIndex((m) => m.id === assistantMsgId);
    if (idx <= 0) return;
    if (cur.messages[idx - 1].role !== "user") return;
    if (idx < cur.messages.length - 1) {
      // Redoing an earlier reply drops what followed it, so that happens in a copy
      forkSessionAtMessage(store, assistantMsgId, showNotice);
      cur = store.activeSession();
    }
    const prevUser = cur.messages[idx - 1];
    const oldAssistant = cur.messages[idx];
    const priorVersions: MessageVersion[] =
      oldAssistant.versions && oldAssistant.versions.length > 0
        ? oldAssistant.versions.filter(
            (_, i) => !oldAssistant.error || i !== oldAssistant.activeVersionIndex,
          )
        : oldAssistant.content && !oldAssistant.error
          ? [
              {
                supplements: oldAssistant.supplements,
                content: oldAssistant.content,
                reasoning: oldAssistant.reasoning,
                toolCalls: oldAssistant.toolCalls,
                sources: oldAssistant.sources,
                metrics: oldAssistant.metrics,
                plan: oldAssistant.plan,
                deliverables: oldAssistant.deliverables,
                artifacts: oldAssistant.artifacts,
                modelName: oldAssistant.modelName,
              },
            ]
          : [];
    turnLock = true;
    store.startingSessionId.set(cur.id);
    try {
      const modelProblem = await ensureLocalModel();
      if (modelProblem) {
        updateSession(cur.id, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === oldAssistant.id && (m.error || !m.content) ? { ...m, error: modelProblem } : m,
          ),
        }));
        return;
      }
      updateSession(cur.id, (s) => ({ ...s, messages: s.messages.slice(0, idx) }));
      await runAssistantTurn(
        cur.id,
        wholeRequest(prevUser.content, oldAssistant.supplements),
        prevUser.images ?? [],
        workspaceForSession(cur.id),
        priorVersions,
        oldAssistant.supplements,
      );
    } finally {
      turnLock = false;
      store.startingSessionId.set(null);
      drainQueuedPrompt();
    }
  }

  function handleSwitchVersion(msgId: string, versionIndex: number) {
    const cur = store.activeSession();
    updateSession(cur.id, (s) => ({
      ...s,
      cliSyncedIds: undefined,
      messages: s.messages.map((m) => {
        if (m.id !== msgId || !m.versions || !m.versions[versionIndex]) return m;
        const v = m.versions[versionIndex];
        return {
          ...m,
          supplements: v.supplements,
          content: v.content,
          reasoning: v.reasoning,
          toolCalls: v.toolCalls,
          sources: v.sources,
          metrics: v.metrics,
          plan: v.plan,
          deliverables: v.deliverables,
          artifacts: v.artifacts,
          modelName: v.modelName,
          error: undefined,
          activeVersionIndex: versionIndex,
        };
      }),
    }));
  }

  function abortActiveTurn() {
    const remoteCfg = !desktop ? store.remoteDesktop() : null;
    if (remoteCfg) {
      void sendRemoteAbort(remoteCfg, store.activeSession().id).catch((err) =>
        showNotice(err instanceof Error ? err.message : String(err)),
      );
      return;
    }
    activeAbort?.abort();
  }

  return {
    sendPrompt,
    handleRegenerate,
    handleSwitchVersion,
    abortActiveTurn,
    editQueued,
    removeQueued,
    steerNow,
    discardSessions,
    ensureMessagesLoaded,
    /** Everything sent that is not in a thread yet, in the order it will run. */
    waitingEntries: (): readonly QueuedPrompt[] =>
      startingEntry ? [startingEntry, ...queuedEntries] : queuedEntries,
  };
}
