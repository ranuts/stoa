import { streamChat } from "./client";
import { formatApprovalDetail } from "./components/ApprovalModal";
import type { StreamingOverlay } from "./components/MessageList";
import type { WebSetupDecision } from "./components/WebSetupModal";
import { detectPreferredResponseLang } from "./tools/sandbox";
import {
  checkReadPathSecurity,
  executeLocalTool,
  isMutatingTool,
  isReadFsTool,
  isReadOnlyParallelizableTool,
  MAX_AGENT_STEPS,
  RepeatCallGuard,
  selectToolsForTurn,
  spillAndCompactToolOutput,
  type ApprovalOutcome,
  type ApprovalRequest,
  type OpenAIToolDef,
} from "./harness";
import {
  approvalScopeKey,
  assessToolRisk,
  buildWriteFileDiffPreview,
  captureWriteBackup,
} from "./hitl";
import { tr, type Locale } from "./i18n";
import { selectRelevantMemories } from "./memory";
import { callMcpTool, mcpToolsToOpenAI, type McpServerConnection } from "./mcp";
import {
  callChromeMcpTool,
  chromeMcpToolsToOpenAI,
  getLastChromeSearchDiagnostic,
  isChromeMcpConnected,
  searchInConnectedChrome,
  type StdioMcpConnection,
} from "./mcp-stdio";
import { detectCloudProvider, isCloudConfigReady } from "./cloud-presets";
import { parseCliBaseUrl, streamCliBackend } from "./cli-backend";
import {
  buildCompliantFailoverCandidates,
  isFailoverEligibleError,
  isProviderCoolingDown,
  recordProviderFailure,
  recordProviderSuccess,
} from "./provider-pool";
import {
  applyLocalRagIfLong,
  compactConversationHistory,
  offloadHistoryImages,
  retrieveFromDocumentsHybrid,
  type AttachedDocument,
  type EmbeddingConfig,
} from "./rag";
import { recommendRoute } from "./router";
import { isContextOverflowError, maskSecretsForCloud } from "./secret-mask";
import { createStreamPacer } from "./stream-smooth";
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
  ToolCallRecord,
  WebSource,
} from "./types";
import { stripTags } from "ranlexer/stream";
import { buildWebGroundingContext, rewriteSearchQuery, type CloudSearchConfig } from "./web";

export interface AgentTurnContext {
  sessionId: string;
  session: Session;
  userText: string;
  images: ImageAttachment[];
  abortSignal: AbortSignal;
  nextId: (prefix: string) => string;
  previousVersions?: MessageVersion[];

  // Read current reactive state
  locale: Locale;
  modelName?: string;
  routeTarget: RouteTarget;
  baseUrl: string;
  cloudConfig: CloudConfig;
  cloudProviderKeys?: Record<string, string>;
  cloudProviderUrls?: Record<string, string>;
  cloudProviderModels?: Record<string, string[]>;
  localRag: boolean;
  attachedDocs: AttachedDocument[];
  embeddingConfig?: EmbeddingConfig;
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
  permissionMode: "ask" | "readonly" | "auto";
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
  setEnableThinking: (v: boolean) => void;
  setMaxTokens: (v: number) => void;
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
  onAutoExtractMemories?: (userText: string, assistantText: string) => void;
  onPublishArtifact?: (artifact: ArtifactItem) => void;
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
        : "工具调用步数已达上限，已停止继续调用工具。";
    return `【系统指令 · 最终答复】${reasonText}请不要再输出 <tool_call> 或调用任何工具。\n1. 语言要求：请全程严格使用简体中文回答，严禁切换为英文。\n2. 事实与拒答要求：如果上方工具结果中没有包含用户询问的实时数据（如股市行情、新闻、天气）或确凿证据，请直接如实说明“当前未能获取到最新实时数据”，并建议用户开启联网搜索（点击输入框下方的搜索图标）或提供具体网页链接；严禁凭当前日期或常识猜测编造结论。`;
  }
  const reasonText =
    opts.reason === "repeat-loop"
      ? "Repeated identical tool calls produced no new information; tool execution has been halted."
      : "Tool call limit reached; no further tool calls are allowed.";
  return `[System · Final Answer] ${reasonText} Do NOT emit <tool_call> XML or call any more tools.\n1. Language: Respond strictly in English.\n2. Grounding & Abstention: If the tool outputs above do not contain the live data or concrete evidence needed (e.g. live stock prices, news, weather), honestly state that you could not retrieve the live data and suggest enabling Web Search or providing a specific URL. Never guess or fabricate facts from the date or prior knowledge.`;
}

