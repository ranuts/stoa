import "@fontsource-variable/ysabeau";
import "@fontsource/newsreader/400-italic.css";
import "ranui/style";
import { initTheme, setTheme } from "ranui/theme";
import {
  ATMOSPHERES,
  ATMOSPHERE_ORDER,
  STORAGE_ATMO_KEY,
  loadAtmosphere,
  mountStoaScene,
  type AtmosphereId,
  type StoaSceneHandle,
} from "./stoa-scene";
import { escapeHtml, renderMarkdown } from "./web-markdown";
import {
  WEB_PROVIDERS,
  completeOpenRouterOAuthIfPresent,
  defaultWebSettings,
  getActiveEndpointLabel,
  getProviderPreset,
  isWebConfigured,
  parsePairingLink,
  startOpenRouterOAuth,
  streamPreviewDemo,
  streamWebCompletion,
  type WebAttachment,
  type WebMessage,
  type WebProviderId,
  type WebSettings,
  type WebThread,
} from "./web-providers";

type Lang = "zh" | "en";
type SettingsTab = "cloud" | "relay" | "general";

interface CmdEntry {
  kind: "action" | "link" | "thread";
  id: string;
  label: string;
  meta: string;
  href?: string;
}

const STORAGE_THREADS_KEY = "stoa.web.threads.v1";
const STORAGE_SETTINGS_KEY = "stoa.web.settings.v1";
const STORAGE_ACTIVE_KEY = "stoa.web.activeThread.v1";
const STORAGE_LANG_KEY = "stoa-lang";

const COPY = {
  zh: {
    vertTop: "斯多亚",
    vertSub: "stoa · web",
    colophonTitle: "斯多亚柱廊",
    colophonSub: "Portico of Local Mind · v0.1.5",
    motto: "思行明镜中",
    mottoReflect: "虚实互映 · 本机直连",
    navSanctuary: "柱廊",
    navThreads: "会话",
    navSearch: "检索",
    navRelay: "中继",
    navDownload: "下载",
    navSettings: "设置",
    getApp: "下载客户端",
    newChat: "新建会话",
    search: "检索对话",
    settings: "系统设置",
    placeholder: "在柱廊中提问，或粘贴图片、拖入代码…",
    emptySidebar: "对话记录仅保存在当前浏览器，发一条消息即可留痕。",
    nodes: [
      { cls: "n-1", zh: "写作", en: "POLISH", action: "starter", idx: 0 },
      { cls: "n-2", zh: "代码", en: "DEBUG", action: "starter", idx: 1 },
      { cls: "n-3", zh: "原理", en: "EXPLAIN", action: "starter", idx: 2 },
      { cls: "n-4", zh: "中继", en: "5G RELAY", action: "open-settings-relay", idx: -1 },
      { cls: "n-5", zh: "五端", en: "DOWNLOAD", action: "link", href: "/download", idx: -1 },
    ],
    starters: [
      { label: "润色文字", prompt: "帮我把这段技术方案润色得更简洁、有说服力：" },
      { label: "排查代码", prompt: "帮我分析一下 TypeScript 中为什么会出现闭包陈旧状态，并给出最小复现和修复方式。" },
      { label: "解释概念", prompt: "用通俗易懂的例子解释一下 KV Cache 量化和大模型投机解码的工作原理。" },
    ],
    groupToday: "今日",
    groupYesterday: "昨日",
    groupEarlier: "更早",
    untitled: "新会话",
    copy: "复制",
    copied: "已复制",
    regenerate: "重新生成",
    thinking: "思考过程",
    thinkingLive: "思考中…",
    popCloudHeader: "云端模型 · 浏览器直连",
    popRelayHeader: "5G 远程桌面",
    popConfigure: "配置 API Key / 更多模型…",
    popPairDesktop: "配对桌面端（5G 中继）…",
    popNativeApp: "需要本地 GGUF / MLX 离线推理与语音？下载桌面端 →",
    settingsTitle: "Stoa Web 设置",
    tabCloud: "云端 API (BYOK)",
    tabRelay: "5G 远程桌面",
    tabGeneral: "通用与数据",
    providerLabel: "选择模型服务商",
    apiKeyLabel: "API Key（仅存本机浏览器）",
    modelLabel: "模型",
    customBaseLabel: "兼容 OpenAI 的 Base URL",
    customModelLabel: "模型 ID",
    orOAuthBtn: "OpenRouter 一键 OAuth 登录",
    saveBtn: "保存并启用",
    savedToast: "设置已保存",
    privacyNote: "Stoa Web 是纯静态浏览器应用，没有后端代理。你的 API Key 仅存储在当前浏览器的 localStorage，请求由浏览器直接发往你选择的服务商。",
    relayPasteLabel: "粘贴桌面端配对链接（stoa://pair?...）",
    relayPastePlaceholder: "在桌面端 Stoa → 设置 → 网络与接入 复制配对链接粘贴到这里",
    relayUrlLabel: "中继 / 网关地址",
    relayTokenLabel: "访问令牌 (Bearer Token)",
    relayNameLabel: "电脑名称（可选）",
    relayConnectBtn: "启用 5G 桌面模式",
    relayDisconnectBtn: "切回云端模式",
    relayGuide: "连接后，Web 端将直接把请求路由到你家里的 Mac / Windows / Linux 桌面端 Stoa，远程调用本地 llama.cpp 与 Apple MLX 模型。",
    sysPromptLabel: "系统提示词（System Prompt）",
    tempLabel: "采样温度（Temperature）",
    exportAllBtn: "导出全部对话 (.json)",
    clearAllBtn: "清空本地对话记录",
    cmdPlaceholder: "检索历史对话或执行快捷命令…",
    cmdActions: "快捷操作",
    cmdThreads: "历史对话",
    cmdNewChat: "返回柱廊 / 新建对话",
    cmdOpenSettings: "配置云端 API Key",
    cmdPairRelay: "配对 5G 桌面端",
    cmdDownload: "下载五端原生客户端（macOS / Win / Linux / iOS / Android）",
    cmdCycleAtmo: "切换柱廊天色（明 / 暗 / 霁 / 曦）",
    cmdToggleLang: "Switch to English",
    cmdHintNav: "↑↓ 移动",
    cmdHintRun: "↵ 执行",
    cmdHintEsc: "Esc 关闭",
    attachTooltip: "上传图片或代码/文本文件",
    previewBtnKey: "配置 API Key",
    previewBtnApp: "下载原生客户端 →",
    exportMd: "导出 Markdown",
    renamePrompt: "重命名对话：",
    deleteConfirm: "确定清空所有本地浏览器对话吗？",
    oauthSuccess: "OpenRouter 授权成功，已自动填入 API Key",
  },
  en: {
    vertTop: "STOA",
    vertSub: "atelier · web",
    colophonTitle: "STOA PORTICO",
    colophonSub: "Sanctuary of Local Mind · v0.1.5",
    motto: "MIND IN STILL WATER",
    mottoReflect: "LOCAL FIRST · ZERO PROXY",
    navSanctuary: "Portico",
    navThreads: "Threads",
    navSearch: "Search",
    navRelay: "Relay",
    navDownload: "Download",
    navSettings: "Settings",
    getApp: "Get App",
    newChat: "New thread",
    search: "Search",
    settings: "Settings",
    placeholder: "Ask beneath the colonnade, paste an image, or drop code…",
    emptySidebar: "Threads stay locally in this browser. Send a message to begin.",
    nodes: [
      { cls: "n-1", zh: "Polish", en: "01", action: "starter", idx: 0 },
      { cls: "n-2", zh: "Debug", en: "02", action: "starter", idx: 1 },
      { cls: "n-3", zh: "Explain", en: "03", action: "starter", idx: 2 },
      { cls: "n-4", zh: "Relay", en: "5G", action: "open-settings-relay", idx: -1 },
      { cls: "n-5", zh: "Native", en: "APPS", action: "link", href: "/download", idx: -1 },
    ],
    starters: [
      { label: "Polish writing", prompt: "Polish this technical note to be clearer, tighter, and more concrete:\n\n" },
      { label: "Debug code", prompt: "Explain why stale closures happen in TypeScript reactive UIs and show a minimal fix." },
      { label: "Explain concept", prompt: "Explain how KV cache quantization and speculative decoding speed up local LLM inference." },
    ],
    groupToday: "Today",
    groupYesterday: "Yesterday",
    groupEarlier: "Earlier",
    untitled: "New thread",
    copy: "Copy",
    copied: "Copied",
    regenerate: "Regenerate",
    thinking: "Reasoning",
    thinkingLive: "Thinking…",
    popCloudHeader: "Cloud Models · Direct from Browser",
    popRelayHeader: "5G Desktop Relay",
    popConfigure: "Configure API Key / Providers…",
    popPairDesktop: "Pair Desktop (5G Relay)…",
    popNativeApp: "Need local GGUF / MLX models & offline voice? Get Desktop App →",
    settingsTitle: "Stoa Web Settings",
    tabCloud: "Cloud API (BYOK)",
    tabRelay: "5G Desktop Relay",
    tabGeneral: "General & Data",
    providerLabel: "Provider",
    apiKeyLabel: "API Key (stored locally in browser)",
    modelLabel: "Model",
    customBaseLabel: "OpenAI-compatible Base URL",
    customModelLabel: "Model ID",
    orOAuthBtn: "Sign in with OpenRouter OAuth",
    saveBtn: "Save & Activate",
    savedToast: "Settings saved",
    privacyNote: "Stoa Web is a pure static browser app with zero proxy backend. Your API keys stay in localStorage and requests go directly from your browser to the chosen provider.",
    relayPasteLabel: "Paste Desktop Pair Link (stoa://pair?...)",
    relayPastePlaceholder: "Copy from Desktop Stoa → Settings → Network & Access",
    relayUrlLabel: "Relay / Gateway URL",
    relayTokenLabel: "Access Token (Bearer)",
    relayNameLabel: "Desktop Name (optional)",
    relayConnectBtn: "Use 5G Desktop Mode",
    relayDisconnectBtn: "Switch to Cloud Mode",
    relayGuide: "When connected, Stoa Web routes prompts to your home Mac / Windows / Linux Desktop Stoa to run your local llama.cpp & Apple MLX models remotely.",
    sysPromptLabel: "System Prompt",
    tempLabel: "Temperature",
    exportAllBtn: "Export All Threads (.json)",
    clearAllBtn: "Clear Local Threads",
    cmdPlaceholder: "Search threads or run a command…",
    cmdActions: "Quick Actions",
    cmdThreads: "Threads",
    cmdNewChat: "Return to Portico / New Thread",
    cmdOpenSettings: "Configure Cloud API Key",
    cmdPairRelay: "Pair 5G Desktop",
    cmdDownload: "Download Native Apps (macOS / Win / Linux / iOS / Android)",
    cmdCycleAtmo: "Cycle Sanctuary Atmosphere (Day / Night / Mist / Dawn)",
    cmdToggleLang: "切换到简体中文",
    cmdHintNav: "↑↓ Navigate",
    cmdHintRun: "↵ Run",
    cmdHintEsc: "Esc Close",
    attachTooltip: "Attach image or code/text file",
    previewBtnKey: "Configure API Key",
    previewBtnApp: "Download Native App →",
    exportMd: "Export Markdown",
    renamePrompt: "Rename thread:",
    deleteConfirm: "Clear all threads stored in this browser?",
    oauthSuccess: "Signed in with OpenRouter — API key saved",
  },
} as const;

