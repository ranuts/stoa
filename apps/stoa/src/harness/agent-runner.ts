import { CLOUD_CONTEXT_TOKENS } from "./context-window";
import { CliFolderError, CliModeError, ShutdownError } from "../acp-client";
import { keepUndone } from "../task-state";
import type { CliAgentId } from "../cli-backend";
import { isReadOnlyShellCall } from "./hitl";
import { recommendSamplingProfile } from "../inference/auto-tuner";
import { dropSignedThinking, isCutOff, isRefusal, streamChat } from "../inference/client";
import { MODELS, type ModelSpec } from "../inference/models";
import type { StreamingOverlay } from "../components/MessageList";
import type { WebSetupDecision } from "../components/WebSetupModal";
import { detectPreferredResponseLang } from "./tools/sandbox";
import {
  MAX_AGENT_STEPS,
  RepeatCallGuard,
  savedOutputNote,
  selectToolsForTurn,
  type ApprovalOutcome,
  type ApprovalRequest,
  type OpenAIToolDef,
} from "./";
import { tr, type I18nKey, type Locale } from "../i18n";
import { selectRelevantMemories } from "./memory";
import {
  chromeMcpToolsToOpenAI,
  getLastChromeSearchDiagnostic,
  type StdioMcpConnection,
} from "../mcp-stdio";
import { executeSingleToolCall } from "./tool-loop";
import { knownWebOf } from "./web-access";
import { executeToolCallBatch } from "./turn-batch";
import {
  buildDynamicTurnReminder,
  buildFinalSynthesisGuardMessage,
  buildStaticSystemPrompt,
  isLiveFactQuery,
  stripLeakedToolCalls,
} from "./turn-prompts";
class RefusedError extends Error {}

export {
  buildDynamicTurnReminder,
  buildFinalSynthesisGuardMessage,
  buildStaticSystemPrompt,
  isLiveFactQuery,
  stripLeakedToolCalls,
};
import { appendTurnTrace, buildTurnTrace, type TurnTraceRecord } from "./trace";
import { CLOUD_PROVIDERS, detectCloudProvider, isCloudConfigReady } from "../inference/cloud-presets";
import {
  buildCompliantFailoverCandidates,
  isFailoverEligibleError,
  isUnreachableError,
  isNonPerTokenProvider,
  isProviderCoolingDown,
  recordProviderFailure,
  recordProviderSuccess,
  type FailoverCandidate,
} from "../inference/provider-pool";
import { explainError } from "./error-help";
import {
  applyLocalRagIfLong, promptCharBudget,
  buildAttachedDocsBlock,
  compactConversationHistory,
  compactThreadHistory,
  dropOldPictures,
  estimateTokens,
  wholeRequest,
  historyCharBudget,
  historyForModel,
  offloadHistoryImages,
  type AttachedDocument,
  missingChangesNote,
  unfinishedStepsNote,
} from "./rag";
import { recommendRoute, type LocalModelCandidate, type RouteKind } from "../inference/router";
import { isContextOverflowError, maskSecretsForCloud } from "../secret-mask";
import { clearStreamingBlockCache, createStreamPacer } from "../stream-smooth";
import type {
  ArtifactItem,
  ChatMessage,
  CloudConfig,
  DeliverableFile,
  ImageAttachment,
  MemoryItem,
  MessageVersion,
  PlanStep,
  ReasoningEffort,
  RouteTarget,
  Session,
  Supplement,
  ToolCallRecord,
  WebSource,
} from "../types";
import { buildUnifiedWebGroundingContext, hasAnySearchProvider } from "../search-registry";
import { rewriteSearchQuery, type CloudSearchConfig } from "../web";

const providerLabel = (id: string) => CLOUD_PROVIDERS.find((p) => p.id === id)?.label ?? id;

/**
 * Bounded LRU preserving the exact wire prompt (including `<system-reminder>`)
 * sent for recent user turns, so turn N+1 replays the exact prefix that turn N
 * cached in local `llama-server` KV slots and cloud prompt caches without
 * polluting persisted JSONL or UI bubbles. Invalidates automatically if edited.
 */
const MAX_SENT_TURN_PROMPTS = 200;
const sentTurnPrompts = new Map<string, { raw: string; sent: string }>();

function rememberSentTurnPrompt(msgId: string, raw: string, sent: string): void {
  if (!msgId || sent === raw) return;
  if (sentTurnPrompts.has(msgId)) sentTurnPrompts.delete(msgId);
  sentTurnPrompts.set(msgId, { raw, sent });
  if (sentTurnPrompts.size > MAX_SENT_TURN_PROMPTS) {
    const oldest = sentTurnPrompts.keys().next().value;
    if (oldest !== undefined) sentTurnPrompts.delete(oldest);
  }
}

function replayCachedTurnPrompt(m: ChatMessage): ChatMessage {
  if (m.role !== "user" || !m.id) return m;
  const cached = sentTurnPrompts.get(m.id);
  if (!cached || cached.raw !== m.content) return m;
  return { ...m, content: cached.sent };
}

const ROUTE_REASONS: Record<RouteKind, I18nKey> = {
  vision: "notices.routeVision",
  long: "notices.routeCloud",
  hard: "notices.routeDeepThink",
  chat: "notices.routeFastChat",
};

export interface AgentTurnContext {
  sessionId: string;
  session: Session;
  userText: string;
  images: ImageAttachment[];
  abortSignal: AbortSignal;
  nextId: (prefix: string) => string;
  previousVersions?: MessageVersion[];
  /** What was added to the request during an earlier reply; `userText` holds it already. */
  supplements?: Supplement[];

  // Read current reactive state
  locale: Locale;
  modelName?: string;
  /** Active local catalog/custom model id (used for quant-specific sampling & tuning). */
  localModelId?: string;
  /** Resolved local ModelSpec when running a custom/HuggingFace GGUF outside the built-in catalog. */
  localModelSpec?: ModelSpec;
  /** Downloaded local model pool hints used by capability-scored auto-routing. */
  cachedLocalModels?: LocalModelCandidate[];
  routeTarget: RouteTarget;
  baseUrl: string;
  cloudConfig: CloudConfig;
  cloudProviderKeys?: Record<string, string>;
  cloudProviderUrls?: Record<string, string>;
  cloudProviderModels?: Record<string, string[]>;
  localContextTokens: number;
  localRag: boolean;
  attachedDocs: AttachedDocument[];
  webSearchEnabled: boolean;
  chromeMcpAutoConnect?: boolean;
  searchApiConfig?: CloudSearchConfig;
  autoRoute: boolean;
  enableThinking: boolean;
  reasoningEffort?: ReasoningEffort;
  maxTokens: number;
  temperature: number;
  cachePrompt: boolean;
  strictJson: boolean;
  toolsEnabled: boolean;
  /** Read at every tool call, because the user may change it while the reply runs. */
  permissionMode: () => "ask" | "readonly" | "auto";
  /** Nobody may be there to answer: a scheduled task runs. */
  isUnattended?: () => boolean;
  /** The mode picked for a CLI; undefined leaves it to the program's own setting. */
  cliMode: (agent: CliAgentId) => string | undefined;
  workspaceDir: string;
  /** Set when `workspaceDir` is a copy of this folder. */
  copyOf?: string;
  workspaceFiles: string[];
  memories: MemoryItem[];
  systemPrompt: string;
  customSystemPrompt: string;
  chromeMcpConn: StdioMcpConnection | null;
  extraMcpTools?: OpenAIToolDef[];
  simulatorActive?: boolean;
  callExtraMcpTool?: (toolName: string, rawArgs: string, signal?: AbortSignal) => Promise<string | null>;

