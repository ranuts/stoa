import type { CliAgentId } from "../cli-backend";
import { isReadOnlyShellCall } from "./hitl";
import { recommendSamplingProfile } from "../inference/auto-tuner";
import { dropSignedThinking, isCutOff, isRefusal, streamChat } from "../inference/client";
import { MODELS } from "../inference/models";
import type { StreamingOverlay } from "../components/MessageList";
import type { WebSetupDecision } from "../components/WebSetupModal";
import { detectPreferredResponseLang } from "./tools/sandbox";
import {
  checkReadPathSecurity,
  isReadFsTool,
  isReadOnlyParallelizableTool,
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
import { mcpToolsToOpenAI, type McpServerConnection } from "../mcp";
import {
  chromeMcpToolsToOpenAI,
  getLastChromeSearchDiagnostic,
  isChromeMcpConnected,
  searchInConnectedChrome,
  type StdioMcpConnection,
} from "../mcp-stdio";
import { executeSingleToolCall } from "./tool-loop";
import { appendTurnTrace, buildTurnTrace, type TurnTraceRecord } from "./trace";
import { CLOUD_PROVIDERS, detectCloudProvider, isCloudConfigReady } from "../inference/cloud-presets";
import {
  buildCompliantFailoverCandidates,
  isFailoverEligibleError,
  isUnreachableError,
  isProviderCoolingDown,
  recordProviderFailure,
  recordProviderSuccess,
} from "../inference/provider-pool";
import {
  applyLocalRagIfLong, promptCharBudget,
  buildAttachedDocsBlock,
  compactConversationHistory,
  estimateTokens,
  wholeRequest,
  historyCharBudget,
  historyForModel,
  offloadHistoryImages,
  type AttachedDocument,
  unfinishedStepsNote,
} from "./rag";
import { recommendRoute, type RouteKind } from "../inference/router";
import { isContextOverflowError, maskSecretsForCloud } from "../secret-mask";
import { createStreamPacer } from "../stream-smooth";
import type {
  ArtifactItem,
  ChatMessage,
  CloudConfig,
  DeliverableFile,
  ImageAttachment,
  MemoryItem,
  MessageVersion,
  PlanStep,
  RouteTarget,
  Session,
  Supplement,
  ToolCallRecord,
  WebSource,
} from "../types";
import { stripTags } from "ranlexer/stream";
import { buildWebGroundingContext, rewriteSearchQuery, type CloudSearchConfig } from "../web";

/** Cloud models differ and rarely report their size; 128K is the smallest common one. */
const CLOUD_CONTEXT_TOKENS = 128_000;

const providerLabel = (id: string) => CLOUD_PROVIDERS.find((p) => p.id === id)?.label ?? id;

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
  maxTokens: number;
  temperature: number;
  cachePrompt: boolean;
  strictJson: boolean;
  toolsEnabled: boolean;
  /** Read at every tool call, because the user may change it while the reply runs. */
  permissionMode: () => "ask" | "readonly" | "auto";
  workspaceDir: string;
  workspaceFiles: string[];
  memories: MemoryItem[];
  systemPrompt: string;
  customSystemPrompt: string;
  mcpConn: McpServerConnection | null;
  chromeMcpConn: StdioMcpConnection | null;
  extraMcpTools?: OpenAIToolDef[];
  callExtraMcpTool?: (toolName: string, rawArgs: string) => Promise<string | null>;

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
 * Builds a 100% static system prompt per calendar day so llama-server's
 * `cache_prompt` / KV slot and cloud prompt caches never invalidate every minute.
 * Matches user language when `lang === "zh"` to prevent cross-lingual drift on
 * 7B–14B local models (Marchisio et al., 2024).
 */
export function buildStaticSystemPrompt(
  basePrompt: string,
  now: Date = new Date(),
  lang: "zh" | "en" = "en",
): string {
  const pad2 = (n: number) => String(n).padStart(2, "0");
  if (lang === "zh") {
    const weekdaysZh = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
    const dateZh = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日（${weekdaysZh[now.getDay()]}）`;
    return `${basePrompt.trim()}\n\n[当前日期]\n今天是 ${dateZh}。\n[回答准则]\n1. 请严格使用简体中文回答，禁止中途切换为英文。\n2. 涉及实时行情、新闻、天气或未验证事实时，若工具未返回确凿数据，必须直接如实告知未获取到，严禁凭日期、训练记忆或常识猜测编造。`;
  }
  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const dateOnly = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} (${weekdays[now.getDay()]})`;
  return `${basePrompt.trim()}\n\n[Date]\nToday is ${dateOnly}.`;
}

/**
 * Builds a volatile per-turn reminder appended to the latest user message
 * (after the cached KV prefix) containing exact time, recalled memories, and
 * bound workspace summary.
 */
export function buildDynamicTurnReminder(opts: {
  now?: Date;
  memories: MemoryItem[];
  workspaceDir?: string;
  workspaceFiles?: string[];
  lang?: "zh" | "en";
}): string {
  const now = opts.now ?? new Date();
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const isZh = opts.lang === "zh";
  const parts: string[] = [
    isZh
      ? `当前本地时间：${pad2(now.getHours())}:${pad2(now.getMinutes())}`
      : `Local time: ${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
  ];
  if (opts.memories.length > 0) {
    parts.push(
      isZh
        ? `用户长期记忆：\n${opts.memories.map((m) => `- ${m.content}`).join("\n")}`
        : `User memory:\n${opts.memories.map((m) => `- ${m.content}`).join("\n")}`,
    );
  }
  if (opts.workspaceDir) {
    const files = opts.workspaceFiles ?? [];
    parts.push(
      isZh
        ? `已绑定工作区：${opts.workspaceDir}（共 ${files.length} 个顶层条目：${files.slice(0, 20).join(", ")}）。请使用 glob_files、search_workspace、list_directory、read_text_file 查看。`
        : `Bound workspace: ${opts.workspaceDir} (${files.length} top-level entries: ${files.slice(0, 20).join(", ")}). Use glob_files, search_workspace, list_directory, and read_text_file to inspect it.`,
    );
  }
  return `<system-reminder>\n${parts.join("\n")}\n</system-reminder>`;
}

/**
 * Builds a recency-anchored final synthesis directive (CRAG / Self-RAG abstention
 * escape hatch + Marchisio et al. recency language anchor) placed at the very end
 * of a halted tool loop so small local models neither hallucinate nor drift languages.
 */
export function buildFinalSynthesisGuardMessage(opts: {
  lang: "zh" | "en";
  reason: "repeat-loop" | "step-limit";
}): string {
  if (opts.lang === "zh") {
    const reasonText =
      opts.reason === "repeat-loop"
        ? "检测到重复调用相同工具且未获得新信息，已终止工具循环。"
        : "工具调用步数已达上限，已停止继续调用工具。请说明哪些已经完成、哪些还没做。";
    return `【系统指令 · 最终答复】${reasonText}请不要再输出 <tool_call> 或调用任何工具。\n1. 语言要求：请全程严格使用简体中文回答，严禁切换为英文。\n2. 事实与拒答要求：如果上方工具结果中没有包含用户询问的实时数据（如股市行情、新闻、天气）或确凿证据，请直接如实说明“当前未能获取到最新实时数据”，并建议用户开启联网搜索（点击输入框下方的搜索图标）或提供具体网页链接；严禁凭当前日期或常识猜测编造结论。`;
  }
  const reasonText =
    opts.reason === "repeat-loop"
      ? "Repeated identical tool calls produced no new information; tool execution has been halted."
      : "Tool call limit reached; no further tool calls are allowed. Say what is done and what is still open.";
  return `[System · Final Answer] ${reasonText} Do NOT emit <tool_call> XML or call any more tools.\n1. Language: Respond strictly in English.\n2. Grounding & Abstention: If the tool outputs above do not contain the live data or concrete evidence needed (e.g. live stock prices, news, weather), honestly state that you could not retrieve the live data and suggest enabling Web Search or providing a specific URL. Never guess or fabricate facts from the date or prior knowledge.`;
}

/**
 * Strips raw XML tool-call syntax (e.g. `<tool_call><function=...>`) outside
 * Markdown code fences using `ranlexer/stream`'s fenced-aware tag state machine.
 */
export function stripLeakedToolCalls(text: string): string {
  if (!text) return "";
  // O(N) native fast path: skip ranlexer/stream state machine when no XML angle bracket exists
  if (!text.includes("<")) return text.trim();
  return stripTags(text, ["tool_call", "function"], {
    respectCodeFences: true,
    stripUnclosed: true,
  }).trim();
}

const LIVE_FACT_QUERY_RE =
  /\b(today|latest|current|live|breaking|news|weather|forecast|stock|stocks|market|price|prices|exchange\s+rate|score|scores|bitcoin|btc|eth|nasdaq|sp500|s&p)\b|今天|今日|最新|实时|热点|新闻|天气|股市|股票|行情|大盘|指数|股价|汇率|比分|价格/i;

export function isLiveFactQuery(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed || trimmed.length > 260) return false;
  return LIVE_FACT_QUERY_RE.test(trimmed);
}

/**
 * Runs one complete assistant turn:
 * Local RAG → Proactive Web Grounding → Auto-Route → Secret Masking →
 * EMA-paced streaming → Context-Overflow auto-compaction → Agent Tool Loop.
 */
export async function executeAssistantTurn(ctx: AgentTurnContext): Promise<string> {
  const { sessionId, session, userText, images, nextId } = ctx;
  const turnStartedAt = Date.now();
  const assistantMsg: ChatMessage = {
    id: nextId("msg"),
    role: "assistant",
    content: "",
    modelName: ctx.modelName,
    supplements: ctx.supplements,
  };
  const previousVersions = ctx.previousVersions ?? [];
  /** The earlier replies with this one after them, so a failed redo never costs a good answer. */
  const withVersion = (version: MessageVersion): Partial<ChatMessage> =>
    previousVersions.length > 0
      ? { versions: [...previousVersions, version], activeVersionIndex: previousVersions.length }
      : {};
  ctx.updateSession(sessionId, (s) => ({
    ...s,
    messages: [...s.messages, { ...assistantMsg, ...withVersion({ content: "", supplements: ctx.supplements }) }],
  }));

  const executedTools: ToolCallRecord[] = [];
  const deliverables: DeliverableFile[] = [];
  const publishedArtifacts: ArtifactItem[] = [];
  let ragExcerpts: Array<{ source: string; snippet: string }> = [];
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
    } catch {
      // ignore malformed args
    }
  };
  const syncTools = () => {
    const snap = [...executedTools];
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) => (m.id === assistantMsg.id ? { ...m, toolCalls: snap } : m)),
    }));
  };

  // Decided first: how much of the prompt fits depends on the model that receives it
  const rec = ctx.autoRoute ? recommendRoute(userText, images.length > 0) : null;
  let autoCloud = false;
  if (
    rec?.suggestedRoute === "cloud" &&
    ctx.routeTarget === "local" &&
    isCloudConfigReady(ctx.cloudConfig, ctx.cloudProviderUrls)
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
  if (stepsNote) promptToSend = `${stepsNote}\n\n${promptToSend}`;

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
        const hasCloudSearch = Boolean(
          ctx.searchApiConfig &&
            ctx.searchApiConfig.provider !== "none" &&
            ctx.searchApiConfig.apiKey.trim().length > 0,
        );
        if (!isChromeMcpConnected() && !hasCloudSearch && ctx.chromeMcpAutoConnect) {
          await ctx.connectChromeMcp();
        }
        if (!isChromeMcpConnected() && !hasCloudSearch) {
          const decision = await ctx.requestWebSetup(rewritten);
          if (decision === "connect-chrome") {
            const ok = await ctx.connectChromeMcp();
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

          const grounded = await buildWebGroundingContext(
            rewritten,
            isChromeMcpConnected() ? searchInConnectedChrome : undefined,
            hasCloudSearch ? ctx.searchApiConfig : undefined,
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
                  ? { ...m, sources: groundedSources, toolCalls: [...executedTools] }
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
  let effectiveThinking = ctx.enableThinking;
  let effectiveMaxTokens = ctx.maxTokens;
  let actualModelName = ctx.modelName;
  let routeReason: string | undefined;
  let failoverFrom: string | undefined;
  if (rec) {
    if (ctx.routeTarget === "local") effectiveThinking = rec.enableThinking;
    if (autoCloud) {
      actualModelName = ctx.cloudConfig.model || actualModelName;
      routeReason = tr(ctx.locale, ROUTE_REASONS[rec.kind]);
    } else if (rec.suggestedModelId && ctx.onSuggestedLocalModel) {
      const switched = await ctx.onSuggestedLocalModel(
        rec.suggestedModelId,
        tr(ctx.locale, ROUTE_REASONS[rec.kind]),
      );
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
  const activeMemories = selectRelevantMemories(ctx.memories, userText, ctx.workspaceDir, 8);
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
  const dynamicReminder = buildDynamicTurnReminder({
    now,
    memories: activeMemories,
    workspaceDir: ctx.workspaceDir || undefined,
    workspaceFiles: ctx.workspaceFiles,
    lang: responseLang,
  });
  const finalUserPrompt = `${promptToSend}\n\n${dynamicReminder}`;
  // Fits even when every character is a token
  const overflowPromptChars = Math.floor(contextTokens * 0.4);

  const mergedMcpTools = [
    ...(ctx.mcpConn ? mcpToolsToOpenAI(ctx.mcpConn.tools) : []),
    ...(ctx.extraMcpTools ?? []),
  ];
  const openAiTools = selectToolsForTurn({
    toolsEnabled: ctx.toolsEnabled,
    webSearchEnabled: ctx.webSearchEnabled,
    canWebSearch: isChromeMcpConnected(),
    hasWorkspace: Boolean(ctx.workspaceDir),
    permissionMode: ctx.permissionMode(),
    userText,
    routeTarget: effectiveRoute,
    mcpTools: mergedMcpTools,
    chromeMcpTools: ctx.chromeMcpConn ? chromeMcpToolsToOpenAI(ctx.chromeMcpConn.tools) : [],
  });

  const targetBaseUrl = effectiveRoute === "cloud" ? ctx.cloudConfig.baseUrl : ctx.baseUrl;
  const apiKey = effectiveRoute === "cloud" ? ctx.cloudConfig.apiKey : undefined;
  const modelId = effectiveRoute === "cloud" ? ctx.cloudConfig.model : undefined;

  const effectiveSystem = buildStaticSystemPrompt(
    ctx.customSystemPrompt.trim() || ctx.systemPrompt,
    now,
    responseLang,
  );

  const fullHistory = historyForModel(session);
  const otherTokens =
    estimateTokens(finalUserPrompt) +
    estimateTokens(docsMessage?.content ?? "") +
    estimateTokens(effectiveSystem) +
    estimateTokens(JSON.stringify(openAiTools)) +
    Math.min(effectiveMaxTokens, contextTokens / 4);
  const past = fullHistory.slice(0, -1);
  const history = compactConversationHistory(
    [...past, { ...fullHistory[fullHistory.length - 1], content: "" }],
    historyCharBudget(contextTokens, otherTokens, past),
  );
  let messagesForApi: ChatMessage[] = [
    ...history.slice(0, -1),
    { ...history[history.length - 1], content: finalUserPrompt, images },
  ];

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
  ctx.setStreamingOverlay({ msgId: assistantMsg.id, content: "", reasoning: "" });

  const pacer = createStreamPacer((contentDelta, reasoningDelta) => {
    if (contentDelta) {
      streamedContent += contentDelta;
      lastStrippedContent = stripLeakedToolCalls(streamedContent);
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
    if (healthyFallbacks.length > 0) {
      const next = healthyFallbacks[0];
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

  // Compacted while the CLI was answering, it has to start over to get the digest
  const markCliSynced = (agent: CliAgentId) =>
    ctx.updateSession(sessionId, (s) =>
      s.compactedThroughId === session.compactedThroughId
        ? { ...s, cliSyncedIds: { ...s.cliSyncedIds, [agent]: assistantMsg.id } }
        : s,
    );

  const forgetCliSession = (agent: CliAgentId) =>
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      cliSyncedIds: { ...s.cliSyncedIds, [agent]: undefined },
    }));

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
        const result =
          cliAgent && cliMod
            ? await cliMod.streamCliBackend({
              agent: cliAgent,
              modelId: activeModelId,
              // A resumed CLI session is only sent the question
              history: withDocsInQuestion(hist),
              systemPrompt: effectiveSystem,
              workspaceDir: ctx.workspaceDir,
              permissionMode: ctx.permissionMode(),
              resumeSessionId: cliMod.resumableCliSession(session, cliAgent),
              onSessionId: (sid) => {
                resumedCli = cliAgent;
                ctx.updateSession(sessionId, (s) => ({
                  ...s,
                  cliSessionIds: { ...s.cliSessionIds, [cliAgent]: sid },
                }));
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
                  ? MODELS.find((m) => m.id === activeModelId)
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
                reasoningEffort:
                  effectiveRoute === "local" ? (effectiveThinking ? "high" : "none") : undefined,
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
        const canFailOver = !ctx.abortSignal.aborted && isFailoverEligibleError(errMsg);
        if (canFailOver) recordProviderFailure(activeProviderId, errMsg);
        if (effectiveRoute === "cloud" && !emittedAnyDelta && canFailOver && ctx.cloudProviderKeys) {
          const fallbacks = buildCompliantFailoverCandidates({
            primaryBaseUrl: activeBaseUrl,
            primaryModel: activeModelId ?? "",
            providerKeys: ctx.cloudProviderKeys,
            providerUrls: ctx.cloudProviderUrls,
            providerModels: ctx.cloudProviderModels,
            excludeProviderIds: triedProviderIds,
          }).filter((cand) => !(extra && extra.length > 0 && cand.baseUrl.startsWith("cli://")));
          if (fallbacks.length > 0) {
            const next = fallbacks[0];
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
  try {
    let res;
    try {
      res = await invokeStream(messagesForApi);
    } catch (firstErr) {
      const firstMsg = firstErr instanceof Error ? firstErr.message : String(firstErr);
      const isVisionRejected = /image|vision|multimodal|media/i.test(firstMsg);
      if (isVisionRejected && messagesForApi.some((m) => m.images && m.images.length > 0)) {
        const offloaded = offloadHistoryImages(messagesForApi, 0);
        if (offloaded.offloadedCount > 0) {
          ctx.showNotice(
            ctx.locale === "zh"
              ? `当前模型不支持图片，已降载 ${offloaded.offloadedCount} 张图片并重试`
              : `Offloaded ${offloaded.offloadedCount} image(s) for text-only model & retrying`,
          );
          messagesForApi = offloaded.messages;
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
    let latestPlan: PlanStep[] | undefined;
    let currentRes = res;
    let step = 0;
    let hitStepLimit = false;
    const maxSteps = MAX_AGENT_STEPS[effectiveRoute];

    while (currentRes.assistantTurn && step < maxSteps && !ctx.abortSignal.aborted) {
      step++;
      extraMessages.push(currentRes.assistantTurn);

      const canRunInParallel = (tc: { name: string; args: string }): boolean => {
        if (!isReadOnlyParallelizableTool(tc.name)) return false;
        if (isReadFsTool(tc.name)) {
          let rawTargetPath = "";
          try {
            const parsed = JSON.parse(tc.args || "{}") as { path?: string };
            rawTargetPath = String(parsed.path ?? ctx.workspaceDir ?? "");
          } catch {
            rawTargetPath = "";
          }
          const rg = checkReadPathSecurity(rawTargetPath, ctx.workspaceDir || undefined);
          return rg.allowed && !rg.requiresApproval;
        }
        return true;
      };

      const batchResults = new Array<string>(currentRes.toolCalls.length);

      const runSingleTool = async (
        idx: number,
        tc: { id: string; name: string; args: string },
        check: { repeated: boolean; advisory?: string },
      ): Promise<void> => {
        batchResults[idx] = await executeSingleToolCall(
          {
            sessionId,
            assistantMsgId: assistantMsg.id,
            get permissionMode() {
              return ctx.permissionMode();
            },
            workspaceDir: ctx.workspaceDir,
            mcpConn: ctx.mcpConn,
            chromeMcpConn: ctx.chromeMcpConn,
            callExtraMcpTool: ctx.callExtraMcpTool,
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
        );
      };

      // Checked when a call's turn comes, because a change made before it in the batch counts
      const guardChecks: Array<{ repeated: boolean; advisory?: string }> = [];
      const settleParallel = async (tasks: Array<{ index: number; promise: Promise<void> }>) => {
        if (tasks.length === 0) return;
        const settled = await Promise.allSettled(tasks.map((t) => t.promise));
        for (let k = 0; k < settled.length; k++) {
          const r = settled[k];
          if (r.status === "rejected" && batchResults[tasks[k].index] === undefined) {
            batchResults[tasks[k].index] = `Error: ${r.reason instanceof Error ? r.reason.message : String(r.reason)}`;
          }
        }
      };
      const trackedParallel: Array<{ index: number; promise: Promise<void> }> = [];
      try {
        for (let i = 0; i < currentRes.toolCalls.length; i++) {
          if (ctx.abortSignal.aborted) break;
          const tc = currentRes.toolCalls[i];
          const willRunAlone = !canRunInParallel(tc);
          if (willRunAlone && trackedParallel.length > 0) {
            await settleParallel(trackedParallel.splice(0, trackedParallel.length));
          }
          const chk = guard.check(tc.name, tc.args);
          guardChecks.push(chk);
          if (!chk.repeated && !willRunAlone) {
            trackedParallel.push({ index: i, promise: runSingleTool(i, tc, chk) });
          } else {
            if (trackedParallel.length > 0) {
              await settleParallel(trackedParallel.splice(0, trackedParallel.length));
            }
            if (ctx.abortSignal.aborted) break;
            try {
              await runSingleTool(i, tc, chk);
            } catch (toolErr) {
              if (batchResults[i] === undefined) {
                batchResults[i] = `Error: ${toolErr instanceof Error ? toolErr.message : String(toolErr)}`;
              }
            }
          }
        }
        if (trackedParallel.length > 0) {
          await settleParallel(trackedParallel);
        }
      } finally {
        // Orphan tool_call guard: ensure every emitted tool_call has a matching tool result
        for (let i = 0; i < currentRes.toolCalls.length; i++) {
          const tc = currentRes.toolCalls[i];
          extraMessages.push({
            role: "tool",
            tool_call_id: tc.id,
            name: tc.name,
            content: batchResults[i] ?? "[Aborted before tool execution completed]",
          });
        }
      }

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
      try {
        currentRes = await invokeStream(messagesForApi, extraMessages, allowMoreTools);
      } catch (stepErr) {
        const stepMsg = stepErr instanceof Error ? stepErr.message : String(stepErr);
        if (isContextOverflowError(stepMsg)) {
          ctx.showNotice(tr(ctx.locale, "notices.contextOverflowRetry"));
          messagesForApi = compactConversationHistory(
            offloadHistoryImages(messagesForApi, 0).messages,
            1600,
            2,
          );
          extraMessages = dropSignedThinking(extraMessages).map((em, i, all) => {
            const limit = i >= all.length - 2 ? 1200 : 480;
            if (em.role !== "tool" || typeof em.content !== "string" || em.content.length <= limit) {
              return em;
            }
            const content =
              `${em.content.slice(0, limit)}\n… [compacted tool output] ${savedOutputNote(em.content)}`.trimEnd();
            return { ...em, content };
          });
          currentRes = await invokeStream(messagesForApi, extraMessages, allowMoreTools);
        } else {
          throw stepErr;
        }
      }
      if (!allowMoreTools) break;
    }

    if (isRefusal(currentRes.finishReason)) throw new Error(tr(ctx.locale, "notices.modelRefused"));

    const cleanFinalContent = stripLeakedToolCalls(streamedContent);
    if (cleanFinalContent && ctx.onAutoExtractMemories) {
      ctx.onAutoExtractMemories(wholeRequest(userText, addedTexts));
    }
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      updatedAt: Date.now(),
      messages: s.messages.map((m) => {
        if (m.id !== assistantMsg.id) return m;
        const finalTools = executedTools.length > 0 ? executedTools : m.toolCalls;
        const finalDeliverables = deliverables.length > 0 ? [...deliverables] : m.deliverables;
        const finalArtifacts = publishedArtifacts.length > 0 ? [...publishedArtifacts] : m.artifacts;
        const finalPlan = latestPlan ?? m.plan;
        const ending = {
          truncated: isCutOff(currentRes.finishReason) || hitStepLimit || undefined,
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
          metrics: currentRes.metrics,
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
          metrics: currentRes.metrics,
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
      truncated: isCutOff(currentRes.finishReason) || hitStepLimit,
      interrupted: currentRes.incomplete || ctx.abortSignal.aborted,
      isRegenerate: previousVersions.length > 0,
    });
    ctx.onTurnTrace?.(successTrace);
    if (!ctx.disableTrace) void appendTurnTrace(successTrace);
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    const msg = isUnreachableError(raw)
      ? tr(ctx.locale, goesToCloud ? "task.cloudUnreachable" : "task.localOffline", {
          model: goesToCloud ? ctx.cloudConfig.model : "",
        })
      : raw;
    const wasAborted = ctx.abortSignal.aborted;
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
                supplements: m.supplements,
                modelName: m.modelName,
                interrupted: wasAborted || undefined,
              }),
              content: shownContent,
              reasoning: streamedReasoning || undefined,
              interrupted: wasAborted || undefined,
              error: wasAborted ? undefined : msg,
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
      steps: 1,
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