const ICONS = {
  dome: `<svg viewBox="0 0 24 16" fill="none" stroke="currentColor" stroke-width="1.2"><path d="M2 14h20M5 14a7 7 0 0 1 14 0M12 2v3"/></svg>`,
  drawer: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18"/></svg>`,
  newChat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>`,
  settings: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>`,
  download: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
  chevronDown: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`,
  arrowUp: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
  stop: `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
};

// State
let lang: Lang = loadLang();
let atmosphere: AtmosphereId = loadAtmosphere();
let settings: WebSettings = loadSettings();
let threads: WebThread[] = loadThreads();
let activeThreadId: string = loadActiveThreadId();
let draft = "";
let attachments: WebAttachment[] = [];
let drawerOpen = false;
let modelMenuOpen = false;
let settingsOpen = false;
let settingsTab: SettingsTab = "cloud";
let cmdOpen = false;
let cmdQuery = "";
let cmdActiveIdx = 0;
let isStreaming = false;
let activeAbort: AbortController | null = null;
let toastTimer: number | null = null;
let sceneHandle: StoaSceneHandle | null = null;

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadLang(): Lang {
  const saved = localStorage.getItem(STORAGE_LANG_KEY);
  if (saved === "zh" || saved === "en") return saved;
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function loadSettings(): WebSettings {
  try {
    const raw = localStorage.getItem(STORAGE_SETTINGS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WebSettings>;
      return { ...defaultWebSettings(), ...parsed, keys: { ...(parsed.keys ?? {}) } };
    }
  } catch {
    // ignore
  }
  return defaultWebSettings();
}

function saveSettings(): void {
  localStorage.setItem(STORAGE_SETTINGS_KEY, JSON.stringify(settings));
}

function loadThreads(): WebThread[] {
  try {
    const raw = localStorage.getItem(STORAGE_THREADS_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as WebThread[];
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch {
    // ignore
  }
  return [createEmptyThread()];
}

function saveThreads(): void {
  const trimmed = threads.slice(0, 40).map((t) => ({
    ...t,
    messages: t.messages.slice(-80),
  }));
  try {
    localStorage.setItem(STORAGE_THREADS_KEY, JSON.stringify(trimmed));
  } catch {
    const textOnly = trimmed.map((t) => ({
      ...t,
      messages: t.messages.map((m) => ({ ...m, attachments: undefined })),
    }));
    try {
      localStorage.setItem(STORAGE_THREADS_KEY, JSON.stringify(textOnly));
    } catch {
      // ignore
    }
  }
  localStorage.setItem(STORAGE_ACTIVE_KEY, activeThreadId);
}

function createEmptyThread(): WebThread {
  const now = Date.now();
  return {
    id: uid(),
    title: COPY[lang].untitled,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
}

function loadActiveThreadId(): string {
  const saved = localStorage.getItem(STORAGE_ACTIVE_KEY);
  if (saved && threads.some((t) => t.id === saved)) return saved;
  return threads[0].id;
}

function getActiveThread(): WebThread {
  return threads.find((t) => t.id === activeThreadId) ?? threads[0];
}

function applyAtmosphere(next: AtmosphereId): void {
  atmosphere = next;
  localStorage.setItem(STORAGE_ATMO_KEY, next);
  document.documentElement.setAttribute("data-stoa-atmo", next);
  setTheme(ATMOSPHERES[next].isDark ? "dark" : "light");
  sceneHandle?.setAtmosphere(next);
}

function formatClock(): { hm: string; dateStr: string } {
  const d = new Date();
  const hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  if (lang === "zh") {
    const zhNums = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
    const toZh = (n: number): string => {
      if (n <= 10) return zhNums[n];
      if (n < 20) return `十${zhNums[n - 10]}`;
      const tens = Math.floor(n / 10);
      const ones = n % 10;
      return `${zhNums[tens]}十${ones > 0 ? zhNums[ones] : ""}`;
    };
    const wk = ["星期日", "星期一", "星期二", "星期三", "星期四", "星期五", "星期六"][d.getDay()];
    return { hm, dateStr: `${toZh(d.getMonth() + 1)}月${toZh(d.getDate())}日  ${wk}` };
  }
  const dateStr = d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    weekday: "short",
  });
  return { hm, dateStr };
}

function showToast(msg: string): void {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  if (toastTimer) window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("show"), 2200);
}

function toggleLang(): void {
  lang = lang === "zh" ? "en" : "zh";
  localStorage.setItem(STORAGE_LANG_KEY, lang);
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  render();
}

function newThread(): void {
  stopStreaming();
  const existingEmpty = threads.find((t) => t.messages.length === 0);
  if (existingEmpty) {
    activeThreadId = existingEmpty.id;
  } else {
    const t = createEmptyThread();
    threads.unshift(t);
    activeThreadId = t.id;
  }
  attachments = [];
  drawerOpen = false;
  saveThreads();
  render();
  focusComposer();
}

function selectThread(id: string): void {
  if (id === activeThreadId) {
    drawerOpen = false;
    render();
    return;
  }
  stopStreaming();
  activeThreadId = id;
  drawerOpen = false;
  saveThreads();
  render();
}

function deleteThread(id: string): void {
  if (threads.length <= 1) {
    threads = [createEmptyThread()];
    activeThreadId = threads[0].id;
  } else {
    threads = threads.filter((t) => t.id !== id);
    if (activeThreadId === id) activeThreadId = threads[0].id;
  }
  saveThreads();
  render();
}

function renameThread(id: string): void {
  const t = threads.find((x) => x.id === id);
  if (!t) return;
  const next = window.prompt(COPY[lang].renamePrompt, t.title)?.trim();
  if (!next) return;
  t.title = next;
  saveThreads();
  render();
}

function exportThreadMarkdown(id: string): void {
  const t = threads.find((x) => x.id === id);
  if (!t) return;
  const md = [
    `# ${t.title}`,
    "",
    ...t.messages.map((m) =>
      m.role === "user" ? `## User\n\n${m.content}\n` : `## Stoa\n\n${m.content}\n`,
    ),
  ].join("\n");
  downloadBlob(`${t.title.replace(/[^\w\u4e00-\u9fa5-]+/g, "_") || "stoa-chat"}.md`, md, "text/markdown");
}

function downloadBlob(filename: string, content: string, mime: string): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function stopStreaming(): void {
  if (activeAbort) {
    activeAbort.abort();
    activeAbort = null;
  }
  isStreaming = false;
}

function focusComposer(): void {
  window.requestAnimationFrame(() => {
    const ta = document.getElementById("composer-ta") as HTMLTextAreaElement | null;
    ta?.focus();
  });
}

function autoResizeTextarea(ta: HTMLTextAreaElement): void {
  ta.style.height = "auto";
  ta.style.height = `${Math.min(ta.scrollHeight, 190)}px`;
}

async function handleFiles(fileList: FileList | File[]): Promise<void> {
  const files = Array.from(fileList).slice(0, 6);
  for (const file of files) {
    if (file.type.startsWith("image/")) {
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.readAsDataURL(file);
      });
      attachments.push({
        id: uid(),
        name: file.name || "pasted-image.png",
        kind: "image",
        dataUrl,
        size: file.size,
      });
    } else if (file.size <= 300_000) {
      const textContent = await file.text().catch(() => "");
      if (textContent) {
        attachments.push({
          id: uid(),
          name: file.name,
          kind: "text",
          textContent: textContent.slice(0, 40_000),
          size: file.size,
        });
      }
    }
  }
  render();
}

