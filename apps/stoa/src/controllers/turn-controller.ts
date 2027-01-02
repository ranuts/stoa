import type { ShowNotice } from "../notice-duration";
import { batch, untracked } from "nsh";
import { executeAssistantTurn } from "../harness/agent-runner";
import { checkServerHealth, restoreKvSlot } from "../inference/client";
import { answerDrafts } from "../card-drafts";
import { resolveExactSlashCommand, type SlashCommand } from "../commands";
import type { SettingsTab } from "../components/EngineDrawer";
import type { WebSetupDecision } from "../components/WebSetupModal";
import type { ApprovalOutcome, ApprovalRequest } from "../harness";
import { listBuiltinConnectors } from "../connector-registry";
import { simulatorDevices, simulatorFrame } from "../simulator";
import { hydrateSessionMessages } from "../storage";
import { forkSessionAtMessage } from "./session-actions";
import { tr } from "../i18n";
import {
  addGathered,
  extractExplicitMemory,
  extractImplicitMemories,
  rememberFact,
  scopeLabel,
  workspaceScopeName,
} from "../harness/memory";
import { callRegistryMcpTool, registryToolsToOpenAI } from "../mcp-registry";
import { resolveEffectiveBackend } from "../inference/backends";
import type { ModelSpec } from "../inference/models";
import { detectPlatform, pathsOverlap } from "../platform";
import { sendRemoteAbort, sendRemotePrompt, type RemoteDesktopConfig } from "../remote-client";
import { compactForNewRun, wholeRequest, type AttachedDocument } from "../harness/rag";
import { lastReply } from "../task-state";
import { cancelRunRequest, closeRun, forgetRunRequest, isRunStarting, isScheduledRun, noteRunRequest } from "./scheduler";
import { createWorkCopyActions } from "./work-copy-actions";
import type { WorkCopies } from "../harness/work-copy";
import { nextId, showOwnWork, titleOf, type AppStore, type Overlays, type OwnWork, type QueuedItem } from "../store/useAppStore";
import type { ChatMessage, ImageAttachment, MessageVersion, Session, Supplement } from "../types";

export interface TurnControllerHooks {
  desktop: boolean;
  store: AppStore;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  openDrawer: (tab: SettingsTab) => void;
  showNotice: ShowNotice;
  /** `queued` is set when the command did not come from the composer. */
  executeSlashCommand: (cmd: SlashCommand, trailingText: string, queued?: QueuedPrompt) => void;
  requestToolApproval: (req: ApprovalRequest, sessionId: string) => Promise<ApprovalOutcome>;
  requestAskUser: (question: string, options: string[], sessionId: string) => Promise<string>;
  requestWebSetup: (query: string, sessionId: string) => Promise<WebSetupDecision>;
  onToggleChromeMcp: () => Promise<void>;
  onRefreshModelsAndGgufs: () => Promise<void>;
  /** Resolves with what went wrong, or null once the model answers. */
  onStartModel: (model: ModelSpec) => Promise<string | null>;
  onNotifyIfBackground: (title: string, body: string, sessionId: string) => void;
  onActivity: () => void;
  consumeIdleUnloadedModelId: () => string | null;
  /** Closes approval and question dialogs that belong to a stopped turn. */
  cancelPendingPrompts: (sessionId: string) => void;
  /** Read again after files were merged into it. */
  refreshWorkspaceFiles?: (dir: string) => Promise<void>;
  /** Tests bring their own. */
  workCopies?: WorkCopies;
}

/** A prompt that waits for its turn, with everything it was sent with. */
export interface QueuedPrompt extends QueuedItem {
  images: ImageAttachment[];
  /** Set once this device is to answer it. What was sent during the launch has none: a paired computer may. */
  workspaceDir?: string;
  /** Another thread changes files in there, and no copy of it can be made. */
  waitsForFolder?: string;
}

/** More at once would mostly wait for the same provider, and ask the user too many things. */
export const MAX_RUNS = 3;

/** A thread that is being answered, from the moment its request was taken until its folder is free again. */
interface Run {
  sessionId: string;
  abort: AbortController;
  /** The files that were attached when the reply began; null until then. */
  docs: AttachedDocument[] | null;
  /** Sent, but not in its thread yet: starting a local model can take minutes. */
  entry: QueuedPrompt | null;
  isLocal: boolean;
  /** Where it changes files: a git project as a whole, a copy, or a folder; "" when nowhere. */
  folder: string;
  /** The project or folder it wants to work in. */
  wanted: string;
}

/** Whether one of the folders is the other one or lies within it. */
const overlaps = (a: string, b: string): boolean => pathsOverlap(a, b);

const remoteQueuedImageCache = new Map<
  string,
  { images: ImageAttachment[]; imageOnly: boolean; at: number }
>();

