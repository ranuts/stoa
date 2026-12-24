import process from "process";
import type { IconName } from "./components/Icon";
import type { ThemePreference } from "./theme";

export type Locale = "en" | "zh";

export function detectDefaultLocale(): Locale {
  const lang = (process.env.LANG || process.env.LC_ALL || "").toLowerCase();
  return lang.startsWith("zh") ? "zh" : "en";
}

export function toggleLocale(cur: Locale): Locale {
  return cur === "zh" ? "en" : "zh";
}

export interface QuickPromptItem {
  icon: string;
  label: string;
  prompt: string;
}

export interface UiStrings {
  newThread: string;
  local: string;
  cloud: string;
  searchThreads: string;
  threads: string;
  switchLabel: string;
  themeLabel: (pref: ThemePreference) => string;
  langPill: string;
  models: string;
  engine: string;
  exportMd: string;
  composerPlaceholder: string;
  docBtn: string;
  imgBtn: string;
  pasteBtn: string;
  micBtn: string;
  listening: string;
  thinkingOn: string;
  thinkingOff: string;
  send: string;
  stop: string;
  copy: string;
  copied: string;
  speak: string;
  regenerate: string;
  editBranch: string;
  hide: string;
  show: string;
  generatingLabel: string;
  streamingLabel: string;
  welcomeTitle: string;
  welcomeSub: string;
  selectModel: string;
  starterChips: Array<{ icon: IconName; label: string; prompt: string }>;
  moreModels: string;
  generalSection: string;
  settingsLabel: string;
  quickPrompts: QuickPromptItem[];
  quickAskTitle: string;
  quickAskPlaceholder: string;
  quickAskPaste: string;
  quickAskPick: string;
  quickAskSend: string;
  localModelsTitle: string;
  engineTuningTitle: string;
  done: string;
  modelsTab: string;
  engineTab: string;
  budget: string;
  scanGgufs: string;
  running: string;
  cachedLocally: string;
  notCached: string;
  resumeDl: string;
  starting: string;
  start: string;
  inferenceRuntime: string;
  routingRagHarness: string;
  saveKv: string;
  loadKv: string;
  gatewayTitle: string;
  gatewayDesc: string;
  mcpTitle: string;
  connect: string;
  endpointsTitle: string;
  localServerUrl: string;
  cloudBaseUrl: string;
  cloudModel: string;
  cloudApiKey: string;
  checkUpdates: string;
  copyWiredLimit: string;
  cancel: string;
  saveAndBranch: string;
  groupPinned: string;
  groupToday: string;
  groupYesterday: string;
  groupWeek: string;
  groupEarlier: string;
  pinThread: string;
  unpinThread: string;
  renameThread: string;
  deleteThread: string;
  importGguf: string;
  cancelDownload: string;
  workspaceFolder: string;
  chooseFolder: string;
  clearFolder: string;
  agentPreset: string;
  customSystemPrompt: string;
  queuedLabel: string;
  steerNow: string;
  approvalTitle: string;
  allowOnce: string;
  allowSession: string;
  deny: string;
  dropFilesHint: string;
  webSearch: string;
  autoStartLabel: string;
  autoStartDesc: string;
  backgroundModeLabel: string;
  backgroundModeDesc: string;
  customSkillsTitle: string;
  addSkill: string;
  aiDisclaimer: string;
}