async function sendPrompt(overrideText?: string): Promise<void> {
  if (isStreaming) return;
  const text = (overrideText ?? draft).trim();
  if (!text && attachments.length === 0) return;

  const thread = getActiveThread();
  if (thread.messages.length === 0 && text) {
    thread.title = text.replace(/\s+/g, " ").slice(0, 36);
  }

  thread.messages.push({
    id: uid(),
    role: "user",
    content: text,
    attachments: attachments.length > 0 ? [...attachments] : undefined,
    createdAt: Date.now(),
  });

  const configured = isWebConfigured(settings);
  const endpointInfo = getActiveEndpointLabel(settings, lang);
  const assistantMsg: WebMessage = {
    id: uid(),
    role: "assistant",
    content: "",
    reasoning: "",
    model: configured ? endpointInfo.label : lang === "zh" ? "预览模式" : "Preview",
    isPreview: !configured,
    createdAt: Date.now(),
  };
  thread.messages.push(assistantMsg);
  thread.updatedAt = Date.now();

  if (overrideText === undefined) draft = "";
  attachments = [];
  modelMenuOpen = false;
  isStreaming = true;
  activeAbort = new AbortController();
  saveThreads();
  render();
  scrollToBottom();

  let rafScheduled = false;
  const scheduleStreamPaint = () => {
    if (rafScheduled) return;
    rafScheduled = true;
    window.requestAnimationFrame(() => {
      rafScheduled = false;
      updateStreamingMessageDom(assistantMsg);
    });
  };

  try {
    if (configured) {
      await streamWebCompletion(thread, settings, activeAbort.signal, {
        onReasoning: (c) => {
          assistantMsg.reasoning = (assistantMsg.reasoning ?? "") + c;
          scheduleStreamPaint();
        },
        onDelta: (c) => {
          assistantMsg.content += c;
          scheduleStreamPaint();
        },
        onDone: () => undefined,
      });
    } else {
      await streamPreviewDemo(text, lang, activeAbort.signal, {
        onReasoning: (c) => {
          assistantMsg.reasoning = (assistantMsg.reasoning ?? "") + c;
          scheduleStreamPaint();
        },
        onDelta: (c) => {
          assistantMsg.content += c;
          scheduleStreamPaint();
        },
        onDone: () => undefined,
      });
    }
  } catch (err) {
    if (!(err instanceof DOMException && err.name === "AbortError")) {
      assistantMsg.error = err instanceof Error ? err.message : String(err);
    }
  } finally {
    isStreaming = false;
    activeAbort = null;
    thread.updatedAt = Date.now();
    saveThreads();
    render();
    scrollToBottom();
  }
}

async function regenerateLast(): Promise<void> {
  if (isStreaming) return;
  const thread = getActiveThread();
  const revIdx = [...thread.messages].reverse().findIndex((m) => m.role === "assistant");
  if (revIdx === -1) return;
  const idx = thread.messages.length - 1 - revIdx;
  const prevUser = thread.messages.slice(0, idx).reverse().find((m) => m.role === "user");
  if (!prevUser) return;
  thread.messages = thread.messages.slice(0, idx);

  const configured = isWebConfigured(settings);
  const endpointInfo = getActiveEndpointLabel(settings, lang);
  const assistantMsg: WebMessage = {
    id: uid(),
    role: "assistant",
    content: "",
    reasoning: "",
    model: configured ? endpointInfo.label : lang === "zh" ? "预览模式" : "Preview",
    isPreview: !configured,
    createdAt: Date.now(),
  };
  thread.messages.push(assistantMsg);
  isStreaming = true;
  activeAbort = new AbortController();
  render();

  let rafScheduled = false;
  const scheduleStreamPaint = () => {
    if (rafScheduled) return;
    rafScheduled = true;
    window.requestAnimationFrame(() => {
      rafScheduled = false;
      updateStreamingMessageDom(assistantMsg);
    });
  };
  try {
    if (configured) {
      await streamWebCompletion(thread, settings, activeAbort.signal, {
        onReasoning: (c) => {
          assistantMsg.reasoning = (assistantMsg.reasoning ?? "") + c;
          scheduleStreamPaint();
        },
        onDelta: (c) => {
          assistantMsg.content += c;
          scheduleStreamPaint();
        },
        onDone: () => undefined,
      });
    } else {
      await streamPreviewDemo(prevUser.content, lang, activeAbort.signal, {
        onReasoning: (c) => {
          assistantMsg.reasoning = (assistantMsg.reasoning ?? "") + c;
          scheduleStreamPaint();
        },
        onDelta: (c) => {
          assistantMsg.content += c;
          scheduleStreamPaint();
        },
        onDone: () => undefined,
      });
    }
  } catch (err) {
    if (!(err instanceof DOMException && err.name === "AbortError")) {
      assistantMsg.error = err instanceof Error ? err.message : String(err);
    }
  } finally {
    isStreaming = false;
    activeAbort = null;
    saveThreads();
    render();
  }
}

function updateStreamingMessageDom(msg: WebMessage): void {
  const container = document.getElementById(`msg-body-${msg.id}`);
  if (!container) return;
  container.innerHTML = renderAssistantInnerHtml(msg, true);
  scrollToBottom(true);
}

function scrollToBottom(onlyIfNearBottom = false): void {
  const scroller = document.getElementById("wb-scroll");
  if (!scroller) return;
  if (onlyIfNearBottom) {
    const dist = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    if (dist > 140) return;
  }
  scroller.scrollTop = scroller.scrollHeight;
}

