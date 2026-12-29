import { batch } from "nsh";
import { executeAssistantTurn } from "../harness/agent-runner";
import { checkServerHealth, restoreKvSlot } from "../inference/client";
import { resolveExactSlashCommand, type SlashCommand } from "../commands";
import type { SettingsTab } from "../components/EngineDrawer";
import type { WebSetupDecision } from "../components/WebSetupModal";
import type { ApprovalOutcome, ApprovalRequest } from "../harness";
import { listBuiltinConnectors } from "../connector-registry";
import { hydrateSessionMessages } from "../storage";
import { forkSessionAtMessage } from "./session-actions";
import { tr } from "../i18n";
import { extractExplicitMemory, extractImplicitMemories, mergeMemories, scopeLabel, workspaceScopeName } from "../harness/memory";
import { callRegistryMcpTool, registryToolsToOpenAI } from "../mcp-registry";
import type { ModelSpec } from "../inference/models";
import { sendRemoteAbort, sendRemotePrompt } from "../remote-client";
import { compactForNewRun, wholeRequest, type AttachedDocument } from "../harness/rag";
import { lastReply } from "../task-state";
import { forgetRunRequest, isScheduledRun, noteRunRequest } from "./scheduler";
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

const remoteQueuedImageCache = new Map<
  string,
  { images: ImageAttachment[]; imageOnly: boolean; at: number }
>();

function remoteQueuedKey(sessionId: string, text: string): string {
  return `${sessionId}::${text}`;
}

export function cacheRemoteQueuedImages(
  sessionId: string,
  queuedText: string,
  images: ImageAttachment[],
  imageOnly: boolean,
): void {
  if (images.length === 0) return;
  const now = Date.now();
  for (const [k, v] of remoteQueuedImageCache) {
    if (now - v.at > 30 * 60_000) remoteQueuedImageCache.delete(k);
  }
  if (remoteQueuedImageCache.size >= 20) {
    const oldest = remoteQueuedImageCache.keys().next().value;
    if (oldest) remoteQueuedImageCache.delete(oldest);
  }
  remoteQueuedImageCache.set(remoteQueuedKey(sessionId, queuedText), {
    images: [...images],
    imageOnly,
    at: now,
  });
}