const EN: UiStrings = {
  newThread: "New",
  local: "Local",
  cloud: "Cloud",
  searchThreads: "Search threads…",
  threads: "Threads",
  switchLabel: "Switch",
  themeLabel: (p) => (p === "light" ? "Light" : p === "dark" ? "Dark" : "Auto"),
  langPill: "中 / EN",
  models: "Models",
  engine: "Engine",
  exportMd: "Export MD",
  composerPlaceholder: "Ask anything locally…",
  docBtn: "File",
  imgBtn: "Image",
  pasteBtn: "Paste",
  micBtn: "Mic",
  listening: "Listening…",
  thinkingOn: "Thinking",
  thinkingOff: "Thinking",
  send: "Send",
  stop: "Stop",
  copy: "Copy",
  copied: "Copied",
  speak: "Speak",
  regenerate: "Regenerate",
  editBranch: "Branch",
  hide: "Hide",
  show: "Show",
  generatingLabel: "Thinking",
  streamingLabel: "Streaming",
  welcomeTitle: "What can I help you with?",
  welcomeSub: "Private local intelligence, ready when you are.",
  selectModel: "Select model",
  starterChips: [
    {
      icon: "pen-line",
      label: "Polish writing",
      prompt: "Rewrite the following paragraph to be clearer, sharper, and more concise:\n\n",
    },
    {
      icon: "terminal",
      label: "Debug code",
      prompt: "Help me diagnose a subtle async race condition in TypeScript and suggest a minimal fix.",
    },
    {
      icon: "book-open",
      label: "Explain concept",
      prompt: "Explain how KV cache quantization (Q8_0 vs Q4_0) works in local LLM inference in plain terms.",
    },
  ],
  moreModels: "More models (32 GB+)",
  generalSection: "General",
  settingsLabel: "Settings",
  quickPrompts: [
    {
      icon: "✎",
      label: "Contract Edit",
      prompt:
        "Replace EUR with USD in this sentence while keeping every other word identical: 'Invoice #4082 for 1,250 EUR is not approved for payout.'",
    },
    {
      icon: "⌘",
      label: "TS Race Debug",
      prompt:
        "Fix the out-of-order async race bug in a TypeScript search input handler where an older slow fetch() resolves after a newer fast fetch(). Keep the fix minimal.",
    },
    {
      icon: "⚡",
      label: "Spec Decode Check",
      prompt:
        "Refactor `fetchWithRetry(url, retries = 3)` in TypeScript to add optional `backoffMs = 200` with exponential backoff, preserving existing behavior.",
    },
  ],
  quickAskTitle: "Stoa Quick Ask",
  quickAskPlaceholder: "Quick local question or paste screenshot…",
  quickAskPaste: "Paste Image",
  quickAskPick: "+ Image",
  quickAskSend: "Ask ↑",
  localModelsTitle: "Local Models",
  engineTuningTitle: "Engine & Tuning",
  done: "Done",
  modelsTab: "Models",
  engineTab: "Engine & Tools",
  budget: "Budget",
  scanGgufs: "Scan GGUFs",
  running: "Running",
  cachedLocally: "Cached locally",
  notCached: "Not cached",
  resumeDl: "Resume DL",
  starting: "Starting…",
  start: "Start",
  inferenceRuntime: "Inference Runtime",
  routingRagHarness: "Routing, RAG & Harness",
  saveKv: "Save KV",
  loadKv: "Load KV",
  gatewayTitle: "Local AI Gateway (:11435)",
  gatewayDesc: "Share Stoa routing with Cursor, VS Code, or Zed via OpenAI Base URL.",
  mcpTitle: "MCP Host (Streamable HTTP)",
  connect: "Connect",
  endpointsTitle: "Endpoints & Secret Store",
  localServerUrl: "Local Server URL",
  cloudBaseUrl: "Cloud Base URL",
  cloudModel: "Cloud Model",
  cloudApiKey: "Cloud API Key (OS Keychain / DPAPI)",
  checkUpdates: "Check for Stoa Updates…",
  copyWiredLimit: "Copy macOS iogpu.wired_limit_mb cmd ↗",
  cancel: "Cancel",
  saveAndBranch: "Save & Branch",
  groupPinned: "Pinned",
  groupToday: "Today",
  groupYesterday: "Yesterday",
  groupWeek: "Previous 7 Days",
  groupEarlier: "Earlier",
  pinThread: "Pin Thread",
  unpinThread: "Unpin Thread",
  renameThread: "Rename",
  deleteThread: "Delete",
  importGguf: "Import Local GGUF…",
  cancelDownload: "Cancel",
  workspaceFolder: "Workspace Folder",
  chooseFolder: "Choose…",
  clearFolder: "Clear",
  agentPreset: "Agent Preset",
  customSystemPrompt: "Custom System Prompt (optional override)",
  queuedLabel: "Queued",
  steerNow: "Steer now",
  approvalTitle: "Tool Approval Required",
  allowOnce: "Allow Once",
  allowSession: "Allow Session",
  deny: "Deny",
  dropFilesHint: "Drop files to attach to Local RAG",
  webSearch: "Web",
  autoStartLabel: "Auto-Start & Seamless Wake",
  autoStartDesc: "Warm up last cached model on launch, unload when idle, auto-wake on next prompt",
  backgroundModeLabel: "Keep Alive in Menu Bar",
  backgroundModeDesc: "Closing the window hides Stoa to the menu bar for instant ⌘⇧K & Gateway access",
  customSkillsTitle: "Custom / Skills",
  addSkill: "Add Skill",
  aiDisclaimer: "AI-generated content may contain mistakes. Please verify important information.",
};

