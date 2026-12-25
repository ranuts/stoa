import { executeAssistantTurn } from "../agent-runner";
import { checkServerHealth, restoreKvSlot } from "../client";
import { resolveExactSlashCommand, type SlashCommand } from "../commands";
import type { SettingsTab } from "../components/EngineDrawer";
import type { WebSetupDecision } from "../components/WebSetupModal";
import type { ApprovalOutcome, ApprovalRequest } from "../harness";
import { callGmailTool, GMAIL_OPENAI_TOOLS, isGmailTool } from "../gmail";
import { tr } from "../i18n";
import { extractExplicitMemory, extractImplicitMemories, mergeMemories, workspaceScopeName } from "../memory";
import { callRegistryMcpTool, registryToolsToOpenAI } from "../mcp-registry";
import type { ModelSpec } from "../models";
import { sendRemoteAbort, sendRemotePrompt } from "../remote-client";
import { nextId, type AppStore } from "../store/useAppStore";
import type { ChatMessage, ImageAttachment, MessageVersion, Session } from "../types";

export interface TurnControllerHooks {
  desktop: boolean;
  store: AppStore;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  openDrawer: (tab: SettingsTab) => void;
  showNotice: (msg: string) => void;
  executeSlashCommand: (cmd: SlashCommand, trailingText: string) => void;
  requestToolApproval: (req: ApprovalRequest) => Promise<ApprovalOutcome>;
  requestAskUser: (question: string, options: string[]) => Promise<string>;
  requestWebSetup: (query: string) => Promise<WebSetupDecision>;
  onToggleChromeMcp: () => Promise<void>;
  onRefreshModelsAndGgufs: () => Promise<void>;
  onStartModel: (model: ModelSpec) => Promise<void>;
  onNotifyIfBackground: (title: string, body: string) => void;
  onActivity: () => void;
  consumeIdleUnloadedModelId: () => string | null;
}