function groupNonEmptyThreads(): Array<{ label: string; items: WebThread[] }> {
  const dict = COPY[lang];
  const nonEmpty = threads.filter((t) => t.messages.length > 0);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86_400_000;
  const sorted = [...nonEmpty].sort((a, b) => b.updatedAt - a.updatedAt);
  const today: WebThread[] = [];
  const yesterday: WebThread[] = [];
  const earlier: WebThread[] = [];
  for (const t of sorted) {
    if (t.updatedAt >= startToday) today.push(t);
    else if (t.updatedAt >= startYesterday) yesterday.push(t);
    else earlier.push(t);
  }
  const out: Array<{ label: string; items: WebThread[] }> = [];
  if (today.length) out.push({ label: dict.groupToday, items: today });
  if (yesterday.length) out.push({ label: dict.groupYesterday, items: yesterday });
  if (earlier.length) out.push({ label: dict.groupEarlier, items: earlier });
  return out;
}

function getCmdEntries(): CmdEntry[] {
  const dict = COPY[lang];
  const q = cmdQuery.trim().toLowerCase();
  const entries: CmdEntry[] = [];
  const actionList: CmdEntry[] = [
    { kind: "action", id: "new-chat", label: dict.cmdNewChat, meta: "⌘N" },
    { kind: "action", id: "open-settings-cloud", label: dict.cmdOpenSettings, meta: "⌘," },
    { kind: "action", id: "open-settings-relay", label: dict.cmdPairRelay, meta: "5G" },
    { kind: "action", id: "cycle-atmo", label: dict.cmdCycleAtmo, meta: "" },
    { kind: "action", id: "toggle-lang", label: dict.cmdToggleLang, meta: "" },
    { kind: "link", id: "download", label: dict.cmdDownload, meta: "/download", href: "/download" },
  ];
  for (const a of actionList) {
    if (!q || a.label.toLowerCase().includes(q) || a.meta.toLowerCase().includes(q)) entries.push(a);
  }
  const matchedThreads = threads
    .filter(
      (t) =>
        t.messages.length > 0 &&
        (!q ||
          t.title.toLowerCase().includes(q) ||
          t.messages.some((m) => m.content.toLowerCase().includes(q))),
    )
    .slice(0, 10);
  for (const t of matchedThreads) {
    entries.push({ kind: "thread", id: t.id, label: t.title, meta: String(t.messages.length) });
  }
  return entries;
}

function executeCmdEntry(entry: CmdEntry): void {
  cmdOpen = false;
  cmdQuery = "";
  cmdActiveIdx = 0;
  if (entry.kind === "link" && entry.href) {
    window.location.assign(entry.href);
    return;
  }
  if (entry.kind === "thread") {
    selectThread(entry.id);
    return;
  }
  runAction(entry.id);
}

function renderAssistantInnerHtml(msg: WebMessage, live: boolean): string {
  const dict = COPY[lang];
  const parts: string[] = [];
  if (msg.reasoning) {
    parts.push(
      `<details class="thinking-box"${live && !msg.content ? " open" : ""}><summary>${
        live && !msg.content ? escapeHtml(dict.thinkingLive) : escapeHtml(dict.thinking)
      }</summary><div class="thinking-content">${escapeHtml(msg.reasoning)}</div></details>`,
    );
  }
  if (msg.error) {
    parts.push(`<div class="msg-error">${escapeHtml(msg.error)}</div>`);
  } else if (msg.content) {
    const rendered = renderMarkdown(msg.content, dict.copy);
    parts.push(live ? `${rendered}<span class="stream-caret" aria-hidden="true"></span>` : rendered);
  } else if (live) {
    parts.push(`<span class="stream-caret" aria-hidden="true"></span>`);
  }
  if (msg.isPreview && !live && !msg.error) {
    parts.push(
      `<div class="preview-cta-row"><button type="button" class="btn-ink-sm" data-action="open-settings-cloud">${escapeHtml(
        dict.previewBtnKey,
      )}</button><a class="btn-quiet-sm" href="/download">${escapeHtml(dict.previewBtnApp)}</a></div>`,
    );
  }
  return parts.join("");
}

function renderModelPopoverHtml(): string {
  const dict = COPY[lang];
  const rows: string[] = [];

  rows.push(`<div class="pop-section">${escapeHtml(dict.popCloudHeader)}</div>`);
  let hasAnyKey = false;
  for (const p of WEB_PROVIDERS) {
    const key = (settings.keys[p.id] ?? "").trim();
    const isCustomReady = p.id === "custom" && Boolean(settings.customBaseUrl.trim());
    if (!key && !isCustomReady) continue;
    hasAnyKey = true;
    const modelList =
      p.id === "custom" ? [settings.customModel.trim() || "custom-model"] : p.models;
    for (const m of modelList) {
      const selected =
        settings.mode === "cloud" &&
        settings.providerId === p.id &&
        (p.id === "custom" ? true : settings.model === m);
      const shortName = m.includes("/") ? m.split("/").pop() ?? m : m;
      rows.push(
        `<button type="button" class="pop-item${
          selected ? " selected" : ""
        }" data-select-model="${p.id}" data-model-name="${escapeHtml(m)}"><span class="pop-item-left"><span class="status-dot ${
          selected ? "ready" : "preview"
        }"></span><span class="pop-item-name">${escapeHtml(shortName)}</span></span><span class="pop-badge">${escapeHtml(
          p.label,
        )}</span></button>`,
      );
    }
  }
  rows.push(
    `<button type="button" class="pop-item" data-action="open-settings-cloud"><span class="pop-item-left">${
      !hasAnyKey ? `<span class="status-dot preview"></span>` : ""
    }<span class="pop-item-name" style="color:${
      hasAnyKey ? "var(--fg-muted)" : "var(--fg)"
    }">${escapeHtml(dict.popConfigure)}</span></span>${!hasAnyKey ? `<span class="pop-badge">BYOK</span>` : ""}</button>`,
  );

  rows.push(`<div class="pop-sep"></div>`);
  rows.push(`<div class="pop-section">${escapeHtml(dict.popRelayHeader)}</div>`);
  if (settings.relayUrl.trim()) {
    const selected = settings.mode === "relay";
    rows.push(
      `<button type="button" class="pop-item${
        selected ? " selected" : ""
      }" data-action="activate-relay"><span class="pop-item-left"><span class="status-dot ${
        selected ? "live" : "preview"
      }"></span><span class="pop-item-name">${escapeHtml(
        settings.relayName.trim() || settings.relayUrl.trim(),
      )}</span></span><span class="pop-badge">5G Relay</span></button>`,
    );
  }
  rows.push(
    `<button type="button" class="pop-item" data-action="open-settings-relay"><span class="pop-item-left"><span class="pop-item-name" style="color:var(--fg-muted)">${escapeHtml(
      dict.popPairDesktop,
    )}</span></span></button>`,
  );

  rows.push(`<div class="pop-sep"></div>`);
  rows.push(
    `<a class="pop-native-link" href="/download"><span>${escapeHtml(dict.popNativeApp)}</span></a>`,
  );

  return `<div class="model-popover${modelMenuOpen ? " open" : ""}" id="model-popover">${rows.join("")}</div>`;
}

function renderComposerHtml(): string {
  const dict = COPY[lang];
  const ep = getActiveEndpointLabel(settings, lang);
  const canSend = Boolean(draft.trim() || attachments.length > 0);
  const chipsHtml =
    attachments.length > 0
      ? `<div class="composer-chips">${attachments
          .map(
            (a) =>
              `<span class="composer-chip">${
                a.kind === "image" && a.dataUrl ? `<img src="${escapeHtml(a.dataUrl)}" alt="" />` : ""
              }<span>${escapeHtml(a.name)}</span><button type="button" data-remove-att="${a.id}" aria-label="Remove">×</button></span>`,
          )
          .join("")}</div>`
      : "";

  return `<div class="composer-card" id="composer-card">
    ${renderModelPopoverHtml()}
    ${chipsHtml}
    <textarea id="composer-ta" class="composer-textarea" rows="1" placeholder="${escapeHtml(
      dict.placeholder,
    )}">${escapeHtml(draft)}</textarea>
    <input id="file-picker" type="file" multiple accept="image/*,.txt,.md,.json,.ts,.tsx,.js,.py,.rs,.go,.css,.html,.csv,.log" hidden />
    <div class="composer-bar">
      <div class="composer-bar-left">
        <button type="button" class="composer-plus" data-action="attach" title="${escapeHtml(
          dict.attachTooltip,
        )}" aria-label="${escapeHtml(dict.attachTooltip)}">${ICONS.plus}</button>
        <button type="button" class="model-pill${
          modelMenuOpen ? " open" : ""
        }" data-action="toggle-model-menu" aria-expanded="${modelMenuOpen}">
          <span class="status-dot ${ep.tone}"></span>
          <span class="model-pill-text">${escapeHtml(ep.label)}</span>
          ${ICONS.chevronDown}
        </button>
      </div>
      <button type="button" class="composer-send${
        isStreaming ? " streaming" : canSend ? " ready" : ""
      }" data-action="${isStreaming ? "stop" : "send"}" aria-label="${
        isStreaming ? "Stop" : "Send"
      }">${isStreaming ? ICONS.stop : ICONS.arrowUp}</button>
    </div>
  </div>`;
}