const ZH: UiStrings = {
  newThread: "新对话",
  local: "本地",
  cloud: "云端",
  searchThreads: "搜索会话…",
  threads: "会话",
  switchLabel: "切换模型",
  themeLabel: (p) => (p === "light" ? "浅色" : p === "dark" ? "深色" : "自动"),
  langPill: "中 / EN",
  models: "模型",
  engine: "引擎",
  exportMd: "导出 MD",
  composerPlaceholder: "输入问题，完全本地运行…",
  docBtn: "文件",
  imgBtn: "图片",
  pasteBtn: "粘贴图",
  micBtn: "语音",
  listening: "聆听中…",
  thinkingOn: "深度思考",
  thinkingOff: "深度思考",
  send: "发送",
  stop: "停止",
  copy: "复制",
  copied: "已复制",
  speak: "朗读",
  regenerate: "重新生成",
  editBranch: "分叉",
  hide: "收起",
  show: "展开",
  generatingLabel: "正在思考",
  streamingLabel: "生成中",
  welcomeTitle: "今天想聊点什么？",
  welcomeSub: "本地运行 · 私密专注 · 随时响应",
  selectModel: "选择模型",
  starterChips: [
    {
      icon: "pen-line",
      label: "润色文字",
      prompt: "帮我把下面这段文字改得更简洁、自然、有条理：\n\n",
    },
    {
      icon: "terminal",
      label: "排查代码",
      prompt: "帮我分析一段 TypeScript 异步请求乱序竞态问题，并给出最小化修复方案。",
    },
    {
      icon: "book-open",
      label: "原理拆解",
      prompt: "用通俗易懂的方式讲清楚本地大模型的 KV Cache 量化（Q8_0 与 Q4_0）是如何省显存的。",
    },
  ],
  moreModels: "更多进阶模型 (32 GB+)",
  generalSection: "通用设置",
  settingsLabel: "设置",
  quickPrompts: [
    {
      icon: "✎",
      label: "精准文本改写",
      prompt:
        "把下面这句话里的 EUR 改成 USD，其余文字与标点一字不改：「报销单 #4082 金额 1,250 EUR 暂未通过付款审批。」",
    },
    {
      icon: "⌘",
      label: "TS 异步竞态排错",
      prompt:
        "修复 TypeScript 搜索框输入处理中的异步乱序竞态 bug（先发出的慢请求后返回，覆盖了后发出的快请求结果），改动尽量精简。",
    },
    {
      icon: "⚡",
      label: "投机解码代码重构",
      prompt:
        "重构 TypeScript 函数 `fetchWithRetry(url, retries = 3)`，增加可选参数 `backoffMs = 200` 实现指数退避重试，同时保持原有行为兼容。",
    },
  ],
  quickAskTitle: "Stoa 快捷提问",
  quickAskPlaceholder: "快速本地提问，或粘贴截图直接 OCR…",
  quickAskPaste: "粘贴截图",
  quickAskPick: "+ 选图",
  quickAskSend: "提问 ↑",
  localModelsTitle: "本地模型",
  engineTuningTitle: "引擎与调优",
  done: "完成",
  modelsTab: "模型",
  engineTab: "引擎与工具",
  budget: "可用显存",
  scanGgufs: "扫描本地 GGUF",
  running: "运行中",
  cachedLocally: "已缓存",
  notCached: "未下载",
  resumeDl: "断点下载",
  starting: "启动中…",
  start: "启动",
  inferenceRuntime: "推理运行时",
  routingRagHarness: "路由、RAG 与工具",
  saveKv: "保存 KV",
  loadKv: "恢复 KV",
  gatewayTitle: "本地 AI 网关 (:11435)",
  gatewayDesc: "提供 OpenAI Base URL，供 Cursor、VS Code、Zed 复用本地/云端路由。",
  mcpTitle: "MCP Host (Streamable HTTP)",
  connect: "连接",
  endpointsTitle: "服务地址与系统密钥库",
  localServerUrl: "本地服务地址",
  cloudBaseUrl: "云端 API 地址",
  cloudModel: "云端模型名",
  cloudApiKey: "云端 API Key（系统 Keychain / DPAPI 加密）",
  checkUpdates: "检查 Stoa 更新…",
  copyWiredLimit: "复制 macOS 显存上限解锁命令 ↗",
  cancel: "取消",
  saveAndBranch: "保存并分叉",
  groupPinned: "置顶",
  groupToday: "今天",
  groupYesterday: "昨天",
  groupWeek: "过去 7 天",
  groupEarlier: "更早",
  pinThread: "置顶会话",
  unpinThread: "取消置顶",
  renameThread: "重命名",
  deleteThread: "删除会话",
  importGguf: "导入本地 GGUF…",
  cancelDownload: "取消下载",
  workspaceFolder: "绑定工作区目录",
  chooseFolder: "选择目录…",
  clearFolder: "解除",
  agentPreset: "Agent 角色预设",
  customSystemPrompt: "自定义 System Prompt（留空则使用当前预设）",
  queuedLabel: "已排队",
  steerNow: "立即插队",
  approvalTitle: "需要人工审批工具执行",
  allowOnce: "本次允许",
  allowSession: "本会话允许",
  deny: "拒绝",
  dropFilesHint: "松开即可挂载到本地 RAG 上下文",
  webSearch: "联网",
  autoStartLabel: "无感自动启停模型",
  autoStartDesc: "启动自动预热上次模型，空闲/后台自动存 KV 释放内存，再发消息自动秒启恢复",
  backgroundModeLabel: "后台常驻菜单栏",
  backgroundModeDesc: "关闭窗口后退居顶部菜单栏不退出，随时响应 ⌘⇧K 与本地网关",
  customSkillsTitle: "自定义 / 技能模板 (Skills)",
  addSkill: "添加技能",
  aiDisclaimer: "AI 生成内容可能存在错误，请核实重要信息。",
};

export function getStrings(locale: Locale): UiStrings {
  return locale === "zh" ? ZH : EN;
}