  // Side-effect callbacks into App state
  setStreamingOverlay: (v: StreamingOverlay | null) => void;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  requestToolApproval: (req: ApprovalRequest) => Promise<ApprovalOutcome>;
  requestAskUser: (question: string, options: string[]) => Promise<string>;
  requestWebSetup: (query: string) => Promise<WebSetupDecision>;
  connectChromeMcp: () => Promise<boolean>;
  openIntegrationsSettings: () => void;
  disableWebSearch: () => void;
  showNotice: (msg: string) => void;
  onSuggestedLocalModel?: (modelId: string, reason: string) => Promise<boolean> | void;
  onAutoExtractMemories?: (userText: string) => void;
  onPublishArtifact?: (artifact: ArtifactItem) => void;
  /** Hands over what the user added since the last step, at most `maxChars` of it. */
  takeSupplements?: (maxChars: number) => Supplement[];
  /** Optional telemetry sink invoked with each completed/failed TurnTraceRecord. */
  onTurnTrace?: (record: TurnTraceRecord) => void;
  /** Disables JSONL trace persistence to `process.dataDir` (useful in tests/headless evals). */
  disableTrace?: boolean;
}

/**
 * Runs one complete assistant turn:
 * Local RAG → Proactive Web Grounding → Auto-Route → Secret Masking →
 * EMA-paced streaming → Context-Overflow auto-compaction → Agent Tool Loop.
 */
export async function executeAssistantTurn(ctx: AgentTurnContext): Promise<string> {
  const assistantId = ctx.nextId("msg");
  try {
    return await runAssistantTurn(ctx, assistantId);
  } catch (err) {
    // Stopped or failed while it was being prepared, for example during the web search
    ctx.setStreamingOverlay(null);
    const wasAborted = ctx.abortSignal.aborted;
    const error = wasAborted ? undefined : err instanceof Error ? err.message : String(err);
    const ending = { content: error ? `Error: ${error}` : "", interrupted: wasAborted || undefined };
    ctx.updateSession(ctx.sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === assistantId && !m.content && !m.error
          ? {
              ...m,
              ...ending,
              error,
              versions: m.versions?.map((v, i) => (i === m.activeVersionIndex ? { ...v, ...ending } : v)),
            }
          : m,
      ),
    }));
    return "";
  }
}