export function takeCachedRemoteQueuedImages(
  sessionId: string,
  queuedText: string,
): { images: ImageAttachment[]; imageOnly: boolean } | null {
  const key = remoteQueuedKey(sessionId, queuedText);
  const entry = remoteQueuedImageCache.get(key);
  if (!entry) return null;
  remoteQueuedImageCache.delete(key);
  return { images: entry.images, imageOnly: entry.imageOnly };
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
    showNotice(tr(store.locale(), "notices.memorySaved", { scope: scopeLabel(scope) }));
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

    batch(() => {
      store.isGenerating.set(true);
      store.generatingSessionId.set(sessionId);
    });
    const abort = new AbortController();
    activeAbort = abort;
    abort.signal.addEventListener("abort", hooks.cancelPendingPrompts, { once: true });
    const attachedDocs = store.attachedDocs.of(sessionId);
    runningDocs = attachedDocs;

    const activeLocalId = store.runningModelId() || store.lastModelId() || undefined;
    const activeLocalSpec = activeLocalId
      ? store.allModels().find((m) => m.id === activeLocalId)
      : undefined;
    const cachedMap = store.cachedModels();
    const cachedLocalModels = store
      .allModels()
      .filter((m) => Boolean(cachedMap[m.id]))
      .map((m) => ({
        id: m.id,
        supportsVision: /vision|vl|e4b|gemma4|llava|pixtral|qwen.*vl/i.test(`${m.id} ${m.name} ${m.description}`),
        ramGb: m.rssGb,
        maxContextTokens: store.localContextTokens(),
      }));
    const builtinCtx = { gmailSession: store.gmailSession() };
    const builtinTools = listBuiltinConnectors().flatMap((p) =>
      p.isConnected(builtinCtx) ? p.getTools() : [],
    );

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
        localModelId: activeLocalId,
        localModelSpec: activeLocalSpec,
        cachedLocalModels,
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
        reasoningEffort: store.reasoningEffort(),
        maxTokens: store.maxTokens(),
        temperature: store.temperature(),
        cachePrompt: store.cachePrompt(),
        strictJson: store.strictJson(),
        toolsEnabled: store.toolsEnabled(),
        permissionMode: () => store.permissionMode(),
        cliPermission: () => store.cliPermission(),
        isUnattended: () => isScheduledRun(store, sessionId),
        workspaceDir,
        workspaceFiles: workspaceDir === store.workspaceDir() ? store.workspaceFiles() : [],
        memories: store.memories(),
        systemPrompt: store.systemPrompt(),
        customSystemPrompt: store.customSystemPrompt(),
        mcpConn: store.mcpConn(),
        chromeMcpConn: store.chromeMcpConn(),
        extraMcpTools: [
          ...registryToolsToOpenAI(store.mcpRegistryConns(), store.mcpRegistryEntries()),
          ...builtinTools,
        ],
        callExtraMcpTool: async (toolName, rawArgs) => {
          const liveCtx = { gmailSession: store.gmailSession() };
          for (const provider of listBuiltinConnectors()) {
            if (toolName.startsWith(provider.toolPrefix) && provider.isConnected(liveCtx)) {
              const out = await provider.callTool(toolName, rawArgs, liveCtx);
              if (out !== null) return out;
            }
          }
          return callRegistryMcpTool(store.mcpRegistryConns(), toolName, rawArgs);
        },
        setStreamingOverlay: (v) => store.streamingOverlay.set(v),
        updateSession,
        requestToolApproval: (req) =>
          raceWithAbort(hooks.requestToolApproval(req), abort.signal, {
            decision: "deny",
            feedback: "Aborted by user",
          }),
        requestAskUser: (q, opts) =>
          raceWithAbort(hooks.requestAskUser(q, opts), abort.signal, ""),
        requestWebSetup: (q) =>
          raceWithAbort(hooks.requestWebSetup(q), abort.signal, "local-only"),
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
        onAutoExtractMemories: (uText) => {
          const scope = workspaceScopeName(workspaceDir);
          const candidates = extractImplicitMemories(uText, scope);
          if (candidates.length === 0) return;
          const merged = mergeMemories(store.memories(), candidates);
          if (merged.length > store.memories().length) {
            store.memories.set(merged);
          }
        },
        onPublishArtifact: (artifact) => {
          batch(() => {
            store.activeArtifact.set(artifact);
            store.rightDockTab.set("artifact");
          });
        },
      });
    } finally {
      batch(() => {
        store.isGenerating.set(false);
        store.generatingSessionId.set(null);
      });
      activeAbort = null;
      runningDocs = null;
      hooks.onActivity();
      if (store.activeSessionId() !== sessionId) {
        updateSession(sessionId, (s) => ({ ...s, unread: true }));
      }
      const finished = store.sessions().find((s) => s.id === sessionId);
      const latest = lastReply(finished);
      if (!abort.signal.aborted && finished && latest && (latest.content || latest.error)) {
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
    if (fromComposer) forgetRunRequest(targetSessionId ?? composerId);

    // Mobile Companion Mode: forward prompt directly to paired Desktop Stoa for execution
    const remoteCfg = !desktop ? store.remoteDesktop() : null;
    if (remoteCfg) {
      const target = store.sessions().find((s) => s.id === targetSessionId) ?? store.activeSession();
      const sent: ChatMessage = {
        id: nextId("msg"),
        role: "user",
        content: text,
        images: pendingImgs.length > 0 ? pendingImgs : undefined,
      };
      // While something runs the desktop queues the request, and the queue is shown instead
      const showsNow = !store.isGenerating() || target.messages.length === 0;
      const label = requestLabel(text, pendingImgs);
      const queuedText = label.slice(0, 200);
      const optQueueId = !showsNow ? nextId("opt-q") : "";
      takeComposerInput();
      if (showsNow) {
        updateSession(target.id, (s) => ({
          ...s,
          title: s.messages.length === 0 ? label.slice(0, 32) : s.title,
          updatedAt: Date.now(),
          messages: [...s.messages, sent],
        }));
      } else {
        if (pendingImgs.length > 0) {
          cacheRemoteQueuedImages(target.id, queuedText, pendingImgs, !text);
        }
        store.queued.update((list) => [
          ...list,
          { id: optQueueId, sessionId: target.id, text: queuedText, supplement: false },
        ]);
      }
      try {
        await sendRemotePrompt(remoteCfg, text, target.id, pendingImgs);
        if (optQueueId) {
          // Drop optimistic placeholder once desktop has had time to push either st.queued or st.sessions
          setTimeout(() => {
            store.queued.update((list) => list.filter((q) => q.id !== optQueueId));
          }, 1500);
        }
      } catch (err) {
        const alreadyConfirmed =
          Boolean(optQueueId) &&
          store
            .queued()
            .some(
              (q) =>
                !q.id.startsWith("opt-q-") &&
                q.sessionId === target.id &&
                q.text === queuedText,
            );
        if (optQueueId) {
          store.queued.update((list) => list.filter((q) => q.id !== optQueueId));
        }
        if (alreadyConfirmed) return;
        updateSession(target.id, (s) => {
          const messages = s.messages.filter((m) => m.id !== sent.id);
          return { ...s, messages, title: messages.length === 0 ? target.title : s.title };
        });
        const msg = err instanceof Error ? err.message : String(err);
        if (fromComposer) returnToComposer(composerId, text, pendingImgs);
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
          const requestId = nextId("msg");
          noteRunRequest(store, intendedSessionId, requestId);
          updateSession(intendedSessionId, (s) => ({
            ...s,
            title: s.messages.length === 0 ? titleFrom(requestLabel(text, pendingImgs)) : s.title,
            updatedAt: Date.now(),
            messages: [
              ...s.messages,
              {
                id: requestId,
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
      const isNewRun = noteRunRequest(store, cur.id, userMsg.id);
      updateSession(cur.id, (s) => {
        const next = {
          ...s,
          title: nextTitle,
          updatedAt: Date.now(),
          messages: [...s.messages, userMsg],
        };
        return isNewRun ? compactForNewRun(next) : next;
      });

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
                interrupted: oldAssistant.interrupted,
                truncated: oldAssistant.truncated,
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
          interrupted: v.interrupted,
          truncated: v.truncated,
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