/**
 * Strips raw XML tool-call syntax (e.g. `<tool_call><function=...>`) outside
 * Markdown code fences using `ranlexer/stream`'s fenced-aware tag state machine.
 */
export function stripLeakedToolCalls(text: string): string {
  if (!text) return "";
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
 * EMA-paced streaming → Context-Overflow auto-compaction → 8-step Agent Tool Loop.
 */
export async function executeAssistantTurn(ctx: AgentTurnContext): Promise<string> {
  const { sessionId, session, userText, images, nextId } = ctx;
  const assistantMsg: ChatMessage = {
    id: nextId("msg"),
    role: "assistant",
    content: "",
    modelName: ctx.modelName,
  };
  ctx.updateSession(sessionId, (s) => ({ ...s, messages: [...s.messages, assistantMsg] }));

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

  let promptToSend = userText;
  if (ctx.localRag && ctx.attachedDocs.length > 0) {
    const rag = await retrieveFromDocumentsHybrid(
      ctx.attachedDocs,
      userText,
      5,
      ctx.embeddingConfig,
      ctx.abortSignal,
    );
    if (rag.contextBlock) {
      promptToSend = `${rag.contextBlock}\n\nUser request:\n${userText}`;
      ragExcerpts = rag.excerpts;
      executedTools.push({
        id: nextId("tc"),
        name: "local_rag",
        args: JSON.stringify({ summary: `${rag.keptChunks}/${rag.totalChunks} (${rag.mode})` }),
        result: rag.contextBlock.slice(0, 1200),
      });
      syncTools();
    }
  } else if (ctx.localRag) {
    const rag = applyLocalRagIfLong(userText);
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
    } catch {
      // Offline or network timeout — proceed seamlessly with local inference.
    }
  }

  let effectiveRoute: RouteTarget = ctx.routeTarget;
  let effectiveThinking = ctx.enableThinking;
  let effectiveMaxTokens = ctx.maxTokens;
  if (ctx.autoRoute) {
    const rec = recommendRoute(userText, images.length > 0);
    effectiveThinking = rec.enableThinking;
    ctx.setEnableThinking(rec.enableThinking);
    if (rec.suggestedRoute === "cloud" && isCloudConfigReady(ctx.cloudConfig, ctx.cloudProviderUrls)) {
      effectiveRoute = "cloud";
    } else if (rec.suggestedModelId && ctx.onSuggestedLocalModel) {
      await ctx.onSuggestedLocalModel(rec.suggestedModelId, rec.reason);
    }
  }

  if (effectiveRoute === "cloud") {
    const masked = maskSecretsForCloud(promptToSend);
    if (masked.maskedCount > 0) {
      promptToSend = masked.text;
      executedTools.push({
        id: nextId("tc"),
        name: "mask_secrets",
        args: JSON.stringify({ count: masked.maskedCount }),
        result: tr(ctx.locale, "notices.maskedSecrets", { count: masked.maskedCount }),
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

  const history = compactConversationHistory(session.messages);
  let messagesForApi: ChatMessage[] = [
    ...history.slice(0, -1),
    { ...history[history.length - 1], content: finalUserPrompt, images },
  ];

  const mergedMcpTools = [
    ...(ctx.mcpConn ? mcpToolsToOpenAI(ctx.mcpConn.tools) : []),
    ...(ctx.extraMcpTools ?? []),
  ];
  const openAiTools = selectToolsForTurn({
    toolsEnabled: ctx.toolsEnabled,
    webSearchEnabled: ctx.webSearchEnabled,
    canWebSearch: isChromeMcpConnected(),
    hasWorkspace: Boolean(ctx.workspaceDir),
    permissionMode: ctx.permissionMode,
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

  let streamedContent = "";
  let streamedReasoning = "";
  ctx.setStreamingOverlay({ msgId: assistantMsg.id, content: "", reasoning: "" });

  const pacer = createStreamPacer((contentDelta, reasoningDelta) => {
    streamedContent += contentDelta;
    streamedReasoning += reasoningDelta;
    ctx.setStreamingOverlay({
      msgId: assistantMsg.id,
      content: stripLeakedToolCalls(streamedContent),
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
      triedProviderIds.add(next.providerId);
      activeBaseUrl = next.baseUrl;
      activeApiKey = next.apiKey;
      activeModelId = next.model;
      activeProviderId = next.providerId;
      ctx.showNotice(
        ctx.locale === "zh"
          ? `主渠道冷却中，已自动路由至备用通道：${next.label} (${next.model})`
          : `Primary in cooldown — routed to ${next.label} (${next.model})`,
      );
    }
  }

  const invokeStream = async (
    hist: ChatMessage[],
    extra?: Array<Record<string, unknown>>,
    allowTools = true,
  ) => {
    while (true) {
      let emittedAnyDelta = false;
      try {
        const cliAgent = effectiveRoute === "cloud" ? parseCliBaseUrl(activeBaseUrl) : null;
        const result = cliAgent
          ? await streamCliBackend({
              agent: cliAgent,
              modelId: activeModelId,
              history: hist,
              systemPrompt: effectiveSystem,
              workspaceDir: ctx.workspaceDir,
              permissionMode: ctx.permissionMode,
              resumeSessionId: session.cliSessionIds?.[cliAgent],
              onSessionId: (sid) => {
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
          : await streamChat({
              route: effectiveRoute,
              baseUrl: activeBaseUrl,
              apiKey: activeApiKey,
              modelId: activeModelId,
              history: hist,
              extraMessages: extra,
              systemPrompt: effectiveSystem,
              enableThinking: effectiveThinking,
              cachePrompt: ctx.cachePrompt,
              strictJson: ctx.strictJson,
              maxTokens: effectiveMaxTokens,
              temperature: ctx.temperature,
              tools: allowTools && openAiTools.length > 0 ? openAiTools : undefined,
              signal: ctx.abortSignal,
              onDelta: (delta) => {
                emittedAnyDelta = true;
                pacer.push(delta.content ?? "", delta.reasoning ?? "");
              },
            });
        pacer.flushAll();
        if (effectiveRoute === "cloud") {
          recordProviderSuccess(activeProviderId, result.metrics);
        }
        return result;
      } catch (err) {
        pacer.flushAll();
        const errMsg = err instanceof Error ? err.message : String(err);
        if (
          effectiveRoute === "cloud" &&
          !emittedAnyDelta &&
          !ctx.abortSignal.aborted &&
          isFailoverEligibleError(errMsg) &&
          ctx.cloudProviderKeys
        ) {
          recordProviderFailure(activeProviderId, errMsg);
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
            triedProviderIds.add(next.providerId);
            activeBaseUrl = next.baseUrl;
            activeApiKey = next.apiKey;
            activeModelId = next.model;
            activeProviderId = next.providerId;
            ctx.showNotice(
              ctx.locale === "zh"
                ? `主渠道受限，已自动切换至备用通道：${next.label} (${next.model})`
                : `Auto-failover to ${next.label} (${next.model})`,
            );
            continue;
          }
        }
        throw err;
      }
    }
  };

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
      } else if (isContextOverflowError(firstMsg) && messagesForApi.length > 2) {
        ctx.showNotice(tr(ctx.locale, "notices.contextOverflowRetry"));
        const offloaded = offloadHistoryImages(messagesForApi, 1);
        const compacted = compactConversationHistory(offloaded.messages, 2000, 2);
        messagesForApi = compacted;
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

    const guard = new RepeatCallGuard(responseLang);
    const extraMessages: Array<Record<string, unknown>> = [];
    let latestPlan: PlanStep[] | undefined;
    let currentRes = res;
    let step = 0;

    while (
      currentRes.toolCalls &&
      currentRes.toolCalls.length > 0 &&
      step < MAX_AGENT_STEPS &&
      !ctx.abortSignal.aborted
    ) {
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
      const parallelTasks: Array<Promise<void>> = [];

      const runSingleTool = async (
        idx: number,
        tc: { id: string; name: string; args: string },
        check: { repeated: boolean; advisory?: string },
      ): Promise<void> => {
        const tcId = tc.id || nextId("tc");
        let output: string;
        if (check.repeated && check.advisory) {
          output = check.advisory;
        } else if (tc.name === "update_plan") {
          try {
            const parsed = JSON.parse(tc.args) as { steps?: Array<{ title?: string; status?: string }> };
            const validSteps: PlanStep[] = (parsed.steps ?? [])
              .filter((s) => typeof s?.title === "string" && s.title.trim())
              .slice(0, 12)
              .map((s) => ({
                title: String(s.title).trim(),
                status:
                  s.status === "done" || s.status === "in_progress" ? s.status : "pending",
              }));
            latestPlan = validSteps;
            ctx.updateSession(sessionId, (s) => ({
              ...s,
              messages: s.messages.map((m) =>
                m.id === assistantMsg.id ? { ...m, plan: validSteps } : m,
              ),
            }));
            const doneCount = validSteps.filter((s) => s.status === "done").length;
            output = JSON.stringify({ ok: true, total: validSteps.length, done: doneCount });
          } catch {
            output = "Error: invalid steps JSON for update_plan";
          }
        } else if (tc.name === "publish_artifact") {
          try {
            const parsed = JSON.parse(tc.args || "{}") as {
              id?: string;
              title?: string;
              kind?: string;
              lang?: string;
              content?: string;
            };
            const title = String(parsed.title ?? "Artifact").trim() || "Artifact";
            const kind = String(parsed.kind ?? "html").trim().toLowerCase();
            const lang = kind === "code" ? String(parsed.lang ?? "txt").trim() || "txt" : kind;
            const content = String(parsed.content ?? "");
            if (!content.trim()) {
              output = "Error: artifact content must be non-empty";
            } else {
              const id =
                String(parsed.id ?? title)
                  .toLowerCase()
                  .replace(/[^a-z0-9_-]+/g, "-")
                  .slice(0, 40) || "artifact";
              const existingIdx = publishedArtifacts.findIndex((a) => a.id === id);
              const prev = existingIdx >= 0 ? publishedArtifacts[existingIdx] : undefined;
              const nextVer = (prev?.version ?? 0) + 1;
              const versions = [
                ...(prev?.versions ?? []),
                { version: nextVer, content, createdAt: Date.now() },
              ];
              const item: ArtifactItem = {
                id,
                title,
                lang,
                content,
                version: nextVer,
                versions,
              };
              if (existingIdx >= 0) publishedArtifacts[existingIdx] = item;
              else publishedArtifacts.push(item);
              ctx.onPublishArtifact?.(item);
              ctx.updateSession(sessionId, (s) => ({
                ...s,
                messages: s.messages.map((m) =>
                  m.id === assistantMsg.id ? { ...m, artifacts: [...publishedArtifacts] } : m,
                ),
              }));
              output = JSON.stringify({ ok: true, id, title, lang, version: nextVer });
            }
          } catch {
            output = "Error: invalid JSON for publish_artifact";
          }
        } else if (tc.name === "ask_user") {
          let question = "Please clarify how you would like me to proceed.";
          let options: string[] = [];
          try {
            const parsed = JSON.parse(tc.args) as { question?: string; options?: unknown };
            if (typeof parsed.question === "string" && parsed.question.trim()) {
              question = parsed.question.trim();
            }
            if (Array.isArray(parsed.options)) {
              options = parsed.options.map((o) => String(o)).filter(Boolean).slice(0, 5);
            }
          } catch {
            // fallback
          }
          const userAnswer = await ctx.requestAskUser(question, options);
          output = JSON.stringify({ question, user_answer: userAnswer });
        } else {
          let approved = true;
          let denialFeedback: string | undefined;
          let blockedSensitive = false;
          if (isReadFsTool(tc.name)) {
            let rawTargetPath = "";
            try {
              const parsed = JSON.parse(tc.args || "{}") as { path?: string };
              rawTargetPath = String(parsed.path ?? ctx.workspaceDir ?? "");
            } catch {
              rawTargetPath = "";
            }
            const readGuard = checkReadPathSecurity(rawTargetPath, ctx.workspaceDir || undefined);
            if (readGuard.requiresApproval) {
              if (ctx.permissionMode === "readonly" && readGuard.isSensitive) {
                approved = false;
                blockedSensitive = true;
              } else {
                const outcome = await ctx.requestToolApproval({
                  toolName: tc.name,
                  summary:
                    tc.name === "read_text_file"
                      ? "Read local file"
                      : tc.name === "search_workspace"
                        ? "Search local directory"
                        : tc.name === "glob_files"
                          ? "Find files in directory"
                          : "List local directory",
                  detail: readGuard.resolvedPath || rawTargetPath,
                  riskLevel: readGuard.isSensitive ? "high" : "normal",
                  riskReason: readGuard.reason,
                  scopeKey: readGuard.isSensitive ? null : `read:${readGuard.resolvedPath}`,
                  scopeLabel: readGuard.isSensitive ? undefined : readGuard.resolvedPath,
                });
                approved = outcome.decision !== "deny";
                denialFeedback = outcome.feedback;
              }
            }
          } else if (isMutatingTool(tc.name)) {
            if (ctx.permissionMode === "readonly") {
              approved = false;
            } else if (ctx.permissionMode === "ask") {
              const risk = assessToolRisk(tc.name, tc.args, ctx.workspaceDir || undefined);
              const scope = approvalScopeKey(tc.name, tc.args, ctx.workspaceDir || undefined);
              const diffDetail =
                tc.name === "write_text_file" || tc.name === "edit_file"
                  ? await buildWriteFileDiffPreview(tc.args, ctx.workspaceDir || undefined)
                  : null;
              const outcome = await ctx.requestToolApproval({
                toolName: tc.name,
                summary:
                  tc.name === "run_shell"
                    ? "Run shell command"
                    : tc.name === "run_applescript"
                      ? "Run AppleScript"
                      : tc.name === "open_app_or_url"
                        ? "Open app or URL"
                        : tc.name === "edit_file"
                          ? "Edit local file"
                          : "Write local file",
                detail: diffDetail ?? formatApprovalDetail(tc.name, tc.args),
                riskLevel: risk.level,
                riskReason: risk.reason,
                scopeKey: scope.key,
                scopeLabel: scope.label,
              });
              approved = outcome.decision !== "deny";
              denialFeedback = outcome.feedback;
            }
          }
          if (!approved) {
            output = blockedSensitive
              ? `Blocked: sensitive path access denied ("${tc.name}").`
              : ctx.permissionMode === "readonly"
                ? `Blocked: Stoa is in Read-Only permission mode ("${tc.name}" denied).`
                : denialFeedback
                  ? `User denied "${tc.name}" with feedback: "${denialFeedback}". Adjust your approach based on this guidance.`
                  : `User denied execution of "${tc.name}". Continue without running this tool.`;
          } else {
            if (tc.name === "write_text_file" || tc.name === "edit_file") {
              await captureWriteBackup(tcId, tc.args, ctx.workspaceDir || undefined);
            }
            let liveIndex = -1;
            if (tc.name === "run_shell") {
              liveIndex = executedTools.length;
              executedTools.push({ id: tcId, name: tc.name, args: tc.args, result: "Running…" });
              ctx.updateSession(sessionId, (s) => ({
                ...s,
                messages: s.messages.map((m) =>
                  m.id === assistantMsg.id ? { ...m, toolCalls: [...executedTools] } : m,
                ),
              }));
            }
            const extraOut = ctx.callExtraMcpTool
              ? await ctx.callExtraMcpTool(tc.name, tc.args)
              : null;
            const isMcp = extraOut === null && tc.name.startsWith("mcp__") && ctx.mcpConn !== null;
            const isChrome =
              extraOut === null && tc.name.startsWith("chrome__") && ctx.chromeMcpConn !== null;
            let rawOut: string;
            try {
              rawOut =
                extraOut !== null
                  ? extraOut
                  : isMcp
                    ? await callMcpTool(ctx.mcpConn!.url, tc.name, tc.args, ctx.mcpConn!.authToken)
                    : isChrome
                      ? await callChromeMcpTool(tc.name, tc.args)
                      : await executeLocalTool(
                          tc.name,
                          tc.args,
                          ctx.workspaceDir || undefined,
                          liveIndex >= 0
                            ? (partial) => {
                                executedTools[liveIndex] = {
                                  id: tcId,
                                  name: tc.name,
                                  args: tc.args,
                                  result: partial,
                                };
                                ctx.updateSession(sessionId, (s) => ({
                                  ...s,
                                  messages: s.messages.map((m) =>
                                    m.id === assistantMsg.id
                                      ? { ...m, toolCalls: [...executedTools] }
                                      : m,
                                  ),
                                }));
                              }
                            : undefined,
                        );
            } catch (toolErr) {
              rawOut = `Error running ${tc.name}: ${toolErr instanceof Error ? toolErr.message : String(toolErr)}`;
            }
            output = await spillAndCompactToolOutput(tc.name, rawOut);
            if (!output.startsWith("Error")) {
              recordDeliverable(tc.name, tc.args, tcId);
            }
            if (liveIndex >= 0) {
              executedTools[liveIndex] = { id: tcId, name: tc.name, args: tc.args, result: output };
            }
          }
        }
        if (!executedTools.some((item) => item.id === tcId)) {
          executedTools.push({
            id: tcId,
            name: tc.name,
            args: tc.args,
            result: output,
          });
        }
        ctx.updateSession(sessionId, (s) => ({
          ...s,
          messages: s.messages.map((m) =>
            m.id === assistantMsg.id ? { ...m, toolCalls: [...executedTools] } : m,
          ),
        }));
        batchResults[idx] = output;
      };

      const guardChecks = currentRes.toolCalls.map((tc) => guard.check(tc.name, tc.args));
      try {
        for (let i = 0; i < currentRes.toolCalls.length; i++) {
          const tc = currentRes.toolCalls[i];
          const chk = guardChecks[i];
          if (!chk.repeated && canRunInParallel(tc)) {
            parallelTasks.push(runSingleTool(i, tc, chk));
          } else {
            if (parallelTasks.length > 0) {
              await Promise.allSettled(parallelTasks.splice(0, parallelTasks.length));
            }
            await runSingleTool(i, tc, chk);
          }
        }
        if (parallelTasks.length > 0) {
          await Promise.allSettled(parallelTasks);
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
      const allowMoreTools = !hitRepeatBreaker && step < MAX_AGENT_STEPS - 1;
      if (!allowMoreTools) {
        extraMessages.push({
          role: "user",
          content: buildFinalSynthesisGuardMessage({
            lang: responseLang,
            reason: hitRepeatBreaker ? "repeat-loop" : "step-limit",
          }),
        });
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
          for (let i = 0; i < extraMessages.length; i++) {
            const em = extraMessages[i];
            const limit = i >= extraMessages.length - 2 ? 1200 : 480;
            if (em.role === "tool" && typeof em.content === "string" && em.content.length > limit) {
              em.content = `${em.content.slice(0, limit)}\n… [compacted tool output]`;
            }
          }
          currentRes = await invokeStream(messagesForApi, extraMessages, allowMoreTools);
        } else {
          throw stepErr;
        }
      }
      if (!allowMoreTools) break;
    }

    const cleanFinalContent = stripLeakedToolCalls(streamedContent);
    if (cleanFinalContent && ctx.onAutoExtractMemories) {
      ctx.onAutoExtractMemories(userText, cleanFinalContent);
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
        const nextVersion: MessageVersion = {
          content: cleanFinalContent,
          reasoning: streamedReasoning || undefined,
          toolCalls: finalTools,
          deliverables: finalDeliverables,
          artifacts: finalArtifacts,
          sources: m.sources,
          metrics: currentRes.metrics,
          plan: finalPlan,
          modelName: ctx.modelName,
        };
        const prevVersions = ctx.previousVersions ?? [];
        const allVersions = prevVersions.length > 0 ? [...prevVersions, nextVersion] : undefined;
        const isTruncated =
          currentRes.finishReason === "length" || currentRes.finishReason === "max_tokens";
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
          suggestWebSearchRetry: shouldSuggestWebRetry ? userText : undefined,
          metrics: currentRes.metrics,
          plan: finalPlan,
          modelName: ctx.modelName,
          truncated: isTruncated || undefined,
          versions: allVersions,
          activeVersionIndex: allVersions ? allVersions.length - 1 : undefined,
        };
      }),
    }));
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    const wasAborted = ctx.abortSignal.aborted;
    ctx.updateSession(sessionId, (s) => ({
      ...s,
      messages: s.messages.map((m) =>
        m.id === assistantMsg.id
          ? {
              ...m,
              content: wasAborted
                ? stripLeakedToolCalls(streamedContent)
                : stripLeakedToolCalls(streamedContent) || `Error: ${msg}`,
              reasoning: streamedReasoning || undefined,
              interrupted: wasAborted || undefined,
            }
          : m,
      ),
    }));
  } finally {
    pacer.flushAll();
    const safeStreamed = stripLeakedToolCalls(streamedContent);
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
    ctx.setStreamingOverlay(null);
  }

  return stripLeakedToolCalls(streamedContent);
}