function renderDrawerHtml(): string {
  const dict = COPY[lang];
  const grouped = groupNonEmptyThreads();
  const listHtml =
    grouped.length === 0
      ? `<div class="sb-empty">${escapeHtml(dict.emptySidebar)}</div>`
      : grouped
          .map(
            (g) =>
              `<div class="sb-group-label">${escapeHtml(g.label)}</div>` +
              g.items
                .map(
                  (t) =>
                    `<div class="sb-thread-row${
                      t.id === activeThreadId ? " active" : ""
                    }" data-select-thread="${t.id}">
                      <span class="sb-thread-title">${escapeHtml(t.title)}</span>
                      <span class="sb-thread-tools">
                        <button type="button" class="sb-mini-btn" data-export-thread="${t.id}" title="${escapeHtml(
                          dict.exportMd,
                        )}">${ICONS.download}</button>
                        <button type="button" class="sb-mini-btn" data-delete-thread="${t.id}" title="Delete">${
                          ICONS.trash
                        }</button>
                      </span>
                    </div>`,
                )
                .join(""),
          )
          .join("");

  return `
    <div class="drawer-backdrop${drawerOpen ? " open" : ""}" data-action="close-drawer"></div>
    <aside class="threads-drawer${drawerOpen ? " open" : ""}" aria-label="Conversations Drawer">
      <div class="drawer-head">
        <span class="drawer-brand"><img src="/download/logo.png" alt="Stoa" width="20" height="20" /><span>STOA</span></span>
        <button type="button" class="tb-icon-btn" data-action="close-drawer" aria-label="Close">${ICONS.close}</button>
      </div>
      <div class="drawer-actions">
        <button type="button" class="sb-action-btn" data-action="new-chat">
          <span class="sb-action-left">${ICONS.newChat}<span>${escapeHtml(dict.newChat)}</span></span>
          <span class="sb-kbd">⌘N</span>
        </button>
        <button type="button" class="sb-action-btn" data-action="open-cmd">
          <span class="sb-action-left">${ICONS.search}<span>${escapeHtml(dict.search)}</span></span>
          <span class="sb-kbd">⌘K</span>
        </button>
      </div>
      <nav class="drawer-list" aria-label="Conversations">${listHtml}</nav>
      <div class="drawer-foot">
        <button type="button" class="sb-action-btn" data-action="open-settings-cloud">
          <span class="sb-action-left">${ICONS.settings}<span>${escapeHtml(dict.settings)}</span></span>
          <span class="sb-kbd">⌘,</span>
        </button>
      </div>
    </aside>`;
}

function renderSettingsModalHtml(): string {
  if (!settingsOpen) return "";
  const dict = COPY[lang];
  const preset = getProviderPreset(settings.providerId);
  const currentKey = settings.keys[settings.providerId] ?? "";

  let tabBody = "";
  if (settingsTab === "cloud") {
    const providerPills = WEB_PROVIDERS.map(
      (p) =>
        `<button type="button" class="provider-pill${
          settings.providerId === p.id ? " active" : ""
        }" data-settings-provider="${p.id}">${escapeHtml(p.label)}</button>`,
    ).join("");

    const modelSelector =
      settings.providerId === "custom"
        ? `<div>
            <label class="field-label">${escapeHtml(dict.customBaseLabel)}</label>
            <input id="set-custom-url" class="field-input field-mono" type="url" placeholder="https://api.example.com/v1" value="${escapeHtml(
              settings.customBaseUrl,
            )}" />
          </div>
          <div>
            <label class="field-label">${escapeHtml(dict.customModelLabel)}</label>
            <input id="set-custom-model" class="field-input field-mono" type="text" placeholder="gpt-4o" value="${escapeHtml(
              settings.customModel,
            )}" />
          </div>`
        : `<div>
            <label class="field-label">${escapeHtml(dict.modelLabel)}</label>
            <select id="set-model-select" class="field-select field-mono">
              ${preset.models
                .map(
                  (m) =>
                    `<option value="${escapeHtml(m)}"${
                      settings.model === m ? " selected" : ""
                    }>${escapeHtml(m)}</option>`,
                )
                .join("")}
            </select>
          </div>`;

    tabBody = `
      <div>
        <span class="field-label">${escapeHtml(dict.providerLabel)}</span>
        <div class="provider-pills">${providerPills}</div>
        <p class="field-help">${escapeHtml(
          lang === "zh" ? preset.corsNoteZh ?? "" : preset.corsNoteEn ?? "",
        )}</p>
      </div>
      ${
        preset.supportsOAuth
          ? `<div class="row-actions">
              <button type="button" class="btn-ink-sm" data-action="openrouter-oauth">${escapeHtml(
                dict.orOAuthBtn,
              )}</button>
            </div>`
          : ""
      }
      <div>
        <label class="field-label">${escapeHtml(dict.apiKeyLabel)}</label>
        <input id="set-api-key" class="field-input field-mono" type="password" autocomplete="off" placeholder="${escapeHtml(
          preset.keyPlaceholder,
        )}" value="${escapeHtml(currentKey)}" />
      </div>
      ${modelSelector}
      <div class="privacy-box">${escapeHtml(dict.privacyNote)}</div>
      <div class="row-actions">
        <button type="button" class="btn-ink-sm" data-action="save-cloud">${escapeHtml(
          dict.saveBtn,
        )}</button>
      </div>`;
  } else if (settingsTab === "relay") {
    tabBody = `
      <div class="privacy-box">${escapeHtml(dict.relayGuide)}</div>
      <div>
        <label class="field-label">${escapeHtml(dict.relayPasteLabel)}</label>
        <input id="set-pair-paste" class="field-input field-mono" type="text" placeholder="${escapeHtml(
          dict.relayPastePlaceholder,
        )}" />
      </div>
      <div>
        <label class="field-label">${escapeHtml(dict.relayUrlLabel)}</label>
        <input id="set-relay-url" class="field-input field-mono" type="url" placeholder="https://your-relay.workers.dev/room/..." value="${escapeHtml(
          settings.relayUrl,
        )}" />
      </div>
      <div>
        <label class="field-label">${escapeHtml(dict.relayTokenLabel)}</label>
        <input id="set-relay-token" class="field-input field-mono" type="password" value="${escapeHtml(
          settings.relayToken,
        )}" />
      </div>
      <div>
        <label class="field-label">${escapeHtml(dict.relayNameLabel)}</label>
        <input id="set-relay-name" class="field-input" type="text" placeholder="MacBook Pro" value="${escapeHtml(
          settings.relayName,
        )}" />
      </div>
      <div class="row-actions">
        <button type="button" class="btn-ink-sm" data-action="save-relay">${escapeHtml(
          dict.relayConnectBtn,
        )}</button>
        ${
          settings.mode === "relay"
            ? `<button type="button" class="btn-quiet-sm" data-action="disconnect-relay">${escapeHtml(
                dict.relayDisconnectBtn,
              )}</button>`
            : ""
        }
      </div>`;
  } else {
    tabBody = `
      <div>
        <label class="field-label">${escapeHtml(dict.sysPromptLabel)}</label>
        <textarea id="set-sys-prompt" class="field-textarea" rows="3" placeholder="You are a concise, precise assistant...">${escapeHtml(
          settings.systemPrompt,
        )}</textarea>
      </div>
      <div>
        <label class="field-label">${escapeHtml(dict.tempLabel)}: <span id="temp-val">${settings.temperature.toFixed(
          1,
        )}</span></label>
        <input id="set-temp" type="range" min="0" max="1.5" step="0.1" value="${
          settings.temperature
        }" style="width:100%" />
      </div>
      <div class="row-actions">
        <button type="button" class="btn-ink-sm" data-action="save-general">${escapeHtml(
          dict.saveBtn,
        )}</button>
        <button type="button" class="btn-quiet-sm" data-action="export-all">${escapeHtml(
          dict.exportAllBtn,
        )}</button>
        <button type="button" class="btn-quiet-sm" style="color:var(--danger)" data-action="clear-all">${escapeHtml(
          dict.clearAllBtn,
        )}</button>
      </div>`;
  }

  return `<div class="modal-overlay open" data-close-modal="settings">
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(dict.settingsTitle)}">
      <div class="modal-head">
        <h2 class="modal-title">${escapeHtml(dict.settingsTitle)}</h2>
        <button type="button" class="tb-icon-btn" data-action="close-modals" aria-label="Close">${ICONS.close}</button>
      </div>
      <div class="modal-tabs">
        <button type="button" class="modal-tab${settingsTab === "cloud" ? " active" : ""}" data-settings-tab="cloud">${escapeHtml(dict.tabCloud)}</button>
        <button type="button" class="modal-tab${settingsTab === "relay" ? " active" : ""}" data-settings-tab="relay">${escapeHtml(dict.tabRelay)}</button>
        <button type="button" class="modal-tab${settingsTab === "general" ? " active" : ""}" data-settings-tab="general">${escapeHtml(dict.tabGeneral)}</button>
      </div>
      <div class="modal-body">${tabBody}</div>
    </div>
  </div>`;
}