async function runAssistantTurn(ctx: AgentTurnContext, assistantId: string): Promise<string> {
  const { sessionId, session, userText, images, nextId } = ctx;
  const turnStartedAt = Date.now();
  const assistantMsg: ChatMessage = {
    id: assistantId,
    role: "assistant",
    content: "",
    startedAt: turnStartedAt,
    modelName: ctx.modelName,
    supplements: ctx.supplements,
  };
  const previousVersions = ctx.previousVersions ?? [];
  /** The earlier replies with this one after them, so a failed redo never costs a good answer. */
  const withVersion = (version: MessageVersion): Partial<ChatMessage> =>
    previousVersions.length > 0
      ? { versions: [...previousVersions, { startedAt: assistantMsg.startedAt, ...version }], activeVersionIndex: previousVersions.length }
      : {};
  ctx.updateSession(sessionId, (s) => ({
    ...s,
    messages: [...s.messages, { ...assistantMsg, ...withVersion({ content: "", supplements: ctx.supplements }) }],
  }));

  const executedTools: ToolCallRecord[] = [];
  const deliverables: DeliverableFile[] = [];
  /** What each step of a program writes, told when it starts and counted once it is done. */
  const editedPaths = new Map<string, string[]>();
  const publishedArtifacts: ArtifactItem[] = [];
  let ragExcerpts: Array<{ source: string; snippet: string }> = [];
  /** Shown as they come, so that a reply that is stopped or fails still lists what it changed. */
  const syncDeliverables = () => {
    const snap = [...deliverables];
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) => (m.id === assistantMsg.id ? { ...m, deliverables: keepUndone(snap, m.deliverables, (d) => d.toolCallId) } : m)),
    }));
  };
  const recordDeliverable = (toolName: string, rawArgs: string, toolCallId: string) => {
    if (toolName !== "write_text_file" && toolName !== "edit_file") return;
    try {
      const parsed = JSON.parse(rawArgs || "{}") as { path?: string };
      const p = String(parsed.path ?? "").trim();
      if (!p) return;
      const action: DeliverableFile["action"] = toolName === "edit_file" ? "edited" : "created";
      const existingIdx = deliverables.findIndex((d) => d.path === p);
      const item: DeliverableFile = { path: p, action, toolCallId, timestamp: Date.now() };
      if (existingIdx >= 0) deliverables[existingIdx] = item;
      else deliverables.push(item);
      syncDeliverables();
    } catch {
      // ignore malformed args
    }
  };
  const syncTools = () => {
    const snap = [...executedTools];
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) => (m.id === assistantMsg.id ? { ...m, toolCalls: keepUndone(snap, m.toolCalls, (call) => call.id) } : m)),
    }));
  };

  // Decided first: how much of the prompt fits depends on the model that receives it
  // Read-only is Stoa's promise, which a CLI does not know of
  const mayUseCloud =
    isCloudConfigReady(ctx.cloudConfig, ctx.cloudProviderUrls) &&
    !(ctx.permissionMode() === "readonly" && ctx.cloudConfig.baseUrl.startsWith("cli://"));
  const rec = ctx.autoRoute
    ? recommendRoute(userText, images.length > 0, {
        cachedLocalModels: ctx.cachedLocalModels,
        hasReadyCloud: mayUseCloud,
      })
    : null;
  let autoCloud = false;
  if (
    rec?.suggestedRoute === "cloud" &&
    ctx.routeTarget === "local" &&
    mayUseCloud
  ) {
    // The user runs a local model, so text leaves this computer only when they say so
    const send = tr(ctx.locale, "notices.longTextCloud");
    const answer = await ctx.requestAskUser(
      tr(ctx.locale, "notices.longTextAsk", {
        count: userText.length,
        model: ctx.cloudConfig.model,
      }),
      [send, tr(ctx.locale, "notices.longTextLocal")],
    );
    if (ctx.abortSignal.aborted) throw new Error("Request aborted");
    autoCloud = answer === send;
  }
  const goesToCloud = autoCloud || ctx.routeTarget === "cloud";
  const contextTokens = goesToCloud ? CLOUD_CONTEXT_TOKENS : ctx.localContextTokens;

  let promptToSend = userText;
  /** Goes before the whole conversation, where it stays the same from one question to the next. */
  let docsMessage: ChatMessage | null = null;
  if (ctx.attachedDocs.length > 0) {
    const attached = buildAttachedDocsBlock({
      docs: ctx.attachedDocs,
      userText,
      contextTokens,
      lookup: ctx.localRag,
    });
    if (attached.mode === "excerpts") {
      // Picked for this question, so they belong to it
      promptToSend = `${attached.block}\n\nUser request:\n${userText}`;
    } else {
      docsMessage = { id: "attached-docs", role: "user", content: attached.block };
    }
    ragExcerpts = attached.excerpts;
    if (attached.omittedChars > 0) {
      ctx.showNotice(
        tr(ctx.locale, attached.mode === "excerpts" ? "notices.docsExcerpted" : "notices.docsCut", {
          count: attached.omittedChars,
        }),
      );
    }
    executedTools.push({
      id: nextId("tc"),
      name: "local_rag",
      args: JSON.stringify({ summary: attached.summary }),
      result: attached.block.slice(0, 1200),
    });
    syncTools();
  } else if (ctx.localRag) {
    const rag = applyLocalRagIfLong(userText, promptCharBudget(contextTokens, userText));
    if (rag.compacted) {
      promptToSend = rag.prompt;
      executedTools.push({
        id: nextId("tc"),
        name: "local_rag",
        args: JSON.stringify({ summary: `${rag.keptChunks}/${rag.totalChunks}` }),
        result: rag.prompt.slice(0, 1200),
      });
      syncTools();
    }
  }

  const stepsNote = unfinishedStepsNote(session, Math.min(8000, contextTokens / 4));
  const missingNote = missingChangesNote(session);
  promptToSend = [stepsNote, missingNote, promptToSend].filter(Boolean).join("\n\n");

  let groundedSources: WebSource[] = [];
  if (ctx.webSearchEnabled) {
    try {
      const queryBaseUrl = ctx.routeTarget === "cloud" ? ctx.cloudConfig.baseUrl : ctx.baseUrl;
      const queryApiKey = ctx.routeTarget === "cloud" ? ctx.cloudConfig.apiKey : undefined;
      const queryModelId = ctx.routeTarget === "cloud" ? ctx.cloudConfig.model : undefined;
      const rewritten = await rewriteSearchQuery({
        baseUrl: queryBaseUrl,
        apiKey: queryApiKey,
        modelId: queryModelId,
        route: ctx.routeTarget,
        signal: ctx.abortSignal,
        recentTurns: session.messages.slice(-5, -1).filter((m) => m.content.trim().length > 0),
        userText,
        hasWorkspace: Boolean(ctx.workspaceDir),
      });
      if (rewritten) {
        let shouldSearch = true;
        if (!hasAnySearchProvider(ctx.searchApiConfig) && ctx.chromeMcpAutoConnect) {
          await ctx.connectChromeMcp();
          if (ctx.abortSignal.aborted) throw new Error("Request aborted");
        }
        if (!hasAnySearchProvider(ctx.searchApiConfig)) {
          const decision = await ctx.requestWebSetup(rewritten);
          if (ctx.abortSignal.aborted) throw new Error("Request aborted");
          if (decision === "connect-chrome") {
            const ok = await ctx.connectChromeMcp();
            if (ctx.abortSignal.aborted) throw new Error("Request aborted");
            if (!ok) shouldSearch = false;
          } else if (decision === "open-settings") {
            ctx.openIntegrationsSettings();
            shouldSearch = false;
          } else {
            ctx.disableWebSearch();
            ctx.showNotice(tr(ctx.locale, "notices.localOnlyMode"));
            shouldSearch = false;
          }
        }
        if (shouldSearch) {
          const searchStepId = nextId("tc");
          const stepIdx = executedTools.length;
          executedTools.push({
            id: searchStepId,
            name: "web_search",
            args: JSON.stringify({ query: rewritten }),
            result: tr(ctx.locale, "tools.searchingWeb", { count: 1 }),
          });
          syncTools();

          const grounded = await buildUnifiedWebGroundingContext(
            rewritten,
            ctx.searchApiConfig,
            ctx.abortSignal,
          );
          if (grounded.contextBlock) {
            groundedSources = grounded.sources;
            promptToSend = `${grounded.contextBlock}\n\nUser request:\n${promptToSend}`;
            executedTools[stepIdx] = {
              id: searchStepId,
              name: "web_search",
              args: JSON.stringify({ query: rewritten }),
              result: grounded.sources
                .map((s, idx) => `${idx + 1}. ${s.title}\n   ${s.url}\n   ${s.snippet}`)
                .join("\n\n"),
            };
            ctx.updateSession(sessionId, (s) => ({
              ...s,
              messages: s.messages.map((m) =>
                m.id === assistantMsg.id
                  ? {
                      ...m,
                      sources: groundedSources,
                      toolCalls: keepUndone([...executedTools], m.toolCalls, (c) => c.id),
                    }
                  : m,
              ),
            }));
          } else {
            const diag = getLastChromeSearchDiagnostic();
            executedTools[stepIdx] = {
              id: searchStepId,
              name: "web_search",
              args: JSON.stringify({ query: rewritten }),
              result: diag ? `No results (${diag})` : `No results for "${rewritten}"`,
            };
            syncTools();
          }
        }
      }
    } catch (groundErr) {
      if (ctx.abortSignal.aborted) throw groundErr;
      // Offline or network timeout — proceed seamlessly with local inference.
    }
  }

  let effectiveRoute: RouteTarget = goesToCloud ? "cloud" : ctx.routeTarget;
  const effectiveThinking = ctx.enableThinking;
  let effectiveEffort: ReasoningEffort =
    ctx.reasoningEffort ?? (ctx.enableThinking ? "high" : "none");
  if (!effectiveThinking) effectiveEffort = "none";
  else if (effectiveEffort === "none") effectiveEffort = "medium";
  let effectiveMaxTokens = ctx.maxTokens;
  let actualModelName = ctx.modelName;
  let routeReason: string | undefined;
  let failoverFrom: string | undefined;
  if (rec) {
    if (autoCloud) {
      actualModelName = ctx.cloudConfig.model || actualModelName;
      routeReason = tr(ctx.locale, ROUTE_REASONS[rec.kind]);
    } else if (rec.suggestedModelId && ctx.onSuggestedLocalModel) {
      const switched = await ctx.onSuggestedLocalModel(
        rec.suggestedModelId,
        tr(ctx.locale, ROUTE_REASONS[rec.kind]),
      );
      if (ctx.abortSignal.aborted) throw new Error("Request aborted");
      if (switched) {
        actualModelName = rec.suggestedModelId;
        routeReason = tr(ctx.locale, ROUTE_REASONS[rec.kind]);
      }
    }
  }

  if (effectiveRoute === "cloud") {
    const masked = maskSecretsForCloud(promptToSend);
    const maskedDocs = maskSecretsForCloud(docsMessage?.content ?? "");
    const maskedCount = masked.maskedCount + maskedDocs.maskedCount;
    if (maskedCount > 0) {
      promptToSend = masked.text;
      if (docsMessage) docsMessage = { ...docsMessage, content: maskedDocs.text };
      executedTools.push({
        id: nextId("tc"),
        name: "mask_secrets",
        args: JSON.stringify({ count: maskedCount }),
        result: tr(ctx.locale, "notices.maskedSecrets", { count: maskedCount }),
      });
      syncTools();
    }
  }

  const now = new Date();
  const responseLang = detectPreferredResponseLang(userText, ctx.locale);
  // What comes before the conversation goes by the whole thread: were it to change with a question,
  // the provider and the local engine would have to read everything again
  const requests = session.messages.filter((m) => m.role === "user").map((m) => m.content);
  const threadLang = detectPreferredResponseLang(requests[0] ?? userText, ctx.locale);
  const activeMemories = selectRelevantMemories(ctx.memories, userText, ctx.copyOf ?? ctx.workspaceDir, 8);
  const recalledMemories = activeMemories.map((m) => m.content);
  if (recalledMemories.length > 0 || ragExcerpts.length > 0) {
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === assistantMsg.id
          ? {
              ...m,
              recalledMemories: recalledMemories.length > 0 ? recalledMemories : m.recalledMemories,
              ragExcerpts: ragExcerpts.length > 0 ? ragExcerpts : m.ragExcerpts,
            }
          : m,
      ),
    }));
  }
  const openAiTools = selectToolsForTurn({
    toolsEnabled: ctx.toolsEnabled,
    webSearchEnabled: ctx.webSearchEnabled,
    canWebSearch: hasAnySearchProvider(ctx.searchApiConfig),
    hasWorkspace: Boolean(ctx.workspaceDir),
    permissionMode: ctx.permissionMode(),
    userText: [...requests, userText].join("\n"),
    routeTarget: effectiveRoute,
    mcpTools: ctx.extraMcpTools ?? [],
    chromeMcpTools: ctx.chromeMcpConn ? chromeMcpToolsToOpenAI(ctx.chromeMcpConn.tools) : [],
    simulatorActive: ctx.simulatorActive,
  });

  const hasSimulatorTools = openAiTools.some((t) => t.function.name.startsWith("sim__"));
  const dynamicReminder = buildDynamicTurnReminder({
    now,
    memories: activeMemories,
    workspaceDir: ctx.workspaceDir || undefined,
    copyOf: ctx.copyOf,
    workspaceFiles: ctx.workspaceFiles,
    // On local models, keep simulator instructions in the volatile turn reminder so llama-server's KV prefix never invalidates
    hasSimulator: effectiveRoute === "local" && hasSimulatorTools,
    lang: responseLang,
    threadLang,
  });
  const finalUserPrompt = `${promptToSend}\n\n${dynamicReminder}`;
  // Fits even when every character is a token
  const overflowPromptChars = Math.floor(contextTokens * 0.4);

  const targetBaseUrl = effectiveRoute === "cloud" ? ctx.cloudConfig.baseUrl : ctx.baseUrl;
  const apiKey = effectiveRoute === "cloud" ? ctx.cloudConfig.apiKey : undefined;
  const modelId = effectiveRoute === "cloud" ? ctx.cloudConfig.model : ctx.localModelId;

  const effectiveSystem = buildStaticSystemPrompt(
    ctx.customSystemPrompt.trim() || ctx.systemPrompt,
    now,
    threadLang,
    { hasSimulator: effectiveRoute === "cloud" && hasSimulatorTools },
  );

  const fullHistory = historyForModel(session);
  const otherTokens =
    estimateTokens(finalUserPrompt) +
    estimateTokens(docsMessage?.content ?? "") +
    estimateTokens(effectiveSystem) +
    estimateTokens(JSON.stringify(openAiTools)) +
    Math.min(effectiveMaxTokens, contextTokens / 4);
  const past = fullHistory.slice(0, -1);
  const history = compactThreadHistory(
    sessionId,
    [...past, { ...fullHistory[fullHistory.length - 1], content: "" }],
    historyCharBudget(contextTokens, otherTokens, past),
  );
  let messagesForApi: ChatMessage[] = [
    ...dropOldPictures(history.slice(0, -1)).map(replayCachedTurnPrompt),
    { ...history[history.length - 1], content: finalUserPrompt, images },
  ];
  const latestUserMsg = fullHistory[fullHistory.length - 1];
  if (latestUserMsg?.role === "user" && latestUserMsg.id) {
    rememberSentTurnPrompt(latestUserMsg.id, latestUserMsg.content, finalUserPrompt);
  }

  /** The files right in front of the question instead of before the conversation. */
  const withDocsInQuestion = (hist: ChatMessage[]): ChatMessage[] => {
    if (!docsMessage) return hist;
    const question = hist[hist.length - 1];
    const content = `${docsMessage.content}\n\nUser request:\n${question.content}`;
    return [...hist.slice(0, -1), { ...question, content }];
  };

  let streamedContent = "";
  let streamedReasoning = "";
  let lastStrippedContent = "";
  let sawLeakedTag = false;
  let tagScanTail = "";
  ctx.setStreamingOverlay({ msgId: assistantMsg.id, content: "", reasoning: "" });

  const pacer = createStreamPacer((contentDelta, reasoningDelta) => {
    if (contentDelta) {
      streamedContent += contentDelta;
      if (!sawLeakedTag) {
        const probe = tagScanTail + contentDelta;
        if (/<\/?(?:tool_call|function)/i.test(probe)) {
          sawLeakedTag = true;
        } else {
          tagScanTail = probe.slice(-16);
        }
      }
      lastStrippedContent = sawLeakedTag ? stripLeakedToolCalls(streamedContent) : streamedContent.trim();
    }
    streamedReasoning += reasoningDelta;
    ctx.setStreamingOverlay({
      msgId: assistantMsg.id,
      content: lastStrippedContent,
      reasoning: streamedReasoning,
    });
  }, 40);

  let activeBaseUrl = targetBaseUrl;
  let activeApiKey = apiKey;
  let activeModelId = modelId;
  let activeProviderId =
    effectiveRoute === "cloud"
      ? (detectCloudProvider(targetBaseUrl, ctx.cloudProviderUrls)?.id ?? "custom")
      : "local";
  const triedProviderIds = new Set<string>([activeProviderId]);

  let hasRefusedCosts = false;
  /** A subscription costs nothing more; going from it to a price per token is the user's decision. */
  const pickFallback = async (all: FailoverCandidate[]): Promise<FailoverCandidate | undefined> => {
    if (activeBaseUrl.startsWith("cli://")) {
      const { cliOnlyLooks, parseCliBaseUrl } = await import("../cli-backend");
      const cli = parseCliBaseUrl(activeBaseUrl);
      // Whoever takes over from a CLI that may only look could change files
      if (cli && cliOnlyLooks(cli, ctx.cliMode(cli))) return undefined;
    }
    // Read-only is Stoa's promise; a CLI goes by its own permissions and might change files
    const mayUseCli = ctx.permissionMode() !== "readonly" || activeBaseUrl.startsWith("cli://");
    const list = mayUseCli ? all : all.filter((c) => !c.baseUrl.startsWith("cli://"));
    const next = list[0];
    if (!next || !isNonPerTokenProvider(activeProviderId)) return next;
    const free = list.find((c) => isNonPerTokenProvider(c.providerId));
    if (free || hasRefusedCosts || ctx.isUnattended?.()) return free;
    const useIt = tr(ctx.locale, "notices.paidFallbackUse", { to: next.label });
    const answer = await ctx.requestAskUser(
      tr(ctx.locale, "notices.paidFallbackAsk", {
        from: providerLabel(activeProviderId),
        to: next.label,
        model: next.model,
      }),
      [useIt, tr(ctx.locale, "notices.paidFallbackStop")],
    );
    if (ctx.abortSignal.aborted) throw new Error("Request aborted");
    hasRefusedCosts = answer !== useIt;
    return hasRefusedCosts ? undefined : next;
  };

  // If the primary cloud provider is currently in cooldown, start directly with a healthy backup
  if (
    effectiveRoute === "cloud" &&
    ctx.cloudProviderKeys &&
    isProviderCoolingDown(activeProviderId)
  ) {
    const healthyFallbacks = buildCompliantFailoverCandidates({
      primaryBaseUrl: activeBaseUrl,
      primaryModel: activeModelId ?? "",
      providerKeys: ctx.cloudProviderKeys,
      providerUrls: ctx.cloudProviderUrls,
      providerModels: ctx.cloudProviderModels,
      excludeProviderIds: triedProviderIds,
    });
    const next = await pickFallback(healthyFallbacks);
    if (next) {
      failoverFrom = activeProviderId;
      triedProviderIds.add(next.providerId);
      activeBaseUrl = next.baseUrl;
      activeApiKey = next.apiKey;
      activeModelId = next.model;
      activeProviderId = next.providerId;
      actualModelName = next.model;
      routeReason = tr(ctx.locale, "notices.routeFailover", {
        from: providerLabel(failoverFrom),
        to: next.label,
      });
      ctx.showNotice(
        ctx.locale === "zh"
          ? `主渠道冷却中，已自动路由至备用通道：${next.label} (${next.model})`
          : `Primary in cooldown — routed to ${next.label} (${next.model})`,
      );
    }
  }

  const invalidatedCliSessions = new Set<CliAgentId>();
  let latestPlan: PlanStep[] | undefined;

  // Compacted while the CLI was answering, it has to start over to get the digest
  const markCliSynced = (agent: CliAgentId) =>
    ctx.updateSession(sessionId, (s) =>
      s.compactedThroughId === session.compactedThroughId
        ? { ...s, cliSyncedIds: { ...s.cliSyncedIds, [agent]: assistantMsg.id } }
        : s,
    );

  const forgetCliSession = (agent: CliAgentId) => {
    invalidatedCliSessions.add(agent);
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      cliSyncedIds: { ...s.cliSyncedIds, [agent]: undefined },
    }));
  };

  /** A CLI has used tools: asking anyone again could do its work twice. */
  let hasCliActed = false;

  const invokeStream = async (
    hist: ChatMessage[],
    extra?: Array<Record<string, unknown>>,
    allowTools = true,
  ) => {
    while (true) {
      let emittedAnyDelta = false;
      let resumedCli: CliAgentId | null = null;
      let askedCli: CliAgentId | null = null;
      try {
        const isCliUrl = effectiveRoute === "cloud" && activeBaseUrl.toLowerCase().startsWith("cli://");
        const cliMod = isCliUrl ? await import("../cli-backend") : null;
        const cliAgent = cliMod ? cliMod.parseCliBaseUrl(activeBaseUrl) : null;
        askedCli = cliAgent;
        const cliUserSystem = ctx.customSystemPrompt.trim() || undefined;
        const result =
          cliAgent && cliMod
            ? await cliMod.streamCliBackend({
              agent: cliAgent,
              modelId: activeModelId,
              // A resumed CLI session is only sent the question
              history: withDocsInQuestion(hist),
              // Never pollute external ACP/CLI agents with Stoa-internal tool instructions
              systemPrompt: cliUserSystem,
              workspaceDir: ctx.workspaceDir,
              mode: () => ctx.cliMode(cliAgent),
              reasoningEffort: effectiveEffort,
              resumeSessionId: invalidatedCliSessions.has(cliAgent)
                ? undefined
                : cliMod.resumableCliSession(session, cliAgent),
              onSessionId: (sid) => {
                resumedCli = cliAgent;
                ctx.updateSession(sessionId, (s) => ({
                  ...s,
                  cliSessionIds: { ...s.cliSessionIds, [cliAgent]: sid },
                }));
              },
              onModelRefused: (wanted, used) => {
                actualModelName = cliMod.providerModelName(activeProviderId, used) || (cliMod.CLI_AGENT_DEFINITIONS[cliAgent]?.label ?? cliAgent);
                ctx.showNotice(
                  tr(ctx.locale, "notices.cliModelRefused", { wanted, used: actualModelName }),
                );
              },
              onToolEvent: (ev) => {
                hasCliActed = true;
                const status: "running" | "done" | "error" =
                  ev.phase === "failed"
                    ? "error"
                    : ev.phase === "complete"
                      ? "done"
                      : "running";
                const fallbackResult =
                  ev.result !== undefined
                    ? ev.result
                    : ev.phase === "complete"
                      ? "(completed)"
                      : ev.phase === "failed"
                        ? "Error: tool failed"
                        : undefined;
                const existingIdx = executedTools.findIndex((t) => t.id === ev.id);
                if (existingIdx >= 0) {
                  const prev = executedTools[existingIdx];
                  executedTools[existingIdx] = {
                    ...prev,
                    name: ev.name !== "tool" ? ev.name : prev.name,
                    args: ev.args && ev.args !== "{}" ? ev.args : prev.args,
                    result: fallbackResult ?? prev.result,
                    status,
                    edits: ev.edits ?? prev.edits,
                  };
                } else {
                  executedTools.push({
                    id: ev.id,
                    name: ev.name,
                    args: ev.args || "{}",
                    result: fallbackResult,
                    status,
                    edits: ev.edits,
                  });
                }
                if (ev.isEdit) {
                  const paths = ev.edits?.map((e) => e.path) ?? (ev.filePath ? [ev.filePath] : []);
                  if (paths.length > 0) editedPaths.set(ev.id, paths);
                }
                // A step that failed or was refused has changed nothing
                if (status === "done") {
                  for (const path of new Set(editedPaths.get(ev.id))) {
                    const idx = deliverables.findIndex((d) => d.path === path);
                    const item: DeliverableFile = { path, action: "edited", toolCallId: ev.id, timestamp: Date.now() };
                    if (idx >= 0) deliverables[idx] = item;
                    else deliverables.push(item);
                  }
                  if (editedPaths.has(ev.id)) syncDeliverables();
                }
                syncTools();
              },
              onPlanUpdate: (entries) => {
                const nextPlan: PlanStep[] = entries.map((e, i) => ({
                  id: `acp-plan-${i}`,
                  title: e.title,
                  status: e.status,
                }));
                latestPlan = nextPlan;
                ctx.updateSession(sessionId, (s) => ({
                  ...s,
                  messages: s.messages.map((m) =>
                    m.id === assistantMsg.id ? { ...m, plan: nextPlan } : m,
                  ),
                }));
              },
              onPermissionRequest: async (req) => {
                const outcome = await ctx.requestToolApproval({
                  toolName: req.toolName,
                  summary: req.summary,
                  detail: req.detail,
                  riskLevel: req.riskLevel ?? "normal",
                });
                if (outcome.decision !== "deny") hasCliActed = true;
                return outcome.decision;
              },
              onPermissionDenied: (tools) => {
                ctx.showNotice(
                  tr(ctx.locale, "notices.cliPermissionDenied", {
                    agent: cliMod.CLI_AGENT_DEFINITIONS[cliAgent]?.label ?? cliAgent,
                    tools: tools.join(", "),
                  }),
                );
              },
              signal: ctx.abortSignal,
              onDelta: (delta) => {
                emittedAnyDelta = true;
                pacer.push(delta.content ?? "", delta.reasoning ?? "");
              },
            })
          : await (() => {
              const localSpec =
                effectiveRoute === "local"
                  ? (ctx.localModelSpec ??
                    MODELS.find((m) => m.id === activeModelId) ??
                    (ctx.modelName
                      ? MODELS.find((m) => m.name.toLowerCase() === ctx.modelName!.toLowerCase())
                      : undefined))
                  : undefined;
              const localSampling =
                effectiveRoute === "local"
                  ? recommendSamplingProfile(localSpec ?? { quant: "Q4_K_M" })
                  : undefined;
              return streamChat({
                route: effectiveRoute,
                baseUrl: activeBaseUrl,
                apiKey: activeApiKey,
                modelId: activeModelId,
                history: docsMessage ? [docsMessage, ...hist] : hist,
                extraMessages: extra,
                systemPrompt: effectiveSystem,
                enableThinking: effectiveThinking,
                reasoningEffort: effectiveEffort,
                cachePrompt: ctx.cachePrompt,
                strictJson: ctx.strictJson,
                maxTokens: effectiveMaxTokens,
                temperature: ctx.temperature,
                minP: localSampling?.minP,
                repeatPenalty: localSampling?.repeatPenalty,
                presencePenalty: localSampling?.presencePenalty,
                // Without its tools a cloud request would miss the cache; a local one is shorter without
                tools:
                  openAiTools.length > 0 && (allowTools || effectiveRoute === "cloud")
                    ? openAiTools
                    : undefined,
                noToolCalls: !allowTools,
                signal: ctx.abortSignal,
                onDelta: (delta) => {
                  emittedAnyDelta = true;
                  pacer.push(delta.content ?? "", delta.reasoning ?? "");
                },
              });
            })();
        pacer.flushAll();
        if (result.incomplete) {
          if (cliAgent && !ctx.abortSignal.aborted) forgetCliSession(cliAgent);
          return result;
        }
        if (cliAgent) markCliSynced(cliAgent);
        recordProviderSuccess(activeProviderId, result.metrics);
        return result;
      } catch (err) {
        pacer.flushAll();
        // It may already have done part of the work, so asking again must not resume it
        if (askedCli && !ctx.abortSignal.aborted) forgetCliSession(askedCli);
        const errMsg = err instanceof Error ? err.message : String(err);
        // Another program would work with other permissions than the picked ones, or not in this folder either
        const isFinal = [CliModeError, CliFolderError, ShutdownError].some((kind) => err instanceof kind);
        const canFailOver = !ctx.abortSignal.aborted && !isFinal && isFailoverEligibleError(errMsg);
        if (canFailOver) recordProviderFailure(activeProviderId, errMsg);
        if (effectiveRoute === "cloud" && !emittedAnyDelta && !hasCliActed && canFailOver && ctx.cloudProviderKeys) {
          const fallbacks = buildCompliantFailoverCandidates({
            primaryBaseUrl: activeBaseUrl,
            primaryModel: activeModelId ?? "",
            providerKeys: ctx.cloudProviderKeys,
            providerUrls: ctx.cloudProviderUrls,
            providerModels: ctx.cloudProviderModels,
            excludeProviderIds: triedProviderIds,
          }).filter((cand) => !(extra && extra.length > 0 && cand.baseUrl.startsWith("cli://")));
          const next = await pickFallback(fallbacks);
          if (next) {
            if (!failoverFrom) failoverFrom = activeProviderId;
            triedProviderIds.add(next.providerId);
            activeBaseUrl = next.baseUrl;
            activeApiKey = next.apiKey;
            activeModelId = next.model;
            activeProviderId = next.providerId;
            actualModelName = next.model;
            routeReason = tr(ctx.locale, "notices.routeFailover", {
              from: providerLabel(failoverFrom),
              to: next.label,
            });
            ctx.showNotice(
              ctx.locale === "zh"
                ? `主渠道受限，已自动切换至备用通道：${next.label} (${next.model})`
                : `Auto-failover to ${next.label} (${next.model})`,
            );
            continue;
          }
        }
        // A stopped CLI session still holds the request and the steps it took
        if (ctx.abortSignal.aborted && resumedCli) markCliSynced(resumedCli);
        throw err;
      }
    }
  };

  const addedTexts: Supplement[] = [];
  /** Lets the model see what the user added; the last answer leaves it waiting, as it can do nothing more. */
  const readSupplements = (extra: Array<Record<string, unknown>>): boolean => {
    const read = ctx.takeSupplements?.(overflowPromptChars) ?? [];
    if (read.length === 0) return false;
    addedTexts.push(...read);
    // One message: some chat templates reject two user turns in a row
    extra.push({ role: "user", content: read.map((s) => s.text).join("\n\n") });
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === assistantMsg.id ? { ...m, supplements: [...(m.supplements ?? []), ...read] } : m,
      ),
    }));
    return true;
  };

  let finalized = false;
  let finalizedContent = "";
  let executedSteps = 1;
  try {
    let res;
    try {
      res = await invokeStream(messagesForApi);
    } catch (firstErr) {
      if (hasCliActed) throw firstErr;
      const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      const isVisionRejected = !isContextOverflowError(firstMsg) && /image|vision|multimodal|media/i.test(firstMsg);
      // Without the picture it was asked about, an answer would only look like one
      const older = offloadHistoryImages(messagesForApi, images.length > 0 ? 1 : 0);
      if (isVisionRejected && older.offloadedCount > 0) {
        ctx.showNotice(tr(ctx.locale, "notices.olderPicturesLeftOut"));
        messagesForApi = older.messages;
        streamedContent = "";
        streamedReasoning = "";
        ctx.setStreamingOverlay({ msgId: assistantMsg.id, content: "", reasoning: "" });
        ctx.updateSession(sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id ? { ...m, content: "", reasoning: "" } : m,
          ),
        }));
        res = await invokeStream(messagesForApi);
      } else if (
        isContextOverflowError(firstMsg) &&
        (messagesForApi.length > 2 ||
          finalUserPrompt.length + (docsMessage?.content.length ?? 0) > overflowPromptChars)
      ) {
        ctx.showNotice(tr(ctx.locale, "notices.contextOverflowRetry"));
        const offloaded = offloadHistoryImages(withDocsInQuestion(messagesForApi), 1);
        docsMessage = null;
        const compacted = compactConversationHistory(offloaded.messages, 2000, 2);
        // Older messages are not always what is too long: the new prompt alone can fill the context
        messagesForApi = compacted.map((m, i) =>
          i === compacted.length - 1
            ? { ...m, content: applyLocalRagIfLong(m.content, overflowPromptChars).prompt }
            : m,
        );
        streamedContent = "";
        streamedReasoning = "";
        ctx.setStreamingOverlay({ msgId: assistantMsg.id, content: "", reasoning: "" });
        ctx.updateSession(sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id ? { ...m, content: "", reasoning: "" } : m,
          ),
        }));
        res = await invokeStream(messagesForApi);
      } else {
        throw firstErr;
      }
    }

    let guard = new RepeatCallGuard(responseLang);
    let extraMessages: Array<Record<string, unknown>> = [];
    let currentRes = res;
    let step = 0;
    let hitStepLimit = false;
    let suppressToolImages = false;
    const maxSteps = MAX_AGENT_STEPS[effectiveRoute];

    while (currentRes.assistantTurn && step < maxSteps && !ctx.abortSignal.aborted) {
      step++;
      executedSteps = step + 1;
      extraMessages.push(currentRes.assistantTurn);

      const guardChecks = await executeToolCallBatch({
        toolCalls: currentRes.toolCalls,
        workspaceDir: ctx.workspaceDir,
        abortSignal: ctx.abortSignal,
        guard,
        extraMessages,
        runTool: (tc, check) =>
          executeSingleToolCall(
            {
              sessionId,
              assistantMsgId: assistantMsg.id,
              get permissionMode() {
                return ctx.permissionMode();
              },
              workspaceDir: ctx.workspaceDir,
              chromeMcpConn: ctx.chromeMcpConn,
              callExtraMcpTool: ctx.callExtraMcpTool,
              cloudSearch: ctx.searchApiConfig,
              knownWeb: () => knownWebOf(session, userText, groundedSources, executedTools),
              contextTokens,
              executedTools,
              publishedArtifacts,
              nextId,
              updateSession: ctx.updateSession,
              abortSignal: ctx.abortSignal,
              requestToolApproval: ctx.requestToolApproval,
              requestAskUser: ctx.requestAskUser,
              onPublishArtifact: ctx.onPublishArtifact,
              onUpdatePlan: (steps) => {
                latestPlan = steps;
              },
              onChanged: () => {
                if (!isReadOnlyShellCall(tc.name, tc.args)) guard.noteChange(tc.name, tc.args);
              },
              onRecordDeliverable: recordDeliverable,
            },
            tc,
            check,
          ),
      });

      if (ctx.abortSignal.aborted) break;

      if (streamedContent.length > 0 && !streamedContent.endsWith("\n")) {
        streamedContent += "\n\n";
      }

      const allRepeatedThisStep =
        guardChecks.length > 0 && guardChecks.every((chk) => chk.repeated);
      const hitRepeatBreaker = allRepeatedThisStep || guard.getRepeatCount() >= 2;
      const allowMoreTools = !hitRepeatBreaker && step < maxSteps - 1;
      hitStepLimit = !allowMoreTools && !hitRepeatBreaker;
      if (!allowMoreTools) {
        extraMessages.push({
          role: "user",
          content: buildFinalSynthesisGuardMessage({
            lang: responseLang,
            reason: hitRepeatBreaker ? "repeat-loop" : "step-limit",
          }),
        });
      } else if (readSupplements(extraMessages)) {
        // The user may well ask for the same step again
        guard = new RepeatCallGuard(responseLang);
      }
      // Prune older `_toolImages` in RAM to keep at most the newest 2 tool results with images
      let retainedToolImgCount = 0;
      for (let idx = extraMessages.length - 1; idx >= 0; idx--) {
        const em = extraMessages[idx];
        if (!Array.isArray(em._toolImages) || em._toolImages.length === 0) continue;
        if (suppressToolImages || retainedToolImgCount >= 2) {
          const { _toolImages: _drop, ...rest } = em;
          extraMessages[idx] = rest;
        } else {
          retainedToolImgCount++;
        }
      }
      try {
        currentRes = await invokeStream(messagesForApi, extraMessages, allowMoreTools);
      } catch (stepErr) {
        const stepMsg = stepErr instanceof Error ? stepErr.message : String(stepErr);
        const hasToolImages = extraMessages.some((em) => Array.isArray(em._toolImages) && em._toolImages.length > 0);
        if (
          hasToolImages &&
          /image|vision|multimodal|media|image_url|content must be a string|expected string|invalid content|unsupported.*content|cannot.*read/i.test(
            stepMsg,
          )
        ) {
          // Active model is text-only (e.g. DeepSeek or llama-server without mmproj): drop tool screenshots and continue
          suppressToolImages = true;
          extraMessages = extraMessages.map((em) => {
            if (!("_toolImages" in em)) return em;
            const { _toolImages: _drop, ...rest } = em;
            return rest;
          });
          currentRes = await invokeStream(messagesForApi, extraMessages, allowMoreTools);
        } else if (isContextOverflowError(stepMsg)) {
          ctx.showNotice(tr(ctx.locale, "notices.contextOverflowRetry"));
          const offloaded = offloadHistoryImages(withDocsInQuestion(messagesForApi), 0);
          docsMessage = null;
          const compacted = compactConversationHistory(offloaded.messages, 1600, 2);
          messagesForApi = compacted.map((m, i) =>
            i === compacted.length - 1
              ? { ...m, content: applyLocalRagIfLong(m.content, overflowPromptChars).prompt }
              : m,
          );
          extraMessages = dropSignedThinking(extraMessages).map((em, i, all) => {
            const { _toolImages: _dropImg, ...rest } = em;
            const limit = i >= all.length - 2 ? 1200 : 480;
            if (rest.role !== "tool" || typeof rest.content !== "string" || rest.content.length <= limit) {
              return rest;
            }
            const content =
              `${rest.content.slice(0, limit)}\n… [compacted tool output] ${savedOutputNote(rest.content)}`.trimEnd();
            return { ...rest, content };
          });
          currentRes = await invokeStream(messagesForApi, extraMessages, allowMoreTools);
        } else {
          throw stepErr;
        }
      }
      if (!allowMoreTools) break;
    }

    if (isRefusal(currentRes.finishReason)) throw new RefusedError(tr(ctx.locale, "notices.modelRefused"));
    const hitRepetitionLoop = currentRes.structuredFinishReason === "repetition_loop";
    if (hitRepetitionLoop) {
      ctx.showNotice(tr(ctx.locale, "notices.repetitionLoopStopped"));
    }

    const cleanFinalContent = stripLeakedToolCalls(streamedContent);
    const metrics = currentRes.metrics && { ...currentRes.metrics, turnMs: Date.now() - turnStartedAt };
    if (cleanFinalContent && ctx.onAutoExtractMemories) {
      ctx.onAutoExtractMemories(wholeRequest(userText, addedTexts));
    }
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      updatedAt: Date.now(),
      messages: s.messages.map((m) => {
        if (m.id !== assistantMsg.id) return m;
        const finalTools = executedTools.length > 0 ? keepUndone(executedTools, m.toolCalls, (call) => call.id) : m.toolCalls;
        const finalDeliverables = deliverables.length > 0 ? keepUndone([...deliverables], m.deliverables, (d) => d.toolCallId) : m.deliverables;
        const finalArtifacts = publishedArtifacts.length > 0 ? [...publishedArtifacts] : m.artifacts;
        const finalPlan = latestPlan ?? m.plan;
        const ending = {
          truncated: isCutOff(currentRes.finishReason) || hitStepLimit || hitRepetitionLoop || undefined,
          interrupted: currentRes.incomplete || ctx.abortSignal.aborted || undefined,
        };
        const nextVersion: MessageVersion = {
          supplements: m.supplements,
          content: cleanFinalContent,
          reasoning: streamedReasoning || undefined,
          toolCalls: finalTools,
          deliverables: finalDeliverables,
          artifacts: finalArtifacts,
          sources: m.sources,
          metrics,
          plan: finalPlan,
          modelName: actualModelName,
          routeReason,
          failoverFrom,
          ...ending,
        };
        const shouldSuggestWebRetry =
          !ctx.webSearchEnabled &&
          groundedSources.length === 0 &&
          !ctx.abortSignal.aborted &&
          isLiveFactQuery(userText);
        return {
          ...m,
          content: cleanFinalContent,
          reasoning: streamedReasoning || undefined,
          toolCalls: finalTools,
          deliverables: finalDeliverables,
          artifacts: finalArtifacts,
          recalledMemories: recalledMemories.length > 0 ? recalledMemories : m.recalledMemories,
          ragExcerpts: ragExcerpts.length > 0 ? ragExcerpts : m.ragExcerpts,
          suggestWebSearchRetry: shouldSuggestWebRetry
            ? wholeRequest(userText, addedTexts)
            : undefined,
          metrics,
          plan: finalPlan,
          modelName: actualModelName,
          routeReason,
          failoverFrom,
          ...ending,
          ...withVersion(nextVersion),
        };
      }),
    }));
    finalizedContent = cleanFinalContent;
    finalized = true;
    const successTrace = buildTurnTrace({
      sessionId,
      turnId: assistantMsg.id,
      route: effectiveRoute,
      model: actualModelName || (effectiveRoute === "cloud" ? ctx.cloudConfig.model : "local"),
      routeKind: rec?.kind,
      failoverFrom,
      promptChars: userText.length,
      imageCount: images.length,
      ragExcerptCount: ragExcerpts.length,
      recalledMemoryCount: recalledMemories.length,
      steps: Math.max(1, step + 1),
      toolCalls: executedTools,
      wallMs: Date.now() - turnStartedAt,
      metrics: currentRes.metrics,
      finishReason: currentRes.finishReason,
      truncated: isCutOff(currentRes.finishReason) || hitStepLimit || hitRepetitionLoop,
      interrupted: currentRes.incomplete || ctx.abortSignal.aborted,
      isRegenerate: previousVersions.length > 0,
    });
    ctx.onTurnTrace?.(successTrace);
    if (!ctx.disableTrace) void appendTurnTrace(successTrace);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const explained = explainError(raw, {
      locale: ctx.locale,
      cloud: goesToCloud,
      cliLogin: goesToCloud ? (await import("../cli-backend")).cliLoginCommand(activeBaseUrl) : undefined,
      model: actualModelName || ctx.cloudConfig.model,
    });
    const msg = isUnreachableError(raw)
      ? tr(ctx.locale, goesToCloud ? "task.cloudUnreachable" : "task.localOffline", {
          model: goesToCloud ? ctx.cloudConfig.model : "",
        })
      : err instanceof CliFolderError
        ? tr(ctx.locale, "notices.folderOutsideHome", { folder: ctx.workspaceDir ?? "" })
        : (explained?.text ?? raw);
    const wasAborted = ctx.abortSignal.aborted || err instanceof ShutdownError;
    const safeStreamed = stripLeakedToolCalls(streamedContent);
    const shownContent = wasAborted ? safeStreamed : safeStreamed || `Error: ${msg}`;
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === assistantMsg.id
          ? {
              ...m,
              ...withVersion({
                content: shownContent,
                reasoning: streamedReasoning || undefined,
                toolCalls: m.toolCalls,
                deliverables: m.deliverables,
                artifacts: m.artifacts,
                supplements: m.supplements,
                modelName: m.modelName,
                interrupted: wasAborted || undefined,
              }),
              content: shownContent,
              reasoning: streamedReasoning || undefined,
              interrupted: wasAborted || undefined,
              error: wasAborted ? undefined : msg,
              refused: (!wasAborted && err instanceof RefusedError) || undefined,
              errorFix: wasAborted ? undefined : explained?.fix,
            }
          : m,
      ),
    }));
    finalizedContent = safeStreamed;
    finalized = true;
    const failTrace = buildTurnTrace({
      sessionId,
      turnId: assistantMsg.id,
      route: effectiveRoute,
      model: actualModelName || (effectiveRoute === "cloud" ? ctx.cloudConfig.model : "local"),
      routeKind: rec?.kind,
      failoverFrom,
      promptChars: userText.length,
      imageCount: images.length,
      ragExcerptCount: ragExcerpts.length,
      recalledMemoryCount: recalledMemories.length,
      steps: executedSteps,
      toolCalls: executedTools,
      wallMs: Date.now() - turnStartedAt,
      interrupted: wasAborted,
      isRegenerate: previousVersions.length > 0,
      error: wasAborted ? undefined : msg,
    });
    ctx.onTurnTrace?.(failTrace);
    if (!ctx.disableTrace) void appendTurnTrace(failTrace);
  } finally {
    pacer.flushAll();
    clearStreamingBlockCache(assistantMsg.id);
    if (!finalized) {
      const safeStreamed = stripLeakedToolCalls(streamedContent);
      finalizedContent = safeStreamed;
      const wasAborted = ctx.abortSignal.aborted;
      if (safeStreamed || streamedReasoning || wasAborted) {
        ctx.updateSession(sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id
              ? {
                  ...m,
                  content: m.content || safeStreamed,
                  reasoning: m.reasoning || streamedReasoning || undefined,
                  interrupted: m.interrupted || (wasAborted ? true : undefined),
                }
              : m,
          ),
        }));
      }
    }
    ctx.setStreamingOverlay(null);
  }

  return finalizedContent;
}
