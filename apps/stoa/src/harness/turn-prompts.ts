import { stripTags } from "ranlexer/stream";
import type { MemoryItem } from "../types";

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
  opts?: { hasSimulator?: boolean },
): string {
  const pad2 = (n: number) => String(n).padStart(2, "0");
  if (lang === "zh") {
    const weekdaysZh = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"];
    const dateZh = `${now.getFullYear()}年${now.getMonth() + 1}月${now.getDate()}日（${weekdaysZh[now.getDay()]}）`;
    const simNote = opts?.hasSimulator
      ? "\n[本机模拟器]\n你可以直接调用 sim__* 工具（sim__list_devices、sim__boot_device、sim__launch_app、sim__describe_ui、sim__screenshot、sim__tap、sim__swipe、sim__type_text、sim__press_button）自动发现、启动、查看并点击验证本机 iOS/Android 模拟器。调用后桌面右侧会自动弹出实时预览画面；优先用 sim__describe_ui 精确定位元素，并用 sim__screenshot 确认视觉结果。"
      : "";
    return `${basePrompt.trim()}\n\n[当前日期]\n今天是 ${dateZh}。\n[回答准则]\n1. 请严格使用简体中文回答，禁止中途切换为英文。\n2. 涉及实时行情、新闻、天气或未验证事实时，若工具未返回确凿数据，必须直接如实告知未获取到，严禁凭日期、训练记忆或常识猜测编造。${simNote}`;
  }
  const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const dateOnly = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())} (${weekdays[now.getDay()]})`;
  const simNote = opts?.hasSimulator
    ? "\n[Local Simulator]\nYou can proactively discover, boot, inspect, and interact with local iOS/Android simulators via sim__* tools (sim__list_devices, sim__boot_device, sim__launch_app, sim__describe_ui, sim__screenshot, sim__tap, sim__swipe, sim__type_text, sim__press_button). Using them automatically opens the live desktop preview pane; prefer sim__describe_ui for semantic element targeting and sim__screenshot for visual verification."
    : "";
  return `${basePrompt.trim()}\n\n[Date]\nToday is ${dateOnly}.${simNote}`;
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
  /** Set when the workspace is a copy of this folder. */
  copyOf?: string;
  workspaceFiles?: string[];
  /** Inject simulator usage guidance here on local models so the static system prompt KV prefix stays invariant. */
  hasSimulator?: boolean;
  lang?: "zh" | "en";
  /** The language the system prompt asks for, which stays the same in a thread. */
  threadLang?: "zh" | "en";
}): string {
  const now = opts.now ?? new Date();
  const pad2 = (n: number) => String(n).padStart(2, "0");
  const isZh = opts.lang === "zh";
  const parts: string[] = [
    isZh
      ? `当前本地时间：${pad2(now.getHours())}:${pad2(now.getMinutes())}`
      : `Local time: ${pad2(now.getHours())}:${pad2(now.getMinutes())}`,
  ];
  if (opts.threadLang && opts.lang && opts.threadLang !== opts.lang) {
    parts.push(
      isZh
        ? "用户这条消息用的是中文：请用简体中文回答，以本条为准。"
        : "This message is in English: answer it in English. This overrides any earlier rule about the language.",
    );
  }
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
  if (opts.copyOf) {
    parts.push(
      isZh
        ? `这个工作区是 ${opts.copyOf} 的一份单独副本，因为另一个对话正在改原来的文件夹。只在这份副本里改文件，不要改原来的文件夹；用户之后会把改动合并回去。不要在这份副本里提交（git commit），用户合并之后再提交；如果用户要求提交，就说明这一点。git 忽略的内容（例如 node_modules、.env）不在副本里。`
        : `This workspace is a separate copy of ${opts.copyOf}, because another conversation is changing that folder. Change files only in this copy, never in the original folder; the user merges the changes back later. Do not commit in this copy: the user commits after merging; if the user asks for a commit, say so. What git ignores (such as node_modules and .env) is not in the copy.`,
    );
  }
  if (opts.hasSimulator) {
    parts.push(
      isZh
        ? "已挂载本机模拟器工具（sim__*）：可先用 sim__list_devices / sim__boot_device / sim__describe_ui 定位元素，再用 sim__tap / sim__swipe / sim__type_text 操作，并用 sim__screenshot 确认结果。"
        : "Local simulator tools (sim__*) are active: use sim__list_devices / sim__boot_device / sim__describe_ui to target elements, sim__tap / sim__swipe / sim__type_text to interact, and sim__screenshot to verify.",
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
  // O(N) fast path: skip ranlexer/stream state machine unless a leaked tool-call/function tag appears
  if (!/<\/?(?:tool_call|function)/i.test(text)) return text.trim();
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
