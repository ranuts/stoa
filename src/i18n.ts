import process from "process";
import type { ThemePreference } from "./theme";

export type Locale = "en" | "zh";

export function detectDefaultLocale(): Locale {
  const lang = (process.env.LANG || process.env.LC_ALL || "").toLowerCase();
  return lang.startsWith("zh") ? "zh" : "en";
}

export function toggleLocale(cur: Locale): Locale {
  return cur === "zh" ? "en" : "zh";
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
  speak: string;
  regenerate: string;
  editBranch: string;
  hide: string;
  show: string;
  welcomeSub: string;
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
}

const EN: UiStrings = {
  newThread: "+ New",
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
  docBtn: "+ Doc",
  imgBtn: "+ Img",
  pasteBtn: "Paste",
  micBtn: "Mic",
  listening: "Listening…",
  thinkingOn: "Thinking: ON",
  thinkingOff: "Thinking: OFF",
  send: "Send ↑",
  stop: "Stop",
  copy: "Copy",
  speak: "Speak",
  regenerate: "Regenerate",
  editBranch: "Edit & Branch",
  hide: "Hide",
  show: "Show",
  welcomeSub: "Local-first native AI workbench · ranui theme · Maple Mono",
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
};

const ZH: UiStrings = {
  newThread: "+ 新对话",
  local: "本地",
  cloud: "云端",
  searchThreads: "搜索会话…",
  threads: "会话",
  switchLabel: "切换模型",
  themeLabel: (p) => (p === "light" ? "浅色" : p === "dark" ? "深色" : "跟随系统"),
  langPill: "中 / EN",
  models: "模型",
  engine: "引擎",
  exportMd: "导出 MD",
  composerPlaceholder: "输入问题，完全本地运行…",
  docBtn: "+ 文件",
  imgBtn: "+ 图片",
  pasteBtn: "粘贴图",
  micBtn: "语音",
  listening: "聆听中…",
  thinkingOn: "思考: 开",
  thinkingOff: "思考: 关",
  send: "发送 ↑",
  stop: "停止",
  copy: "复制",
  speak: "朗读",
  regenerate: "重新生成",
  editBranch: "编辑分叉",
  hide: "收起",
  show: "展开",
  welcomeSub: "本地优先原生 AI 工作台 · ranui 主题 · Maple Mono",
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
};

export function getStrings(locale: Locale): UiStrings {
  return locale === "zh" ? ZH : EN;
}