export function createTurnController(hooks: TurnControllerHooks) {
  const { desktop, store, updateSession, openDrawer, showNotice } = hooks;
  let activeAbort: AbortController | null = null;
  let turnLock = false;
  const queuedEntries: Array<{ sessionId: string; text: string; images?: ImageAttachment[] }> = [];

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

  const syncQueuedLabels = () => {
    store.queuedPrompts.set(queuedEntries.map((e) => e.text));
  };

  async function runAssistantTurn(
    sessionId: string,
    userText: string,
    images: ImageAttachment[],
    previousVersions?: MessageVersion[],
  ) {
    hooks.onActivity();
    const session = store.sessions().find((s) => s.id === sessionId);
    if (!session) return;

    store.isGenerating.set(true);
    store.generatingSessionId.set(sessionId);
    activeAbort = new AbortController();

    try {
      await executeAssistantTurn({
        sessionId,
        session,
        userText,
        images,
        abortSignal: activeAbort.signal,
        nextId,
        previousVersions,
        locale: store.locale(),
        modelName: store.currentModelDisplay(),
        routeTarget: store.routeTarget(),
        baseUrl: store.baseUrl(),
        cloudConfig: store.cloudConfig(),
        cloudProviderKeys: store.cloudProviderKeys(),
        cloudProviderUrls: store.cloudProviderUrls(),
        cloudProviderModels: store.cloudProviderModels(),
        localRag: store.localRag(),
        attachedDocs: store.attachedDocs(),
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
        workspaceDir: store.workspaceDir(),
        workspaceFiles: store.workspaceFiles(),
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
        setEnableThinking: (v) => store.enableThinking.set(v),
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
            const lower = reason.toLowerCase();
            const shortReason = lower.includes("vision") || lower.includes("image")
              ? tr(store.locale(), "notices.routeVision")
              : lower.includes("hard") || lower.includes("logic") || lower.includes("reason")
                ? tr(store.locale(), "notices.routeDeepThink")
                : lower.includes("cloud")
                  ? tr(store.locale(), "notices.routeCloud")
                  : tr(store.locale(), "notices.routeFastChat");
            showNotice(tr(store.locale(), "notices.autoRouted", { model: spec.name, reason: shortReason }));
            await hooks.onStartModel(spec);
            return true;
          }
          return false;
        },
        onAutoExtractMemories: (uText, aText) => {
          const scope = workspaceScopeName(store.workspaceDir());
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
          if (desktop) store.workspacePanelOpen.set(true);
        },
      });
    } finally {
      store.isGenerating.set(false);
      store.generatingSessionId.set(null);
      activeAbort = null;
      hooks.onActivity();
      if (store.activeSessionId() !== sessionId) {
        updateSession(sessionId, (s) => ({ ...s, unread: true }));
      }
      const latest = store.sessions().find((s) => s.id === sessionId)?.messages.slice(-1)[0];
      if (latest && latest.role === "assistant" && latest.content) {
        hooks.onNotifyIfBackground("Stoa · Reply Ready", latest.content);
      }
    }
  }

  async function sendPrompt(
    overrideText?: string,
    targetSessionId?: string,
    overrideImages?: ImageAttachment[],
  ) {
    const text = (overrideText ?? store.draft()).trim();
    const pendingImgs = overrideImages ?? (!overrideText ? store.pendingImages() : []);
    const hasPendingImages = pendingImgs.length > 0;
    if (!text && !hasPendingImages) return;

    // Mobile Companion Mode: forward prompt directly to paired Desktop Stoa for execution
    const remoteCfg = !desktop ? store.remoteDesktop() : null;
    if (remoteCfg && text) {
      if (!overrideText) store.draft.set("");
      try {
        await sendRemotePrompt(remoteCfg, text, targetSessionId ?? store.activeSession().id);
        showNotice(tr(store.locale(), "remote.sentToDesktop"));
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        showNotice(`Desktop bridge: ${msg}`);
      }
      return;
    }

    const intendedSessionId = targetSessionId ?? store.activeSession().id;

    if (store.isGenerating() || turnLock) {
      const queuedImages = pendingImgs.length > 0 ? [...pendingImgs] : undefined;
      if (!overrideText) {
        store.draft.set("");
        store.pendingImages.set([]);
      }
      if (store.midStreamBehavior() === "steer") {
        queuedEntries.unshift({ sessionId: intendedSessionId, text, images: queuedImages });
        syncQueuedLabels();
        activeAbort?.abort();
        showNotice(tr(store.locale(), "notices.steeringNow"));
      } else {
        queuedEntries.push({ sessionId: intendedSessionId, text, images: queuedImages });
        syncQueuedLabels();
        showNotice(`${store.t().queuedLabel} (${queuedEntries.length})`);
      }
      return;
    }

    const slash = resolveExactSlashCommand(text, store.customSkills());
    if (slash) {
      hooks.executeSlashCommand(slash, text.slice(slash.command.length).trim());
      return;
    }

    // Proactive capture of explicit "remember ..." statements into scoped memory
    const explicitFact = extractExplicitMemory(text);
    if (explicitFact) {
      const scope = workspaceScopeName(store.workspaceDir());
      const merged = mergeMemories(store.memories(), [
        { id: nextId("mem"), content: explicitFact, enabled: true, createdAt: Date.now(), scope },
      ]);
      if (merged.length > store.memories().length) {
        store.memories.set(merged);
        showNotice(tr(store.locale(), "notices.memorySaved", { scope }));
      }
    }

    turnLock = true;
    try {
      // Auto-wake or auto-start a cached local model if local server is offline
      if (desktop && store.routeTarget() === "local") {
        const currentHealth = await checkServerHealth(store.baseUrl());
        store.status.set(currentHealth);
        if (currentHealth.state !== "online") {
          let targetSpec: ModelSpec | undefined;
          let shouldRestoreKv = false;
          const catalog = store.allModels();
          const idleId = hooks.consumeIdleUnloadedModelId();
          if (idleId) {
            targetSpec = catalog.find((m) => m.id === idleId);
            shouldRestoreKv = true;
          } else {
            const cached = store.cachedModels();
            targetSpec = catalog.find((m) => Boolean(cached[m.id]));
            if (!targetSpec) {
              await hooks.onRefreshModelsAndGgufs();
              const rescanned = store.cachedModels();
              targetSpec = catalog.find((m) => Boolean(rescanned[m.id]));
            }
          }

          if (targetSpec) {
            showNotice(tr(store.locale(), "notices.autoStarting", { model: targetSpec.name }));
            await hooks.onStartModel(targetSpec);
            if (shouldRestoreKv) {
              await restoreKvSlot(store.baseUrl(), `stoa-${targetSpec.id}.bin`).catch(() => undefined);
            }
          } else {
            openDrawer("models");
            showNotice(tr(store.locale(), "notices.noCachedLocal"));
            return;
          }
        }
      }

      const imgs = overrideImages ?? store.pendingImages();
      if (!overrideText) store.draft.set("");
      if (!overrideImages) store.pendingImages.set([]);

      const cur =
        store.sessions().find((s) => s.id === intendedSessionId) ?? store.activeSession();
      const displayText = text || (imgs.length > 0 ? `[${imgs.length} image${imgs.length > 1 ? "s" : ""}]` : "");
      const userMsg: ChatMessage = {
        id: nextId("msg"),
        role: "user",
        content: text,
        images: imgs.length > 0 ? imgs : undefined,
      };
      const nextTitle =
        cur.messages.length === 0
          ? displayText.slice(0, 32) + (displayText.length > 32 ? "…" : "")
          : cur.title;

      updateSession(cur.id, (s) => ({
        ...s,
        title: nextTitle,
        updatedAt: Date.now(),
        messages: [...s.messages, userMsg],
      }));
      await runAssistantTurn(cur.id, text, imgs);
    } catch (err) {
      showNotice(err instanceof Error ? err.message : String(err));
    } finally {
      turnLock = false;
      drainQueuedPrompt();
    }
  }

  function drainQueuedPrompt() {
    const nextQueued = queuedEntries.shift();
    syncQueuedLabels();
    if (nextQueued) {
      void sendPrompt(nextQueued.text, nextQueued.sessionId, nextQueued.images);
    }
  }

  async function handleRegenerate(assistantMsgId: string) {
    if (store.isGenerating() || turnLock) return;
    const cur = store.activeSession();
    const idx = cur.messages.findIndex((m) => m.id === assistantMsgId);
    if (idx <= 0) return;
    const prevUser = cur.messages[idx - 1];
    const oldAssistant = cur.messages[idx];
    if (prevUser.role !== "user") return;
    const priorVersions: MessageVersion[] =
      oldAssistant.versions && oldAssistant.versions.length > 0
        ? oldAssistant.versions
        : oldAssistant.content
          ? [
              {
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
    try {
      updateSession(cur.id, (s) => ({ ...s, messages: s.messages.slice(0, idx) }));
      await runAssistantTurn(cur.id, prevUser.content, prevUser.images ?? [], priorVersions);
    } finally {
      turnLock = false;
      drainQueuedPrompt();
    }
  }

  function handleSwitchVersion(msgId: string, versionIndex: number) {
    const cur = store.activeSession();
    updateSession(cur.id, (s) => ({
      ...s,
      messages: s.messages.map((m) => {
        if (m.id !== msgId || !m.versions || !m.versions[versionIndex]) return m;
        const v = m.versions[versionIndex];
        return {
          ...m,
          content: v.content,
          reasoning: v.reasoning,
          toolCalls: v.toolCalls,
          sources: v.sources,
          metrics: v.metrics,
          plan: v.plan,
          deliverables: v.deliverables,
          artifacts: v.artifacts,
          modelName: v.modelName,
          activeVersionIndex: versionIndex,
        };
      }),
    }));
  }

  function abortActiveTurn() {
    const remoteCfg = !desktop ? store.remoteDesktop() : null;
    if (remoteCfg) {
      void sendRemoteAbort(remoteCfg).catch(() => undefined);
      return;
    }
    activeAbort?.abort();
  }

  return {
    sendPrompt,
    handleRegenerate,
    handleSwitchVersion,
    abortActiveTurn,
  };
}