function remoteQueuedKey(sessionId: string, text: string): string {
  return `${sessionId}::${text.slice(0, 4000)}`;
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

const folderName = (dir: string): string => dir.split(/[/\\]/).filter(Boolean).at(-1) ?? dir;

const LEGACY_ERROR = "Error: ";

/** Older releases kept a failed version as an answer that begins with "Error: ", without any measurements. */
const errorOfVersion = (v: MessageVersion): string | undefined =>
  v.error ??
  (!v.metrics && !v.interrupted && v.content.startsWith(LEGACY_ERROR)
    ? v.content.slice(LEGACY_ERROR.length)
    : undefined);

/** How long a message sent at launch waits for the paired computer before it goes back to the composer. */
const CONNECT_WAIT_MS = 8000;

export function createTurnController(hooks: TurnControllerHooks) {
  const { desktop, store, updateSession, openDrawer, showNotice } = hooks;
  const runs = new Map<string, Run>();
  const queuedEntries: QueuedPrompt[] = [];
  /** On a phone: what was sent during the launch goes to the computer first, and nothing may overtake it. */
  let isAwaitingComputer = false;
  let isClosing = false;

  /** What was asked for during the launch and is no message. */
  const afterLaunch: Array<() => void> = [];

  // While a phone shows a computer's threads, its own ones and what they are doing are set aside
  const ownThreads = () => store.localThreadsStash()?.sessions ?? store.sessions();
  const ownThread = (id: string) => ownThreads().find((s) => s.id === id);
  const updateOwn = (id: string, fn: (s: Session) => Session) => {
    const stash = store.localThreadsStash();
    if (!stash) {
      updateSession(id, fn);
      return;
    }
    store.localThreadsStash.set({ ...stash, sessions: stash.sessions.map((s) => (s.id === id ? fn(s) : s)) });
  };
  const updateOwnWork = (change: Partial<OwnWork>) =>
    batch(() => {
      store.ownWork.update((now) => ({ ...now, ...change }));
      if (!store.localThreadsStash()) showOwnWork(store, change);
    });
  const setRunning = (sessionId: string, isRunning: boolean) => {
    const others = untracked(store.ownWork).runningIds.filter((id) => id !== sessionId);
    updateOwnWork({ runningIds: isRunning ? [...others, sessionId] : others });
  };
  const setOverlay = (sessionId: string, overlay: Overlays[string] | null) => {
    const { [sessionId]: _, ...others } = untracked(store.ownWork).overlays;
    updateOwnWork({ overlays: overlay ? { ...others, [sessionId]: overlay } : others });
  };
  const isPaired = () => !desktop && store.remoteDesktop() !== null;
  const usesLocalModel = () => desktop && store.routeTarget() === "local";
  const isWaiting = (sessionId: string) => queuedEntries.some((e) => e.sessionId === sessionId);
  const isFolderTaken = (folder: string): boolean =>
    [...runs.values()].some((run) => run.folder !== "" && overlaps(run.folder, folder)) ||
    copies.isMergingInto(folder);
  /** A thread is answered one request at a time, and a local model does one thing at a time. */
  const hasNoRoom = (sessionId: string): boolean =>
    runs.has(sessionId) ||
    copies.isBusy(sessionId) ||
    runs.size >= MAX_RUNS ||
    (usesLocalModel() && [...runs.values()].some((run) => run.isLocal));

  /** Takes the place of a reply. Whoever does so has to give it back with `endRun`. */
  function beginRun(sessionId: string, entry: QueuedPrompt | null): Run {
    const run: Run = {
      sessionId,
      abort: new AbortController(),
      docs: null,
      entry,
      isLocal: usesLocalModel(),
      folder: "",
      wanted: "",
    };
    runs.set(sessionId, run);
    store.startingIds.update((ids) => [...ids, sessionId]);
    return run;
  }

  function endRun({ sessionId }: Run): void {
    runs.delete(sessionId);
    store.startingIds.update((ids) => ids.filter((id) => id !== sessionId));
    // Another run of the same task may still wait
    if (!isWaiting(sessionId)) closeRun(store, sessionId);
    drainQueue();
  }

  /**
   * Finds the folder a reply works in: the thread's own, or a copy of it while another thread changes
   * files there. Null when it has to wait for that thread instead.
   */
  async function takeFolder(run: Run, project: string): Promise<string | null> {
    const mayChangeFiles = store.toolsEnabled() || store.isCliSelected();
    if (!project || !mayChangeFiles) return project;
    const copy = await copies.copyOf(run.sessionId, project);
    if (copy?.folder) return (run.folder = copy.folder);
    run.wanted = await copies.rootOf(project);
    if (!isFolderTaken(run.wanted)) {
      run.folder = run.wanted;
      return project;
    }
    // Nobody may be there to merge what a scheduled run did, and it has time to wait
    if (copy || isRunStarting(run.sessionId)) return null;
    const made = await copies.make(run.sessionId, project);
    if (made) run.folder = made;
    return made;
  }

  /** A thread runs in its own folder; the window's folder only covers threads without one. */
  const workspaceForSession = (id: string): string =>
    ownThread(id)?.workspaceDir ?? store.workspaceDir();

  /** Reads a lazily loaded thread before it is appended to. Returns false if it cannot be read. */
  async function ensureMessagesLoaded(id: string): Promise<boolean> {
    if (ownThread(id)?.messagesLoaded !== false) return true;
    try {
      const messages = await hydrateSessionMessages(id);
      updateOwn(id, (s) =>
        s.messagesLoaded === false
          ? { ...s, messages, messagesLoaded: true, loadError: undefined }
          : s,
      );
      return true;
    } catch {
      updateOwn(id, (s) => (s.messagesLoaded === false ? { ...s, loadError: true } : s));
      showNotice(tr(store.locale(), "notices.threadReadFailed"), true);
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
    updateOwnWork({
      queued: queuedEntries.map(({ id, sessionId, text, images, supplement }) => ({
        id,
        sessionId,
        text: requestLabel(text, images),
        supplement,
      })),
    });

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
    const item = { id: nextId("mem"), content: fact, enabled: true, createdAt: Date.now(), scope };
    const saved = rememberFact(store.memories(), item);
    store.memories.set(saved.memories);
    const { dropped } = saved;
    showNotice(
      dropped
        ? tr(store.locale(), "notices.memoryReplaced", {
            scope: scopeLabel(scope),
            count: saved.memories.length,
            old: dropped.content.length > 60 ? `${dropped.content.slice(0, 60)}…` : dropped.content,
          })
        : tr(store.locale(), "notices.memorySaved", { scope: scopeLabel(scope) }),
    );
  };

  /** Pictures cannot join a running reply, commands are not for the model, and nothing may overtake. */
  const canJoinRunningReply = (sessionId: string, text: string, images: ImageAttachment[]): boolean =>
    store.midStreamBehavior() === "supplement" &&
    runs.has(sessionId) &&
    images.length === 0 &&
    // The running reply only knows the files that were attached when it began
    [null, store.attachedDocs.of(sessionId)].includes(runs.get(sessionId)?.docs ?? null) &&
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

  async function runAssistantTurn(
    run: Run,
    userText: string,
    images: ImageAttachment[],
    /** Where it works, and the folder the thread belongs to. */
    workspaceDir: string,
    projectDir: string,
    previousVersions?: MessageVersion[],
    supplements?: Supplement[],
  ) {
    hooks.onActivity();
    const { sessionId, abort } = run;
    const session = ownThread(sessionId);
    if (!session) return;

    copies.forgetCount(sessionId);
    setRunning(sessionId, true);
    store.startingIds.update((ids) => ids.filter((id) => id !== sessionId));
    abort.signal.addEventListener("abort", () => hooks.cancelPendingPrompts(sessionId), { once: true });
    const attachedDocs = store.attachedDocs.of(sessionId);
    run.docs = attachedDocs;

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
        supportsVision: canSee(m),
        ramGb: m.rssGb,
        maxContextTokens: store.localContextTokens(),
        fits: m.rssGb <= store.hardware().usableBudgetGb,
      }));
    const builtinCtx = {
      gmailSession: store.gmailSession(),
      simulatorEnabled: desktop && store.simulatorEnabled(),
    };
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
        takeSupplements: (maxChars) => takeSupplements(sessionId, projectDir, maxChars),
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
        cliMode: (agent) => store.cliModes()[agent],
        isUnattended: () => isScheduledRun(store, sessionId),
        workspaceDir,
        copyOf: workspaceDir === projectDir ? undefined : projectDir,
        workspaceFiles: projectDir === store.workspaceDir() ? store.workspaceFiles() : [],
        memories: store.memories(),
        systemPrompt: store.systemPrompt(),
        customSystemPrompt: store.customSystemPrompt(),
        chromeMcpConn: store.chromeMcpConn(),
        simulatorActive:
          desktop &&
          (simulatorFrame() !== null || simulatorDevices().some((d) => d.state === "booted")),
        extraMcpTools: [
          ...registryToolsToOpenAI(store.mcpRegistryConns(), store.mcpRegistryEntries()),
          ...builtinTools,
        ],
        callExtraMcpTool: async (toolName, rawArgs, signal) => {
          const liveCtx = {
            gmailSession: store.gmailSession(),
            simulatorEnabled: desktop && store.simulatorEnabled(),
          };
          for (const provider of listBuiltinConnectors()) {
            if (toolName.startsWith(provider.toolPrefix) && provider.isConnected(liveCtx)) {
              const out = await provider.callTool(toolName, rawArgs, liveCtx, signal);
              if (out !== null) return out;
            }
          }
          return callRegistryMcpTool(store.mcpRegistryConns(), toolName, rawArgs, signal, (before, now) =>
            store.mcpRegistryConns.update((list) => list.map((c) => (c === before ? now : c))),
          );
        },
        setStreamingOverlay: (overlay) => setOverlay(sessionId, overlay),
        updateSession: updateOwn,
        // The screen asks what the paired computer asks, so nobody would see these questions
        requestToolApproval: async (req) =>
          isPaired()
            ? { decision: "deny", feedback: "The user is looking at another device and cannot answer now." }
            : raceWithAbort(hooks.requestToolApproval(req, sessionId), abort.signal, {
                decision: "deny",
                feedback: "Aborted by user",
              }),
        requestAskUser: async (q, opts) =>
          isPaired() ? "" : raceWithAbort(hooks.requestAskUser(q, opts, sessionId), abort.signal, ""),
        requestWebSetup: async (q) =>
          !desktop || isPaired()
            ? "local-only"
            : raceWithAbort(hooks.requestWebSetup(q, sessionId), abort.signal, "local-only"),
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
          const scope = workspaceScopeName(projectDir);
          const candidates = extractImplicitMemories(uText, scope);
          if (candidates.length === 0) return;
          store.memories.update((list) => addGathered(list, candidates));
        },
        onPublishArtifact: (artifact) => {
          // It would take the place of what the user looks at in another thread
          if (store.activeSessionId() !== sessionId) return;
          batch(() => {
            store.activeArtifact.set(artifact);
            store.rightDockTab.set("artifact");
          });
        },
      });
    } finally {
      setRunning(sessionId, false);
      setOverlay(sessionId, null);
      run.docs = null;
      hooks.onActivity();
      if ((store.localThreadsStash()?.activeSessionId ?? store.activeSessionId()) !== sessionId) {
        updateOwn(sessionId, (s) => ({ ...s, unread: true }));
      }
      const finished = ownThread(sessionId);
      const latest = lastReply(finished);
      if (!abort.signal.aborted && !isClosing && finished && latest && (latest.content || latest.error)) {
        hooks.onNotifyIfBackground(
          tr(store.locale(), latest.error ? "notifications.failed" : "notifications.done", {
            title: titleOf(finished, store.t()),
          }),
          latest.error || latest.content,
          sessionId,
        );
      }
      await copies.settle(sessionId);
    }
  }

  /** Has the paired computer answer in `target`. Resolves with what went wrong, or null. */
  async function sendToComputer(
    remoteCfg: RemoteDesktopConfig,
    target: Session,
    text: string,
    images: ImageAttachment[],
  ): Promise<string | null> {
    const sent: ChatMessage = {
      id: nextId("msg"),
      role: "user",
      content: text,
      images: images.length > 0 ? images : undefined,
    };
    // While something runs the desktop queues the request, and the queue is shown instead
    const showsNow = !store.runningIds().includes(target.id) || target.messages.length === 0;
    const label = requestLabel(text, images);
    const queuedText = label.slice(0, 4000);
    const place = store.remotePlaces()[target.id];
    const shown = place?.folder || store.remoteWorkspaceDir();
    // The computer says so when one that was picked is gone
    const folder =
      target.messages.length === 0 ? (place?.chosen ?? store.remoteFolders()?.find((f) => f === shown)) : undefined;
    const optQueueId = !showsNow ? nextId("opt-q") : "";
    // The computer's threads are about to replace the list, and it does not have this one yet
    if (!store.localThreadsStash() && target.messages.length === 0) {
      store.phoneThreadIds.update((ids) => [...ids.filter((id) => id !== target.id), target.id]);
    }
    if (showsNow) {
      updateSession(target.id, (s) => ({
        ...s,
        title: s.messages.length === 0 ? label.slice(0, 32) : s.title,
        updatedAt: Date.now(),
        messages: [...s.messages, sent],
      }));
    } else {
      if (images.length > 0) {
        cacheRemoteQueuedImages(target.id, queuedText, images, !text);
      }
      store.queued.update((list) => [
        ...list,
        { id: optQueueId, sessionId: target.id, text: queuedText, supplement: false },
      ]);
    }
    try {
      await sendRemotePrompt(remoteCfg, text, target.id, images, folder);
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
              (q.text === queuedText ||
                (Math.min(q.text.length, queuedText.length) >= 200 &&
                  (q.text.startsWith(queuedText) || queuedText.startsWith(q.text)))),
          );
      if (optQueueId) {
        store.queued.update((list) => list.filter((q) => q.id !== optQueueId));
      }
      if (alreadyConfirmed) return null;
      if (store.remoteDesktop()?.url !== remoteCfg.url) return null;
      updateSession(target.id, (s) => {
        const messages = s.messages.filter((m) => m.id !== sent.id);
        return { ...s, messages, title: messages.length === 0 ? target.title : s.title };
      });
      const error = err instanceof Error ? err.message : String(err);
      return tr(store.locale(), "notices.desktopSendFailed", { error });
    }
    return null;
  }

  /**
   * `overrideWorkspaceDir` comes with what has waited for this device. It is answered here, even if a
   * computer was paired since.
   */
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
    // Queued behind the reply that asks, an answer would never be read
    const question = fromComposer && isForOpenThread && text ? store.openQuestion() : null;
    if (question && (isPaired() || !resolveExactSlashCommand(text, store.customSkills()))) {
      store.draft.set("", composerId);
      // A phone shows the card again when sending the answer fails
      answerDrafts.set(question.id, text);
      question.resolve(text, true);
      const docs = store.attachedDocs.of(composerId);
      if (hasPendingImages || (docs.length > 0 && docs !== runs.get(composerId)?.docs)) {
        showNotice(tr(store.locale(), "notices.answerWithoutFiles"));
      }
      return;
    }
    const targetIdForCheck = targetSessionId ?? composerId;
    if (fromComposer && !isWaiting(targetIdForCheck) && !runs.has(targetIdForCheck)) {
      forgetRunRequest(targetIdForCheck);
    }

    if (store.isLaunching() || isAwaitingComputer) {
      // The model, its key and the paired computer are not known yet
      const heldFor = targetSessionId ?? composerId;
      // The threads of a paired computer replace the list as soon as it answers
      if (!desktop) store.phoneThreadIds.update((ids) => [...ids.filter((id) => id !== heldFor), heldFor]);
      queuedEntries.push({
        id: nextId("msg"),
        sessionId: heldFor,
        text,
        images: pendingImgs,
        supplement: false,
      });
      takeComposerInput();
      syncQueued();
      return;
    }

    // Mobile Companion Mode: forward prompt directly to paired Desktop Stoa for execution
    const remoteCfg = !desktop && overrideWorkspaceDir === undefined ? store.remoteDesktop() : null;
    if (remoteCfg) {
      const target = targetSessionId
        ? store.sessions().find((s) => s.id === targetSessionId)
        : store.activeSession();
      takeComposerInput();
      // Grace window when resuming from background: wait briefly for WS/LAN probe before rejecting send
      if (!store.remoteConnected()) {
        const graceUntil = Date.now() + 3500;
        while (
          !store.remoteConnected() &&
          store.remoteDesktop()?.id === remoteCfg.id &&
          store.remoteDesktop()?.url === remoteCfg.url &&
          Date.now() < graceUntil
        ) {
          await new Promise<void>((r) => setTimeout(r, 120));
        }
      }
      // Re-verify active desktop did not switch or unpair during the grace window, and re-read latest target session
      const activeCfg = store.remoteDesktop();
      if (!activeCfg || activeCfg.id !== remoteCfg.id || activeCfg.url !== remoteCfg.url) {
        returnToComposer(fromComposer ? composerId : (target?.id ?? composerId), text, pendingImgs);
        return;
      }
      const liveTarget = target
        ? store.sessions().find((s) => s.id === target.id)
        : store.activeSession();
      const problem = liveTarget
        ? await sendToComputer(activeCfg, liveTarget, text, pendingImgs)
        : tr(store.locale(), "notices.threadGone");
      if (problem === null || store.remoteDesktop()?.url !== activeCfg.url) return;
      returnToComposer(fromComposer ? composerId : (liveTarget?.id ?? composerId), text, pendingImgs);
      showNotice(problem, true);
      return;
    }

    const sessionId = targetSessionId ?? store.activeSession().id;
    const entry: QueuedPrompt = {
      id: nextId("msg"),
      sessionId,
      text,
      images: pendingImgs,
      workspaceDir: overrideWorkspaceDir ?? workspaceForSession(sessionId),
      supplement: false,
    };
    takeComposerInput();
    const isCommand = resolveExactSlashCommand(text, store.customSkills()) !== null;
    // What a queued command sends comes before the rest of the queue
    const isBehind = overrideWorkspaceDir === undefined && isWaiting(sessionId);
    if (!isBehind && !(isCommand ? runs.has(sessionId) : hasNoRoom(sessionId))) {
      await startEntry(entry, fromComposer);
      return;
    }

    // Only loaded threads are saved, and a waiting request must survive the app closing
    void ensureMessagesLoaded(sessionId);
    const supplement = canJoinRunningReply(sessionId, text, pendingImgs);
    if (overrideWorkspaceDir !== undefined) {
      queuedEntries.unshift(entry);
      syncQueued();
    } else if (store.midStreamBehavior() === "steer" && store.ownWork().runningIds.includes(sessionId)) {
      queuedEntries.unshift(entry);
      syncQueued();
      runs.get(sessionId)?.abort.abort();
      showNotice(tr(store.locale(), "notices.steeringNow"));
    } else {
      queuedEntries.push({ ...entry, supplement });
      syncQueued();
      if (supplement) return;
      const isFull = !runs.has(sessionId) && runs.size >= MAX_RUNS;
      showNotice(
        isFull
          ? tr(store.locale(), "notices.waitsForRoom", { count: MAX_RUNS })
          : `${store.t().queuedLabel} (${queuedEntries.filter((e) => e.sessionId === sessionId).length})`,
      );
    }
  }

  /** Runs a command, or has a request answered. There has to be room for it. */
  async function startEntry(entry: QueuedPrompt, fromComposer: boolean): Promise<void> {
    const { sessionId, text, images } = entry;
    const workspaceDir = entry.workspaceDir ?? workspaceForSession(sessionId);
    const slash = resolveExactSlashCommand(text, store.customSkills());
    if (slash) {
      const queued = fromComposer ? undefined : { ...entry, workspaceDir };
      hooks.executeSlashCommand(slash, text.slice(slash.command.length).trim(), queued);
      // A command that starts no turn would otherwise leave the rest of the queue waiting
      drainQueue();
      return;
    }

    const run = beginRun(sessionId, entry);
    /** It was stopped before the reply began. What nobody typed does not go to the composer. */
    const callOff = async () => {
      if (!cancelRunRequest(store, sessionId)) returnToComposer(sessionId, text, images);
      run.entry = null;
      await copies.settle(sessionId);
    };
    try {
      if (!(await ensureMessagesLoaded(sessionId))) {
        if (!cancelRunRequest(store, sessionId)) returnToComposer(sessionId, text, images);
        run.entry = null;
        return;
      }
      const folder = await takeFolder(run, workspaceDir);
      if (!ownThread(sessionId)) {
        if (!cancelRunRequest(store, sessionId)) returnToComposer(sessionId, text, images);
        run.entry = null;
        await copies.settle(sessionId);
        showNotice(tr(store.locale(), "notices.threadGone"), true);
        return;
      }
      if (run.abort.signal.aborted) return await callOff();
      if (folder === null) {
        run.entry = null;
        queuedEntries.unshift({ ...entry, waitsForFolder: run.wanted });
        syncQueued();
        showNotice(tr(store.locale(), "notices.waitsForFolder", { folder: folderName(workspaceDir) }));
        return;
      }
      const modelProblem = await raceWithAbort(ensureLocalModel(images.length > 0), run.abort.signal, null);
      if (!ownThread(sessionId)) {
        if (!cancelRunRequest(store, sessionId)) returnToComposer(sessionId, text, images);
        run.entry = null;
        await copies.settle(sessionId);
        showNotice(tr(store.locale(), "notices.threadGone"), true);
        return;
      }
      if (run.abort.signal.aborted) return await callOff();
      rememberExplicit(text, workspaceDir);
      if (modelProblem) {
        run.entry = null;
        await copies.settle(sessionId);
        if (fromComposer) {
          returnToComposer(sessionId, text, images);
        } else {
          // Nobody may be watching, so the item itself has to say why nothing happened
          const requestId = nextId("msg");
          noteRunRequest(store, sessionId, requestId);
          updateOwn(sessionId, (s) => ({
            ...s,
            title: s.messages.length === 0 ? titleFrom(requestLabel(text, images)) : s.title,
            updatedAt: Date.now(),
            messages: [
              ...s.messages,
              { id: requestId, role: "user", content: text, images: images.length > 0 ? images : undefined },
              { id: nextId("msg"), role: "assistant", content: "", error: modelProblem },
            ],
          }));
        }
        return;
      }

      const cur = ownThread(sessionId);
      if (!cur || folder === null) {
        // The deletion can still be undone
        if (!cancelRunRequest(store, sessionId)) returnToComposer(sessionId, text, images);
        run.entry = null;
        showNotice(tr(store.locale(), "notices.threadGone"), true);
        return;
      }
      const userMsg: ChatMessage = {
        id: nextId("msg"),
        role: "user",
        content: text,
        images: images.length > 0 ? images : undefined,
      };
      run.entry = null;
      const isNewRun = noteRunRequest(store, sessionId, userMsg.id);
      updateOwn(sessionId, (s) => {
        const next = {
          ...s,
          title: s.messages.length === 0 ? titleFrom(requestLabel(text, images)) : s.title,
          updatedAt: Date.now(),
          messages: [...s.messages, userMsg],
        };
        return isNewRun ? compactForNewRun(next) : next;
      });

      await runAssistantTurn(run, text, images, folder, workspaceDir);
    } catch (err) {
      if (run.entry && ownThread(sessionId) && !cancelRunRequest(store, sessionId)) {
        returnToComposer(sessionId, text, images);
      }
      await copies.settle(sessionId).catch(() => undefined);
      showNotice(err instanceof Error ? err.message : String(err), true);
    } finally {
      endRun(run);
    }
  }

  /** Stops the running reply so that this thread's own queued prompt goes next. */
  function steerNow(sessionId: string) {
    if (!isWaiting(sessionId) || !store.ownWork().runningIds.includes(sessionId)) return;
    runs.get(sessionId)?.abort.abort();
  }

  /** Starts what waits and can start now. Within a thread nothing overtakes. */
  function drainQueue() {
    if (isClosing || store.isLaunching() || isAwaitingComputer) return;
    const seen = new Set<string>();
    for (const entry of [...queuedEntries]) {
      const { sessionId, waitsForFolder } = entry;
      if (seen.has(sessionId) || !queuedEntries.includes(entry)) continue;
      seen.add(sessionId);
      const isCommand = resolveExactSlashCommand(entry.text, store.customSkills()) !== null;
      if (isCommand ? runs.has(sessionId) : hasNoRoom(sessionId)) continue;
      if (waitsForFolder && isFolderTaken(waitsForFolder)) continue;
      queuedEntries.splice(queuedEntries.indexOf(entry), 1);
      void startEntry({ ...entry, waitsForFolder: undefined, supplement: false }, false);
    }
    syncQueued();
  }

  function removeQueued(id: string): QueuedPrompt | undefined {
    const at = queuedEntries.findIndex((e) => e.id === id);
    if (at < 0) return undefined;
    const [entry] = queuedEntries.splice(at, 1);
    cancelRunRequest(store, entry.sessionId);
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
    for (const id of ids) forgetRunRequest(id);
    for (const [id, run] of runs) if (gone.has(id)) run.abort.abort();
    return () => {
      if (dropped.length === 0) return;
      queuedEntries.push(...dropped);
      syncQueued();
      drainQueue();
    };
  }

  /** Without its vision file llama.cpp refuses images, and the other engines never take any. */
  const canSee = (model: ModelSpec) =>
    Boolean(store.cachedModels()[model.id]?.mmprojPath) &&
    resolveEffectiveBackend(model, store.engineBackend(), detectPlatform()) === "llama.cpp";

  /** Says so when neither this model nor one that Stoa may switch to can look at the attached images. */
  async function visionProblem(model: ModelSpec): Promise<string | null> {
    const isSeen = () => canSee(model) || (store.autoRoute() && store.allModels().some(canSee));
    if (isSeen()) return null;
    await hooks.onRefreshModelsAndGgufs();
    if (isSeen()) return null;
    const other = store.allModels().find(canSee);
    const problem = other
      ? tr(store.locale(), "notices.otherModelSees", { model: model.name, other: other.name })
      : tr(store.locale(), "notices.noModelSees", { model: model.name });
    showNotice(problem, true);
    return problem;
  }

  /** Wakes a downloaded model when none answers. Resolves with what went wrong, or null. */
  async function ensureLocalModel(hasImages = false): Promise<string | null> {
    if (!desktop || store.routeTarget() !== "local") return null;
    const health = await checkServerHealth(store.baseUrl());
    store.status.set(health);
    if (health.state === "online") {
      // Of a server the user started, or a model whose files are not known, only the server knows whether it can see
      const running = store.allModels().find((m) => m.id === store.runningModelId());
      return hasImages && running && store.cachedModels()[running.id] ? await visionProblem(running) : null;
    }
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
    if (hasImages) {
      const problem = await visionProblem(spec);
      if (problem) return problem;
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
    if (store.isLaunching()) {
      afterLaunch.push(() => void handleRegenerate(assistantMsgId));
      return;
    }
    let cur = store.activeSession();
    if (hasNoRoom(cur.id)) {
      const isFull = !runs.has(cur.id) && runs.size >= MAX_RUNS;
      const why = isFull ? "notices.retryWhileFull" : "notices.retryWhileBusy";
      showNotice(tr(store.locale(), why, { count: MAX_RUNS }));
      return;
    }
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
    // What it did is done, however it ended, and this is where that can be seen and undone
    const hasSteps = (oldAssistant.toolCalls?.length ?? 0) > 0 || (oldAssistant.deliverables?.length ?? 0) > 0;
    const priorVersions: MessageVersion[] =
      oldAssistant.versions && oldAssistant.versions.length > 0
        ? oldAssistant.versions.filter(
            (_, i) => !oldAssistant.error || hasSteps || i !== oldAssistant.activeVersionIndex,
          )
        : (oldAssistant.content && !oldAssistant.error) || hasSteps
          ? [
              {
                startedAt: oldAssistant.startedAt,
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
                error: oldAssistant.error,
                errorFix: oldAssistant.errorFix,
                filesElsewhere: oldAssistant.filesElsewhere,
              },
            ]
          : [];
    const run = beginRun(cur.id, null);
    try {
      const project = workspaceForSession(cur.id);
      const folder = await takeFolder(run, project);
      if (run.abort.signal.aborted) return await copies.settle(cur.id);
      if (folder === null) {
        showNotice(tr(store.locale(), "notices.retryWhileFolderBusy", { folder: folderName(project) }), true);
        return;
      }
      const hasImages = (prevUser.images?.length ?? 0) > 0;
      const modelProblem = await raceWithAbort(ensureLocalModel(hasImages), run.abort.signal, null);
      if (modelProblem) {
        await copies.settle(cur.id);
        updateOwn(cur.id, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === oldAssistant.id && (m.error || !m.content) ? { ...m, error: modelProblem } : m,
          ),
        }));
        return;
      }
      if (run.abort.signal.aborted) {
        await copies.settle(cur.id);
        return;
      }
      let missingTarget = false;
      updateOwn(cur.id, (s) => {
        const curIdx = s.messages.findIndex((m) => m.id === oldAssistant.id);
        if (curIdx < 0) {
          missingTarget = true;
          return s;
        }
        return { ...s, messages: s.messages.slice(0, curIdx) };
      });
      if (missingTarget) {
        await copies.settle(cur.id);
        return;
      }
      await runAssistantTurn(
        run,
        wholeRequest(prevUser.content, oldAssistant.supplements),
        prevUser.images ?? [],
        folder,
        project,
        priorVersions,
        oldAssistant.supplements,
      );
    } catch (err) {
      await copies.settle(cur.id).catch(() => undefined);
      showNotice(err instanceof Error ? err.message : String(err), true);
    } finally {
      endRun(run);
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
        const shown = m.activeVersionIndex ?? m.versions.length - 1;
        // The message knows best how the version on screen ended
        const { error, errorFix, interrupted, truncated } = m;
        return {
          ...m,
          versions: m.versions.map((version, i) =>
            i === shown ? { ...version, error, errorFix, interrupted, truncated } : version,
          ),
          startedAt: v.startedAt,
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
          error: errorOfVersion(v),
          errorFix: v.errorFix,
          filesElsewhere: v.filesElsewhere,
          activeVersionIndex: versionIndex,
        };
      }),
    }));
  }

  function abortTurn(sessionId: string) {
    const remoteCfg = !desktop ? store.remoteDesktop() : null;
    if (remoteCfg) {
      void sendRemoteAbort(remoteCfg, sessionId).catch((err) =>
        showNotice(err instanceof Error ? err.message : String(err), true),
      );
      return;
    }
    runs.get(sessionId)?.abort.abort();
  }

  const copies = createWorkCopyActions({
    store,
    showNotice,
    ownThread,
    updateOwn,
    workCopies: hooks.workCopies,
    ensureMessagesLoaded,
    refreshWorkspaceFiles: hooks.refreshWorkspaceFiles,
    isFolderTaken: (folder) => [...runs.values()].some((run) => run.folder !== "" && overlaps(run.folder, folder)),
    isAnswering: (sessionId) => runs.has(sessionId),
    onFree: drainQueue,
  });

  return {
    sendPrompt,
    handleRegenerate,
    handleSwitchVersion,
    abortTurn,
    /** Whether a reply changes files in there, or a copy is being merged into it. */
    isFolderTaken,
    mergeCopy: copies.merge,
    discardCopy: copies.discard,
    editQueued,
    removeQueued,
    steerNow,
    discardSessions,
    ensureMessagesLoaded,
    /** While the app closes, what waits stays where it is and is asked after the next start. */
    setClosing(closing: boolean): void {
      isClosing = closing;
      if (!closing) drainQueue();
    },
    /** Deals with what was asked for while the app was starting. */
    async startWaiting(): Promise<void> {
      void copies.countAll();
      for (const run of afterLaunch.splice(0)) run();
      if (!isPaired()) {
        drainQueue();
        return;
      }
      if (queuedEntries.length === 0) return;
      isAwaitingComputer = true;
      let unpairedDuringWait = false;
      try {
        const deadline = Date.now() + CONNECT_WAIT_MS;
        while (isPaired() && !store.remoteConnected() && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        if (!isPaired()) {
          unpairedDuringWait = true;
          return;
        }
        while (queuedEntries.length > 0) {
          if (!isPaired()) {
            unpairedDuringWait = true;
            return;
          }
          const { id, text, sessionId, images } = queuedEntries[0];
          const cfg = store.remoteDesktop();
          const target = store.sessions().find((s) => s.id === sessionId);
          const problem =
            cfg && target
              ? await sendToComputer(cfg, target, text, images)
              : tr(store.locale(), "notices.threadGone");
          if (problem !== null) {
            // The later ones may build on it, so they come back as well, in the order they were written
            for (const e of queuedEntries.splice(0).reverse()) returnToComposer(e.sessionId, e.text, e.images);
            syncQueued();
            showNotice(problem, true);
            return;
          }
          removeQueued(id);
          // The list on screen is the computer's by now
          store.queued.update((list) => list.filter((q) => q.id !== id));
        }
      } finally {
        isAwaitingComputer = false;
        if (unpairedDuringWait) drainQueue();
      }
    },
    /** Everything sent that is not in a thread yet, in the order it will run. */
    waitingEntries: (): readonly QueuedPrompt[] =>
      [...[...runs.values()].flatMap((run) => run.entry ?? []), ...queuedEntries],
  };
}