function renderCmdModalHtml(): string {
  if (!cmdOpen) return "";
  const dict = COPY[lang];
  const entries = getCmdEntries();
  if (cmdActiveIdx >= entries.length) cmdActiveIdx = 0;

  let hasActionHeader = false;
  let hasThreadHeader = false;
  const rowsHtml = entries
    .map((entry, idx) => {
      let header = "";
      if (entry.kind !== "thread" && !hasActionHeader) {
        hasActionHeader = true;
        header = `<div class="pop-section">${escapeHtml(dict.cmdActions)}</div>`;
      } else if (entry.kind === "thread" && !hasThreadHeader) {
        hasThreadHeader = true;
        header = `<div class="pop-section">${escapeHtml(dict.cmdThreads)}</div>`;
      }
      const cls = `pop-item${idx === cmdActiveIdx ? " kb-active" : ""}`;
      if (entry.kind === "link" && entry.href) {
        return `${header}<a class="${cls}" href="${entry.href}"><span class="pop-item-name">${escapeHtml(
          entry.label,
        )}</span><span class="pop-badge">${escapeHtml(entry.meta)}</span></a>`;
      }
      return `${header}<button type="button" class="${cls}" data-cmd-idx="${idx}"><span class="pop-item-name">${escapeHtml(
        entry.label,
      )}</span>${entry.meta ? `<span class="sb-kbd">${escapeHtml(entry.meta)}</span>` : ""}</button>`;
    })
    .join("");

  return `<div class="modal-overlay open" data-close-modal="cmd">
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="Command Palette">
      <input id="cmd-input" class="cmd-input" type="text" placeholder="${escapeHtml(
        dict.cmdPlaceholder,
      )}" value="${escapeHtml(cmdQuery)}" autocomplete="off" />
      <div class="cmd-list">${rowsHtml}</div>
      <div class="cmd-foot">
        <span>${escapeHtml(dict.cmdHintNav)}</span>
        <span>${escapeHtml(dict.cmdHintRun)}</span>
        <span>${escapeHtml(dict.cmdHintEsc)}</span>
      </div>
    </div>
  </div>`;
}

function render(): void {
  const app = document.getElementById("app");
  if (!app) return;
  const dict = COPY[lang];
  const thread = getActiveThread();
  const isSanctuary = thread.messages.length === 0;
  sceneHandle?.setSubdued(!isSanctuary);

  const atmoBtnsHtml = ATMOSPHERE_ORDER.map(
    (id) =>
      `<button type="button" class="hud-atmo-btn${
        atmosphere === id ? " active" : ""
      }" data-set-atmo="${id}">${escapeHtml(
        lang === "zh" ? ATMOSPHERES[id].labelZh : ATMOSPHERES[id].labelEn,
      )}</button>`,
  ).join("");

  if (isSanctuary) {
    const { hm, dateStr } = formatClock();
    const nodesHtml = dict.nodes
      .map((n) => {
        if (n.action === "link" && "href" in n) {
          return `<a class="s-node ${n.cls}" href="${n.href}">
            <span class="s-node-line"></span>
            <span class="s-node-dot"></span>
            <span class="s-node-label">${escapeHtml(n.zh)}</span>
            <span class="s-node-en">${escapeHtml(n.en)}</span>
          </a>`;
        }
        const attr =
          n.action === "starter"
            ? `data-starter-idx="${n.idx}"`
            : `data-action="${n.action}"`;
        return `<button type="button" class="s-node ${n.cls}" ${attr}>
          <span class="s-node-line"></span>
          <span class="s-node-dot"></span>
          <span class="s-node-label">${escapeHtml(n.zh)}</span>
          <span class="s-node-en">${escapeHtml(n.en)}</span>
        </button>`;
      })
      .join("");

    app.innerHTML = `
      <div class="sanctuary-tl">
        <span class="vertical-label">${escapeHtml(dict.vertTop)}</span>
        <span class="vertical-sub">${escapeHtml(dict.vertSub)}</span>
      </div>

      <div class="sanctuary-tr">
        <div class="colophon-top">${ICONS.dome}<span>${escapeHtml(dict.colophonTitle)}</span></div>
        <div class="colophon-sub">${escapeHtml(dict.colophonSub)}</div>
      </div>

      <nav class="spatial-nodes" aria-label="Sanctuary Chambers">${nodesHtml}</nav>

      <div class="horizon-motto" aria-hidden="true">
        <div class="horizon-motto-main">${escapeHtml(dict.motto)}</div>
        <div class="horizon-motto-reflect">${escapeHtml(dict.mottoReflect)}</div>
      </div>

      <div class="sanctuary-composer-zone">${renderComposerHtml()}</div>

      <footer class="hud-bottom">
        <div class="hud-left">
          <span class="hud-clock" id="hud-clock">${escapeHtml(hm)}</span>
          <span class="hud-date">${escapeHtml(dateStr)}</span>
          <span class="hud-atmo-group" role="group" aria-label="Atmosphere">${atmoBtnsHtml}</span>
          <button type="button" class="hud-atmo-btn" data-action="toggle-lang">${
            lang === "zh" ? "EN" : "中"
          }</button>
        </div>
        <nav class="hud-right" aria-label="Primary Navigation">
          <button type="button" class="hud-nav-item active" data-action="open-drawer">${escapeHtml(
            dict.navThreads,
          )}</button>
          <button type="button" class="hud-nav-item" data-action="open-cmd">${escapeHtml(
            dict.navSearch,
          )}</button>
          <button type="button" class="hud-nav-item" data-action="open-settings-relay">${escapeHtml(
            dict.navRelay,
          )}</button>
          <a class="hud-nav-item" href="/download">${escapeHtml(dict.navDownload)}</a>
          <button type="button" class="hud-nav-item" data-action="open-settings-cloud">${escapeHtml(
            dict.navSettings,
          )}</button>
        </nav>
      </footer>

      ${renderDrawerHtml()}
      ${renderSettingsModalHtml()}
      ${renderCmdModalHtml()}
    `;
  } else {
    const feedHtml = `<div class="msg-feed">
      ${thread.messages
        .map((m, idx) => {
          if (m.role === "user") {
            const attHtml = m.attachments?.length
              ? `<div class="msg-attachments">${m.attachments
                  .map((a) =>
                    a.kind === "image" && a.dataUrl
                      ? `<img class="msg-att-img" src="${escapeHtml(a.dataUrl)}" alt="${escapeHtml(a.name)}" />`
                      : `<span class="msg-att-file">${escapeHtml(a.name)}</span>`,
                  )
                  .join("")}</div>`
              : "";
            return `<div class="msg-row user">${attHtml}<div class="msg-user-bubble">${escapeHtml(
              m.content,
            )}</div></div>`;
          }
          const isLastStreaming = isStreaming && idx === thread.messages.length - 1;
          return `<div class="msg-row assistant">
            <div class="msg-assistant-card" id="msg-body-${m.id}">${renderAssistantInnerHtml(
              m,
              isLastStreaming,
            )}</div>
            ${
              !isLastStreaming
                ? `<div class="msg-meta-bar">
                    <button type="button" class="msg-action-btn" data-copy-msg="${m.id}">${ICONS.copy}<span>${escapeHtml(
                      dict.copy,
                    )}</span></button>
                    ${
                      idx === thread.messages.length - 1
                        ? `<button type="button" class="msg-action-btn" data-action="regenerate">${ICONS.refresh}<span>${escapeHtml(
                            dict.regenerate,
                          )}</span></button>`
                        : ""
                    }
                    ${m.model ? `<span class="msg-model-tag">${escapeHtml(m.model)}</span>` : ""}
                  </div>`
                : ""
            }
          </div>`;
        })
        .join("")}
    </div>`;

    app.innerHTML = `
      <header class="chat-topbar">
        <div class="chat-tb-left">
          <button type="button" class="tb-icon-btn" data-action="open-drawer" title="Threads (⌘\\)" aria-label="Threads">${ICONS.drawer}</button>
          <button type="button" class="tb-pill-btn" data-action="new-chat">${escapeHtml(
            dict.navSanctuary,
          )}</button>
          <button type="button" class="tb-title-btn" data-rename-thread="${thread.id}" title="${escapeHtml(
            dict.renamePrompt,
          )}">${escapeHtml(thread.title)}</button>
        </div>
        <div class="chat-tb-right">
          <span class="hud-atmo-group">${atmoBtnsHtml}</span>
          <a class="tb-pill-btn" href="/download">${ICONS.download}<span>${escapeHtml(
            dict.getApp,
          )}</span></a>
          <button type="button" class="hud-atmo-btn" data-action="toggle-lang">${
            lang === "zh" ? "EN" : "中"
          }</button>
        </div>
      </header>

      <main class="wb-scroll" id="wb-scroll">${feedHtml}</main>
      <div class="wb-dock"><div class="wb-dock-inner">${renderComposerHtml()}</div></div>

      ${renderDrawerHtml()}
      ${renderSettingsModalHtml()}
      ${renderCmdModalHtml()}
    `;
  }

  bindDynamicElements();
}

function bindDynamicElements(): void {
  const ta = document.getElementById("composer-ta") as HTMLTextAreaElement | null;
  if (ta) {
    autoResizeTextarea(ta);
    ta.addEventListener("input", () => {
      draft = ta.value;
      autoResizeTextarea(ta);
      const sendBtn = document.querySelector(".composer-send");
      if (sendBtn && !isStreaming) {
        sendBtn.classList.toggle("ready", Boolean(draft.trim() || attachments.length > 0));
      }
    });
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        void sendPrompt();
      }
    });
    ta.addEventListener("paste", (e) => {
      const items = e.clipboardData?.files;
      if (items && items.length > 0) {
        e.preventDefault();
        void handleFiles(items);
      }
    });
  }

  const card = document.getElementById("composer-card");
  if (card) {
    card.addEventListener("dragover", (e) => {
      e.preventDefault();
      card.classList.add("drag-over");
    });
    card.addEventListener("dragleave", () => card.classList.remove("drag-over"));
    card.addEventListener("drop", (e) => {
      e.preventDefault();
      card.classList.remove("drag-over");
      if (e.dataTransfer?.files?.length) void handleFiles(e.dataTransfer.files);
    });
  }

  const picker = document.getElementById("file-picker") as HTMLInputElement | null;
  picker?.addEventListener("change", () => {
    if (picker.files?.length) void handleFiles(picker.files);
    picker.value = "";
  });

  const pairPaste = document.getElementById("set-pair-paste") as HTMLInputElement | null;
  pairPaste?.addEventListener("input", () => {
    const parsed = parsePairingLink(pairPaste.value);
    if (!parsed) return;
    const urlEl = document.getElementById("set-relay-url") as HTMLInputElement | null;
    const tokEl = document.getElementById("set-relay-token") as HTMLInputElement | null;
    const nameEl = document.getElementById("set-relay-name") as HTMLInputElement | null;
    if (urlEl) urlEl.value = parsed.url;
    if (tokEl && parsed.token) tokEl.value = parsed.token;
    if (nameEl && parsed.name) nameEl.value = parsed.name;
  });

  const tempRange = document.getElementById("set-temp") as HTMLInputElement | null;
  tempRange?.addEventListener("input", () => {
    const lbl = document.getElementById("temp-val");
    if (lbl) lbl.textContent = Number(tempRange.value).toFixed(1);
  });

  const cmdInput = document.getElementById("cmd-input") as HTMLInputElement | null;
  if (cmdInput) {
    cmdInput.focus();
    cmdInput.setSelectionRange(cmdInput.value.length, cmdInput.value.length);
    cmdInput.addEventListener("input", () => {
      cmdQuery = cmdInput.value;
      cmdActiveIdx = 0;
      render();
    });
    cmdInput.addEventListener("keydown", (e) => {
      const entries = getCmdEntries();
      if (e.key === "ArrowDown" && entries.length > 0) {
        e.preventDefault();
        cmdActiveIdx = (cmdActiveIdx + 1) % entries.length;
        render();
      } else if (e.key === "ArrowUp" && entries.length > 0) {
        e.preventDefault();
        cmdActiveIdx = (cmdActiveIdx - 1 + entries.length) % entries.length;
        render();
      } else if (e.key === "Enter" && entries.length > 0 && !e.isComposing) {
        e.preventDefault();
        const chosen = entries[cmdActiveIdx] ?? entries[0];
        if (chosen) executeCmdEntry(chosen);
      }
    });
  }
}

document.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

  const overlay = target.closest("[data-close-modal]") as HTMLElement | null;
  if (overlay && target === overlay) {
    settingsOpen = false;
    cmdOpen = false;
    render();
    return;
  }

  if (modelMenuOpen && !target.closest("#model-popover") && !target.closest('[data-action="toggle-model-menu"]')) {
    modelMenuOpen = false;
    render();
  }

  const atmoBtn = target.closest("[data-set-atmo]") as HTMLElement | null;
  if (atmoBtn) {
    const next = atmoBtn.getAttribute("data-set-atmo") as AtmosphereId;
    applyAtmosphere(next);
    render();
    return;
  }

  const copyCodeBtn = target.closest("[data-copy-code]") as HTMLElement | null;
  if (copyCodeBtn) {
    const code = copyCodeBtn.getAttribute("data-copy-code") ?? "";
    void navigator.clipboard.writeText(code).then(() => {
      copyCodeBtn.textContent = COPY[lang].copied;
      setTimeout(() => {
        copyCodeBtn.textContent = COPY[lang].copy;
      }, 1500);
    });
    return;
  }

  const copyMsgBtn = target.closest("[data-copy-msg]") as HTMLElement | null;
  if (copyMsgBtn) {
    const id = copyMsgBtn.getAttribute("data-copy-msg");
    const msg = getActiveThread().messages.find((m) => m.id === id);
    if (msg) void navigator.clipboard.writeText(msg.content).then(() => showToast(COPY[lang].copied));
    return;
  }

  const removeAtt = target.closest("[data-remove-att]") as HTMLElement | null;
  if (removeAtt) {
    const id = removeAtt.getAttribute("data-remove-att");
    attachments = attachments.filter((a) => a.id !== id);
    render();
    return;
  }

  const starterBtn = target.closest("[data-starter-idx]") as HTMLElement | null;
  if (starterBtn) {
    const idx = Number(starterBtn.getAttribute("data-starter-idx"));
    const starter = COPY[lang].starters[idx];
    if (starter) void sendPrompt(starter.prompt);
    return;
  }

  const exportThreadBtn = target.closest("[data-export-thread]") as HTMLElement | null;
  if (exportThreadBtn) {
    e.stopPropagation();
    const id = exportThreadBtn.getAttribute("data-export-thread");
    if (id) exportThreadMarkdown(id);
    return;
  }

  const deleteThreadBtn = target.closest("[data-delete-thread]") as HTMLElement | null;
  if (deleteThreadBtn) {
    e.stopPropagation();
    const id = deleteThreadBtn.getAttribute("data-delete-thread");
    if (id) deleteThread(id);
    return;
  }

  const renameBtn = target.closest("[data-rename-thread]") as HTMLElement | null;
  if (renameBtn) {
    const id = renameBtn.getAttribute("data-rename-thread");
    if (id) renameThread(id);
    return;
  }

  const threadRow = target.closest("[data-select-thread]") as HTMLElement | null;
  if (threadRow) {
    const id = threadRow.getAttribute("data-select-thread");
    if (id) selectThread(id);
    return;
  }

  const modelBtn = target.closest("[data-select-model]") as HTMLElement | null;
  if (modelBtn) {
    const prov = modelBtn.getAttribute("data-select-model") as WebProviderId;
    const model = modelBtn.getAttribute("data-model-name") ?? "";
    settings.mode = "cloud";
    settings.providerId = prov;
    if (prov !== "custom" && model) settings.model = model;
    modelMenuOpen = false;
    saveSettings();
    render();
    return;
  }

  const settingsProvBtn = target.closest("[data-settings-provider]") as HTMLElement | null;
  if (settingsProvBtn) {
    const prov = settingsProvBtn.getAttribute("data-settings-provider") as WebProviderId;
    const curKeyEl = document.getElementById("set-api-key") as HTMLInputElement | null;
    if (curKeyEl) settings.keys[settings.providerId] = curKeyEl.value.trim();
    settings.providerId = prov;
    const preset = getProviderPreset(prov);
    if (prov !== "custom" && !preset.models.includes(settings.model)) {
      settings.model = preset.defaultModel;
    }
    render();
    return;
  }

  const settingsTabBtn = target.closest("[data-settings-tab]") as HTMLElement | null;
  if (settingsTabBtn) {
    settingsTab = settingsTabBtn.getAttribute("data-settings-tab") as SettingsTab;
    render();
    return;
  }

  const cmdIdxBtn = target.closest("[data-cmd-idx]") as HTMLElement | null;
  if (cmdIdxBtn) {
    const idx = Number(cmdIdxBtn.getAttribute("data-cmd-idx"));
    const chosen = getCmdEntries()[idx];
    if (chosen) executeCmdEntry(chosen);
    return;
  }

  const actEl = target.closest("[data-action]") as HTMLElement | null;
  if (actEl) {
    const act = actEl.getAttribute("data-action");
    if (act) runAction(act);
  }
});

function runAction(act: string): void {
  switch (act) {
    case "open-drawer":
      drawerOpen = !drawerOpen;
      render();
      break;
    case "close-drawer":
      drawerOpen = false;
      render();
      break;
    case "new-chat":
      newThread();
      break;
    case "open-cmd":
      cmdOpen = true;
      cmdQuery = "";
      cmdActiveIdx = 0;
      drawerOpen = false;
      render();
      break;
    case "open-settings-cloud":
      modelMenuOpen = false;
      drawerOpen = false;
      settingsTab = "cloud";
      settingsOpen = true;
      render();
      break;
    case "open-settings-relay":
      modelMenuOpen = false;
      drawerOpen = false;
      settingsTab = "relay";
      settingsOpen = true;
      render();
      break;
    case "close-modals":
      settingsOpen = false;
      cmdOpen = false;
      render();
      break;
    case "cycle-atmo": {
      const idx = ATMOSPHERE_ORDER.indexOf(atmosphere);
      applyAtmosphere(ATMOSPHERE_ORDER[(idx + 1) % ATMOSPHERE_ORDER.length]);
      render();
      break;
    }
    case "toggle-lang":
      toggleLang();
      break;
    case "toggle-model-menu":
      modelMenuOpen = !modelMenuOpen;
      render();
      break;
    case "attach":
      (document.getElementById("file-picker") as HTMLInputElement | null)?.click();
      break;
    case "send":
      void sendPrompt();
      break;
    case "stop":
      stopStreaming();
      render();
      break;
    case "regenerate":
      void regenerateLast();
      break;
    case "openrouter-oauth":
      void startOpenRouterOAuth();
      break;
    case "activate-relay":
      settings.mode = "relay";
      modelMenuOpen = false;
      saveSettings();
      render();
      break;
    case "save-cloud": {
      const keyEl = document.getElementById("set-api-key") as HTMLInputElement | null;
      if (keyEl) settings.keys[settings.providerId] = keyEl.value.trim();
      if (settings.providerId === "custom") {
        settings.customBaseUrl =
          (document.getElementById("set-custom-url") as HTMLInputElement | null)?.value.trim() ?? "";
        settings.customModel =
          (document.getElementById("set-custom-model") as HTMLInputElement | null)?.value.trim() ?? "";
      } else {
        const sel = document.getElementById("set-model-select") as HTMLSelectElement | null;
        if (sel) settings.model = sel.value;
      }
      settings.mode = "cloud";
      saveSettings();
      settingsOpen = false;
      showToast(COPY[lang].savedToast);
      render();
      break;
    }
    case "save-relay": {
      settings.relayUrl =
        (document.getElementById("set-relay-url") as HTMLInputElement | null)?.value.trim() ?? "";
      settings.relayToken =
        (document.getElementById("set-relay-token") as HTMLInputElement | null)?.value.trim() ?? "";
      settings.relayName =
        (document.getElementById("set-relay-name") as HTMLInputElement | null)?.value.trim() ?? "";
      if (settings.relayUrl) settings.mode = "relay";
      saveSettings();
      settingsOpen = false;
      showToast(COPY[lang].savedToast);
      render();
      break;
    }
    case "disconnect-relay":
      settings.mode = "cloud";
      saveSettings();
      settingsOpen = false;
      showToast(COPY[lang].savedToast);
      render();
      break;
    case "save-general":
      settings.systemPrompt =
        (document.getElementById("set-sys-prompt") as HTMLTextAreaElement | null)?.value ?? "";
      settings.temperature = Number(
        (document.getElementById("set-temp") as HTMLInputElement | null)?.value ?? 0.7,
      );
      saveSettings();
      settingsOpen = false;
      showToast(COPY[lang].savedToast);
      render();
      break;
    case "export-all":
      downloadBlob(
        `stoa-web-threads-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(threads, null, 2),
        "application/json",
      );
      break;
    case "clear-all":
      if (window.confirm(COPY[lang].deleteConfirm)) {
        threads = [createEmptyThread()];
        activeThreadId = threads[0].id;
        saveThreads();
        settingsOpen = false;
        render();
      }
      break;
  }
}

document.addEventListener("keydown", (e) => {
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "k") {
    e.preventDefault();
    cmdOpen = !cmdOpen;
    cmdQuery = "";
    cmdActiveIdx = 0;
    settingsOpen = false;
    render();
    return;
  }
  if (mod && e.key.toLowerCase() === "n") {
    e.preventDefault();
    newThread();
    return;
  }
  if (mod && e.key === "\\") {
    e.preventDefault();
    drawerOpen = !drawerOpen;
    render();
    return;
  }
  if (mod && e.key === ",") {
    e.preventDefault();
    settingsOpen = !settingsOpen;
    cmdOpen = false;
    render();
    return;
  }
  if (e.key === "Escape") {
    if (cmdOpen || settingsOpen || modelMenuOpen || drawerOpen) {
      cmdOpen = false;
      settingsOpen = false;
      modelMenuOpen = false;
      drawerOpen = false;
      render();
    } else if (isStreaming) {
      stopStreaming();
      render();
    }
  }
});

async function boot(): Promise<void> {
  initTheme();
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  document.documentElement.setAttribute("data-stoa-atmo", atmosphere);
  setTheme(ATMOSPHERES[atmosphere].isDark ? "dark" : "light");

  const canvas = document.getElementById("stoa-canvas") as HTMLCanvasElement | null;
  if (canvas) {
    sceneHandle = mountStoaScene(canvas, atmosphere);
  }

  render();

  // Keep HUD clock ticking cleanly every 15s
  window.setInterval(() => {
    const el = document.getElementById("hud-clock");
    if (el) el.textContent = formatClock().hm;
  }, 15_000);

  try {
    const key = await completeOpenRouterOAuthIfPresent();
    if (key) {
      settings.keys.openrouter = key;
      settings.providerId = "openrouter";
      settings.mode = "cloud";
      saveSettings();
      showToast(COPY[lang].oauthSuccess);
      render();
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : "OAuth error");
  }
}

void boot();
