import "@fontsource-variable/ysabeau";
import "@fontsource/newsreader/400-italic.css";
import "ranui/style";
import { getTheme, initTheme, setTheme } from "ranui/theme";
import { escapeHtml, renderMarkdown } from "./web-markdown";
import {
  WEB_PROVIDERS,
  completeOpenRouterOAuthIfPresent,
  getActiveEndpointLabel,
  getProviderPreset,
  isWebConfigured,
  startOpenRouterOAuth,
  streamPreviewDemo,
  streamWebCompletion,
  type WebAttachment,
  type WebMessage,
  type WebProviderId,
  type WebSettings,
  type WebThread,
} from "./web-providers";
import { endWriting, isBeingWritten, runAnswer, writingEnd } from "./web-answer";
import { STORAGE_SETTINGS_KEY, followWebSettings, loadWebSettings, saveWebSettings } from "./web-settings";
import {
  STORAGE_DELETED_KEY,
  STORAGE_THREADS_KEY,
  saveThreads as writeThreads,
  syncThreads,
  type Unsaved,
} from "./web-threads";
import { createToasts } from "./web-toasts";

type Lang = "zh" | "en";
type SettingsTab = "cloud" | "general";

interface CmdEntry {
  kind: "action" | "link" | "thread";
  id: string;
  label: string;
  meta: string;
  href?: string;
}

const STORAGE_ACTIVE_KEY = "stoa.web.activeThread.v1";
const STORAGE_LANG_KEY = "stoa-lang";

const COPY = {
  zh: {
    newChat: "新对话",
    search: "搜索对话",
    settings: "设置",
    getApp: "桌面端应用",
    greetMorning: "上午好，今天想聊点什么",
    greetAfternoon: "下午好，今天想聊点什么",
    greetEvening: "晚上好，今天想聊点什么",
    welcomeSub: "自带云端 API Key，浏览器直连模型厂商，密钥仅保存在本机浏览器。",
    placeholder: "输入问题，或粘贴图片、拖入代码…",
    emptySidebar: "对话记录仅保存在当前浏览器，发一条消息即可开始。",
    statusPreviewTitle: "预览模式",
    statusPreviewSub: "配置 API Key →",
    statusCloudSub: "浏览器直连 · 仅存本地",
    starters: [
      { label: "润色文字", prompt: "帮我把这段技术方案润色得更简洁、有说服力：" },
      { label: "排查代码", prompt: "帮我分析一下 TypeScript 中为什么会出现闭包陈旧状态，并给出最小复现和修复方式。" },
      { label: "解释概念", prompt: "用通俗易懂的例子解释一下 KV Cache 量化和大模型投机解码的工作原理。" },
    ],
    groupToday: "今天",
    groupYesterday: "昨天",
    groupEarlier: "更早",
    untitled: "新对话",
    copy: "复制",
    copied: "已复制",
    regenerate: "重新生成",
    thinking: "思考过程",
    thinkingLive: "思考中…",
    dockNote: "密钥与对话记录仅保存在当前浏览器，直连模型厂商。",
    popCloudHeader: "云端模型 · 浏览器直连",
    popConfigure: "配置 API Key / 更多模型…",
    popNativeApp: "想用本地模型和离线语音？了解桌面端应用 →",
    settingsTitle: "Stoa Web 设置",
    tabCloud: "云端 API (BYOK)",
    tabGeneral: "通用与数据",
    providerLabel: "选择模型服务商",
    apiKeyLabel: "API Key（仅存本机浏览器）",
    keySessionLabel: "仅本次会话保存密钥",
    keySessionHelp: "所有服务商的 API Key 改存 sessionStorage，关闭此标签页后清除，并立即删除 localStorage 中的副本。",
    modelLabel: "模型",
    customBaseLabel: "兼容 OpenAI 的 Base URL",
    customModelLabel: "模型 ID",
    modelHelp: "可以选择下面的模型，也可以输入该服务商的其他模型名称。",
    customIncomplete: "请填写 Base URL 和模型 ID",
    orOAuthBtn: "OpenRouter 一键 OAuth 登录",
    saveBtn: "保存并启用",
    savedToast: "设置已保存",
    privacyNote: "Stoa Web 是纯静态浏览器应用，没有后端代理。你的 API Key 仅存储在当前浏览器（默认 localStorage），请求由浏览器直接发往你选择的服务商。",
    sysPromptLabel: "系统提示词（System Prompt）",
    tempLabel: "采样温度（Temperature，0–2）",
    tempDefault: "由模型决定",
    tempHelp: "留空则由模型决定。Claude 和其他推理模型不使用这个值。",
    exportAllBtn: "导出全部对话 (.json)",
    clearAllBtn: "清空本地对话记录",
    cmdPlaceholder: "搜索对话或执行快捷命令…",
    cmdActions: "快捷操作",
    cmdThreads: "历史对话",
    cmdNewChat: "新建对话",
    cmdOpenSettings: "配置云端 API Key",
    cmdDownload: "桌面端与手机端应用",
    cmdToggleTheme: "切换浅色 / 深色主题",
    cmdToggleLang: "Switch to English",
    cmdHintNav: "↑↓ 移动",
    cmdHintRun: "↵ 执行",
    cmdHintEsc: "Esc 关闭",
    attachTooltip: "上传图片或代码/文本文件",
    previewBtnKey: "配置 API Key",
    previewBtnApp: "了解桌面端应用 →",
    exportMd: "导出 Markdown",
    renamePrompt: "重命名对话：",
    deleteConfirm: "确定清空所有本地浏览器对话吗？",
    deletedOne: "已删除对话",
    deletedAll: "已清空对话",
    undo: "撤销",
    cutOff: "回答不完整，在这里中断了。",
    refused: "模型拒绝继续回答。",
    continueBtn: "继续",
    unsavedAttachments: "浏览器存储空间已满：较早对话里的图片和文件没有保存，关闭此标签页后会丢失。删除一些对话可以腾出空间。",
    unsavedAll: "浏览器存储空间已满：新的改动没有保存，关闭此标签页后会丢失。请导出对话，或删除一些对话。",
    settingsUnsaved: "浏览器存储空间已满，设置没有保存",
    oauthSuccess: "OpenRouter 授权成功，已自动填入 API Key",
  },
  en: {
    newChat: "New chat",
    search: "Search",
    settings: "Settings",
    getApp: "Desktop app",
    greetMorning: "Good morning, ",
    greetAfternoon: "Good afternoon, ",
    greetEvening: "Good evening, ",
    greetItalic: "ready when you are.",
    welcomeSub: "Bring your own cloud API key — requests go straight to your provider and keys stay in your browser.",
    placeholder: "Ask anything, paste an image, or drop code…",
    emptySidebar: "Conversations stay locally in this browser. Send a message to begin.",
    statusPreviewTitle: "Preview Mode",
    statusPreviewSub: "Connect API Key →",
    statusCloudSub: "Direct browser BYOK · stored in browser",
    starters: [
      { label: "Polish writing", prompt: "Polish this technical note to be clearer, tighter, and more concrete:\n\n" },
      { label: "Debug code", prompt: "Explain why stale closures happen in TypeScript reactive UIs and show a minimal fix." },
      { label: "Explain concept", prompt: "Explain how KV cache quantization and speculative decoding speed up local LLM inference." },
    ],
    groupToday: "Today",
    groupYesterday: "Yesterday",
    groupEarlier: "Earlier",
    untitled: "New chat",
    copy: "Copy",
    copied: "Copied",
    regenerate: "Regenerate",
    thinking: "Reasoning",
    thinkingLive: "Thinking…",
    dockNote: "Keys and conversations stay in your browser — requests go directly to your provider.",
    popCloudHeader: "Cloud Models · Direct from Browser",
    popConfigure: "Configure API Key / Providers…",
    popNativeApp: "Want local models and offline voice? See the desktop app →",
    settingsTitle: "Stoa Web Settings",
    tabCloud: "Cloud API (BYOK)",
    tabGeneral: "General & Data",
    providerLabel: "Provider",
    apiKeyLabel: "API Key (stored locally in browser)",
    keySessionLabel: "Keep API keys for this session only",
    keySessionHelp: "Stores every provider key in sessionStorage, cleared when you close this tab, and removes the localStorage copy right away.",
    modelLabel: "Model",
    customBaseLabel: "OpenAI-compatible Base URL",
    customModelLabel: "Model ID",
    modelHelp: "Pick one below, or type the name of any other model this provider has.",
    customIncomplete: "Enter both the base URL and the model ID",
    orOAuthBtn: "Sign in with OpenRouter OAuth",
    saveBtn: "Save & Activate",
    savedToast: "Settings saved",
    privacyNote: "Stoa Web is a pure static browser app with zero proxy backend. Your API keys stay in this browser (localStorage by default) and requests go directly from your browser to the chosen provider.",
    sysPromptLabel: "System Prompt",
    tempLabel: "Temperature (0–2)",
    tempDefault: "Model default",
    tempHelp: "Leave empty to let the model decide. Claude and other reasoning models do not use it.",
    exportAllBtn: "Export all conversations (.json)",
    clearAllBtn: "Clear local conversations",
    cmdPlaceholder: "Search conversations or run a command…",
    cmdActions: "Quick Actions",
    cmdThreads: "Conversations",
    cmdNewChat: "New chat",
    cmdOpenSettings: "Configure Cloud API Key",
    cmdDownload: "Desktop and phone apps",
    cmdToggleTheme: "Toggle Light / Dark Theme",
    cmdToggleLang: "切换到简体中文",
    cmdHintNav: "↑↓ Navigate",
    cmdHintRun: "↵ Run",
    cmdHintEsc: "Esc Close",
    attachTooltip: "Attach image or code/text file",
    previewBtnKey: "Configure API Key",
    previewBtnApp: "See the desktop app →",
    exportMd: "Export Markdown",
    renamePrompt: "Rename conversation:",
    deleteConfirm: "Clear all conversations stored in this browser?",
    deletedOne: "Conversation deleted",
    deletedAll: "Conversations cleared",
    undo: "Undo",
    cutOff: "This answer was cut off.",
    refused: "The model declined to continue.",
    continueBtn: "Continue",
    unsavedAttachments: "This browser's storage is full: images and files in older conversations are not saved and will be gone when you close this tab. Delete some conversations to make room.",
    unsavedAll: "This browser's storage is full: new changes are not saved and will be gone when you close this tab. Export your conversations, or delete some.",
    settingsUnsaved: "This browser's storage is full, so the settings were not saved",
    oauthSuccess: "Signed in with OpenRouter — API key saved",
  },
} as const;

const ICONS = {
  sidebar: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="3"/><path d="M9 3v18"/></svg>`,
  newChat: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>`,
  search: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/></svg>`,
  download: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  moon: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>`,
  sun: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>`,
  plus: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>`,
  chevronDown: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 9 6 6 6-6"/></svg>`,
  chevronRight: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>`,
  arrowUp: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>`,
  stop: `<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></svg>`,
  trash: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg>`,
  close: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>`,
  spark: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z"/></svg>`,
  code: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg>`,
  book: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z"/><path d="M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"/></svg>`,
};

let lang: Lang = loadLang();
let settings: WebSettings = loadWebSettings(localStorage, sessionStorage);
let threads: WebThread[] = syncThreads(localStorage, []);
let activeThreadId: string = loadActiveThreadId();
let draft = "";
let attachments: WebAttachment[] = [];
let sidebarCollapsed = false;
let mobileSidebarOpen = false;
let modelMenuOpen = false;
let settingsOpen = false;
let settingsTab: SettingsTab = "cloud";
let cmdOpen = false;
let cmdQuery = "";
let cmdActiveIdx = 0;
/** The answer being written in the open conversation. */
let live: { msg: WebMessage; abort: AbortController } | null = null;
let unsaved: Unsaved = null;

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function loadLang(): Lang {
  const saved = localStorage.getItem(STORAGE_LANG_KEY);
  if (saved === "zh" || saved === "en") return saved;
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function saveSettings(): boolean {
  try {
    saveWebSettings(settings, localStorage, sessionStorage);
    return true;
  } catch {
    showToast(COPY[lang].settingsUnsaved);
    return false;
  }
}

function saveThreads(change?: { remove?: readonly string[]; restore?: readonly string[] }): void {
  ({ threads, unsaved } = writeThreads(localStorage, threads, { ...change, liveId: live?.msg.id }));
  ensureActiveThread();
  try {
    localStorage.setItem(STORAGE_ACTIVE_KEY, activeThreadId);
  } catch {
    unsaved = "all";
  }
}

/** Saves while an answer is being written, and shows what that brought in from other tabs. */
function saveAndRepaint(): void {
  const before = getActiveThread();
  saveThreads();
  repaintThreads(before);
}

/** Takes over what another tab saved or deleted, without disturbing what is being typed here. */
function followOtherTabs(): void {
  const before = getActiveThread();
  threads = syncThreads(localStorage, threads, live?.msg.id);
  ensureActiveThread();
  repaintThreads(before);
  watchOtherWriter();
}

function repaintThreads(before: WebThread): void {
  const active = getActiveThread();
  if (active.id !== before.id) {
    stopStreaming();
    render();
    return;
  }
  const list = document.querySelector(".sb-threads");
  if (list) list.innerHTML = renderThreadListHtml();
  if (active === before) return;
  const title = document.querySelector(".tb-title-btn");
  if (title) title.textContent = active.title;
  const scroller = document.getElementById("wb-scroll");
  if (scroller && active.messages.length > 0) scroller.innerHTML = renderFeedHtml(active);
}

/** The open conversation as other tabs left it: an empty one when they deleted it. */
function syncActiveThread(): WebThread {
  threads = syncThreads(localStorage, threads, live?.msg.id);
  if (!threads.some((t) => t.id === activeThreadId)) {
    const t = createEmptyThread();
    threads = [t, ...threads];
    activeThreadId = t.id;
  }
  return getActiveThread();
}

function ensureActiveThread(): void {
  if (threads.some((t) => t.id === activeThreadId)) return;
  if (threads.length === 0) threads = [createEmptyThread()];
  activeThreadId = threads[0].id;
}

function createEmptyThread(): WebThread {
  const now = Date.now();
  return { id: uid(), title: COPY[lang].untitled, messages: [], createdAt: now, updatedAt: now };
}

function loadActiveThreadId(): string {
  const saved = localStorage.getItem(STORAGE_ACTIVE_KEY);
  if (saved && threads.some((t) => t.id === saved)) return saved;
  // The one open last time was an empty one, which is not saved.
  threads = [createEmptyThread(), ...threads];
  return threads[0].id;
}

function getActiveThread(): WebThread {
  return threads.find((t) => t.id === activeThreadId) ?? threads[0];
}

function getGreetingHtml(): string {
  const hour = new Date().getHours();
  if (lang === "zh") {
    const d = COPY.zh;
    return escapeHtml(hour < 12 ? d.greetMorning : hour < 18 ? d.greetAfternoon : d.greetEvening);
  }
  const d = COPY.en;
  const pre = hour < 12 ? d.greetMorning : hour < 18 ? d.greetAfternoon : d.greetEvening;
  return `${escapeHtml(pre)}<em>${escapeHtml(d.greetItalic)}</em>`;
}

const showToast = createToasts((toasts) => {
  const el = document.getElementById("toasts");
  if (!el) return;
  el.replaceChildren(
    ...toasts.map((toast) => {
      const row = document.createElement("div");
      row.className = "wb-toast";
      row.textContent = toast.text;
      if (toast.undo) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = COPY[lang].undo;
        btn.addEventListener("click", toast.undo);
        row.append(btn);
      }
      return row;
    }),
  );
});

function isDarkTheme(): boolean {
  const attr = document.documentElement.getAttribute("data-ran-theme");
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

function toggleTheme(): void {
  setTheme(isDarkTheme() ? "light" : "dark");
  render();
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
  mobileSidebarOpen = false;
  saveThreads();
  render();
  focusComposer();
}

function selectThread(id: string): void {
  if (id === activeThreadId) {
    mobileSidebarOpen = false;
    render();
    return;
  }
  stopStreaming();
  activeThreadId = id;
  mobileSidebarOpen = false;
  saveThreads();
  render();
}

function deleteThreads(ids: readonly string[], toast: string): void {
  const removed = threads.filter((t) => ids.includes(t.id));
  const wasActive = activeThreadId;
  if (ids.includes(wasActive)) stopStreaming();
  saveThreads({ remove: ids });
  render();
  showToast(toast, () => {
    threads = [...removed, ...threads];
    if (ids.includes(wasActive) && getActiveThread().messages.length === 0) activeThreadId = wasActive;
    saveThreads({ restore: ids });
    render();
  });
}

function renameThread(id: string): void {
  const title = threads.find((t) => t.id === id)?.title;
  if (title === undefined) return;
  const next = window.prompt(COPY[lang].renamePrompt, title)?.trim();
  if (!next) return;
  threads = threads.map((t) => (t.id === id ? { ...t, title: next, titledAt: Date.now() } : t));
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
  if (!live) return;
  live.abort.abort();
  endWriting(live.msg);
  live = null;
}

let otherWriterTimer: number | undefined;
/** Offers Continue once a tab that was writing the last answer has gone silent. */
function watchOtherWriter(): void {
  window.clearTimeout(otherWriterTimer);
  const last = getActiveThread().messages.at(-1);
  if (!last || last.id === live?.msg.id || !isBeingWritten(last)) return;
  otherWriterTimer = window.setTimeout(() => {
    const scroller = document.getElementById("wb-scroll");
    if (scroller) scroller.innerHTML = renderFeedHtml(getActiveThread());
  }, writingEnd(last) - Date.now() + 100);
}

function focusComposer(): void {
  window.requestAnimationFrame(() => {
    (document.getElementById("composer-ta") as HTMLTextAreaElement | null)?.focus();
  });
}

function autoResizeTextarea(ta: HTMLTextAreaElement): void {
  ta.style.height = "auto";
  ta.style.height = `${Math.min(ta.scrollHeight, 220)}px`;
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
      attachments.push({ id: uid(), name: file.name || "pasted-image.png", kind: "image", dataUrl, size: file.size });
    } else if (file.size <= 300_000) {
      const textContent = await file.text().catch(() => "");
      if (textContent) {
        attachments.push({ id: uid(), name: file.name, kind: "text", textContent: textContent.slice(0, 40_000), size: file.size });
      }
    }
  }
  render();
}

async function sendPrompt(overrideText?: string): Promise<void> {
  if (live) return;
  const text = (overrideText ?? draft).trim();
  if (!text && attachments.length === 0) return;

  const thread = syncActiveThread();
  if (thread.messages.length === 0 && text) thread.title = text.replace(/\s+/g, " ").slice(0, 36);

  thread.messages.push({
    id: uid(),
    role: "user",
    content: text,
    attachments: attachments.length > 0 ? [...attachments] : undefined,
    createdAt: Date.now(),
  });

  const assistantMsg = createAnswer();
  thread.messages.push(assistantMsg);
  thread.updatedAt = Date.now();

  if (overrideText === undefined) draft = "";
  attachments = [];
  modelMenuOpen = false;
  await streamAnswer(thread, assistantMsg, text);
}

function createAnswer(): WebMessage {
  const configured = isWebConfigured(settings);
  return {
    id: uid(),
    role: "assistant",
    content: "",
    reasoning: "",
    model: configured ? getActiveEndpointLabel(settings, lang).label : lang === "zh" ? "预览模式" : "Preview",
    isPreview: !configured,
    createdAt: Date.now(),
  };
}

/** Streams into `msg`, the last message of `thread`: a new answer, or the rest of one that was cut off. */
async function streamAnswer(thread: WebThread, msg: WebMessage, prompt: string): Promise<void> {
  const abort = new AbortController();
  const own = { msg, abort };
  live = own;
  let rafScheduled = false;
  const paint = () => {
    if (rafScheduled) return;
    rafScheduled = true;
    window.requestAnimationFrame(() => {
      rafScheduled = false;
      if (live === own) updateStreamingMessageDom(msg);
    });
  };
  const answered = runAnswer(
    msg,
    abort.signal,
    async (cb) => {
      if (!msg.isPreview) return streamWebCompletion(thread, settings, abort.signal, cb);
      await streamPreviewDemo(prompt, lang, abort.signal, cb);
      return undefined;
    },
    { change: paint, save: saveAndRepaint },
  );
  render();
  scrollToBottom();
  await answered;
  // Stopped, and maybe already answering something else.
  if (live !== own) return;
  live = null;
  render();
  scrollToBottom();
}

async function regenerateLast(): Promise<void> {
  if (live) return;
  const thread = syncActiveThread();
  const old = thread.messages.findLast((m) => m.role === "assistant");
  const prevUser = old && thread.messages.slice(0, thread.messages.indexOf(old)).findLast((m) => m.role === "user");
  if (!old || !prevUser || isBeingWritten(old)) {
    render();
    return;
  }
  const answer = createAnswer();
  thread.messages = [...thread.messages.filter((m) => m !== old), answer];
  thread.replaced = [...(thread.replaced ?? []), old.id];
  thread.updatedAt = Date.now();
  await streamAnswer(thread, answer, prevUser.content);
}

async function continueLast(): Promise<void> {
  if (live) return;
  const thread = syncActiveThread();
  const last = thread.messages.at(-1);
  if (last?.incomplete !== "cut-off" || last.isPreview || isBeingWritten(last)) {
    render();
    return;
  }
  thread.updatedAt = Date.now();
  await streamAnswer(thread, last, "");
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
    { kind: "action", id: "toggle-theme", label: dict.cmdToggleTheme, meta: "" },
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
  if (msg.content) {
    const rendered = renderMarkdown(msg.content, dict.copy);
    parts.push(live ? `${rendered}<span class="stream-caret" aria-hidden="true"></span>` : rendered);
  } else if (live) {
    parts.push(`<span class="stream-caret" aria-hidden="true"></span>`);
  }
  if (msg.error) parts.push(`<div class="msg-error">${escapeHtml(msg.error)}</div>`);
  if (msg.incomplete && !live) {
    const canContinue = msg.incomplete === "cut-off" && !msg.isPreview && getActiveThread().messages.at(-1) === msg;
    parts.push(
      `<div class="cut-note"><span>${escapeHtml(msg.incomplete === "refused" ? dict.refused : dict.cutOff)}</span>${
        canContinue
          ? `<button type="button" class="btn-quiet-sm" data-action="continue">${escapeHtml(dict.continueBtn)}</button>`
          : ""
      }</div>`,
    );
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
    const isCustomReady = Boolean(settings.customBaseUrl.trim() && settings.customModel.trim());
    if (p.id === "custom" ? !isCustomReady : !key) continue;
    hasAnyKey = true;
    const typedModel = settings.providerId === p.id && !p.models.includes(settings.model) ? [settings.model] : [];
    const modelList = p.id === "custom" ? [settings.customModel.trim()] : [...typedModel, ...p.models];
    for (const m of modelList) {
      const selected =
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
        live ? " streaming" : canSend ? " ready" : ""
      }" data-action="${live ? "stop" : "send"}" aria-label="${
        live ? "Stop" : "Send"
      }">${live ? ICONS.stop : ICONS.arrowUp}</button>
    </div>
  </div>`;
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
            <input id="set-custom-model" class="field-input field-mono" type="text" value="${escapeHtml(
              settings.customModel,
            )}" />
          </div>`
        : `<div>
            <label class="field-label" for="set-model">${escapeHtml(dict.modelLabel)}</label>
            <input id="set-model" class="field-input field-mono" type="text" autocomplete="off" spellcheck="false" placeholder="${escapeHtml(
              preset.defaultModel,
            )}" value="${escapeHtml(settings.model)}" />
            <p class="field-help">${escapeHtml(dict.modelHelp)}</p>
            <div class="provider-pills model-pills">
              ${preset.models
                .map(
                  (m) =>
                    `<button type="button" class="provider-pill field-mono" data-fill-model="${escapeHtml(m)}">${escapeHtml(
                      m,
                    )}</button>`,
                )
                .join("")}
            </div>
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
        <label class="check-row"><input id="set-key-session" type="checkbox"${
          settings.keyStorage === "session" ? " checked" : ""
        } /><span>${escapeHtml(dict.keySessionLabel)}</span></label>
        <p class="field-help">${escapeHtml(dict.keySessionHelp)}</p>
      </div>
      ${modelSelector}
      <div class="privacy-box">${escapeHtml(dict.privacyNote)}</div>
      <div class="row-actions">
        <button type="button" class="btn-ink-sm" data-action="save-cloud">${escapeHtml(
          dict.saveBtn,
        )}</button>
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
        <label class="field-label" for="set-temp">${escapeHtml(dict.tempLabel)}</label>
        <input id="set-temp" class="field-input field-mono" type="number" min="0" max="2" step="0.1" placeholder="${escapeHtml(
          dict.tempDefault,
        )}" value="${settings.temperature ?? ""}" />
        <p class="field-help">${escapeHtml(dict.tempHelp)}</p>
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

function renderThreadListHtml(): string {
  const dict = COPY[lang];
  const grouped = groupNonEmptyThreads();
  return grouped.length === 0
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
}

function renderFeedHtml(thread: WebThread): string {
  const dict = COPY[lang];
  return `<div class="msg-feed">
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
        const isLive = live?.msg.id === m.id || isBeingWritten(m);
        return `<div class="msg-row assistant">
          <div class="msg-assistant-body" id="msg-body-${m.id}">${renderAssistantInnerHtml(
            m,
            isLive,
          )}</div>
          ${
            !isLive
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
}

function renderUnsavedHtml(): string {
  if (!unsaved) return "";
  const dict = COPY[lang];
  return `<div class="save-notice" role="alert">${escapeHtml(
    unsaved === "all" ? dict.unsavedAll : dict.unsavedAttachments,
  )}</div>`;
}

function render(): void {
  const app = document.getElementById("app");
  if (!app) return;
  const dict = COPY[lang];
  const thread = getActiveThread();
  watchOtherWriter();
  const isWelcome = thread.messages.length === 0;
  const configured = isWebConfigured(settings);
  const ep = getActiveEndpointLabel(settings, lang);
  const dark = isDarkTheme();

  app.className = `wb-shell${sidebarCollapsed ? " sidebar-collapsed" : ""}${
    mobileSidebarOpen ? " mobile-sidebar-open" : ""
  }`;

  const statusCardTitle = configured ? ep.label : dict.statusPreviewTitle;
  const statusCardSub = configured ? dict.statusCloudSub : dict.statusPreviewSub;

  const starterIcons = [ICONS.spark, ICONS.code, ICONS.book];
  const welcomeHtml = `<div class="welcome-wrap">
    <img class="welcome-mark" src="/favicon.svg" alt="Stoa" width="40" height="40" />
    <h1 class="welcome-h1">${getGreetingHtml()}</h1>
    <p class="welcome-sub">${escapeHtml(dict.welcomeSub)}</p>
    <div class="welcome-composer-slot">${renderComposerHtml()}</div>
    <div class="starter-row">
      ${dict.starters
        .map(
          (s, idx) =>
            `<button type="button" class="starter-chip" data-starter-idx="${idx}">${
              starterIcons[idx] ?? ICONS.spark
            }<span>${escapeHtml(s.label)}</span></button>`,
        )
        .join("")}
    </div>
  </div>`;

  app.innerHTML = `
    <div class="wb-backdrop" data-action="close-mobile-sidebar"></div>
    <aside class="wb-sidebar" aria-label="Sidebar">
      <div class="sb-head">
        <a class="sb-brand" href="/">
          <img src="/favicon.svg" alt="Stoa" width="21" height="21" />
          <span>Stoa</span>
        </a>
        <button type="button" class="tb-icon-btn" data-action="toggle-sidebar" title="Toggle sidebar (⌘\\)" aria-label="Toggle sidebar">${ICONS.sidebar}</button>
      </div>
      <div class="sb-actions">
        <button type="button" class="sb-action-btn" data-action="new-chat">
          <span class="sb-action-left">${ICONS.newChat}<span>${escapeHtml(dict.newChat)}</span></span>
          <span class="sb-kbd">⌘N</span>
        </button>
        <button type="button" class="sb-action-btn" data-action="open-cmd">
          <span class="sb-action-left">${ICONS.search}<span>${escapeHtml(dict.search)}</span></span>
          <span class="sb-kbd">⌘K</span>
        </button>
      </div>
      <nav class="sb-threads" aria-label="Conversations">${renderThreadListHtml()}</nav>
      <div class="sb-foot">
        <button type="button" class="sb-status-card" data-action="open-settings-cloud">
          <span class="sb-status-left">
            <span class="status-dot ${ep.tone}"></span>
            <span class="sb-status-meta">
              <span class="sb-status-title">${escapeHtml(statusCardTitle)}</span>
              <span class="sb-status-sub">${escapeHtml(statusCardSub)}</span>
            </span>
          </span>
          ${ICONS.chevronRight}
        </button>
      </div>
    </aside>

    <div class="wb-main">
      <header class="wb-topbar">
        <div class="tb-left">
          <button type="button" class="tb-icon-btn tb-collapsed-only" data-action="toggle-sidebar" title="Show sidebar (⌘\\)" aria-label="Show sidebar">${ICONS.sidebar}</button>
          <button type="button" class="tb-icon-btn tb-collapsed-only" data-action="new-chat" title="${escapeHtml(
            dict.newChat,
          )} (⌘N)" aria-label="${escapeHtml(dict.newChat)}">${ICONS.newChat}</button>
          ${
            !isWelcome
              ? `<button type="button" class="tb-title-btn" data-rename-thread="${thread.id}" title="${escapeHtml(
                  dict.renamePrompt,
                )}">${escapeHtml(thread.title)}</button>`
              : ""
          }
        </div>
        <div class="tb-right">
          <a class="c-download-link" href="/download">
            ${ICONS.download}
            <span>${escapeHtml(dict.getApp)}</span>
          </a>
          <span class="c-util-sep" aria-hidden="true"></span>
          <button type="button" class="c-lang-btn" data-action="toggle-lang" aria-label="Switch language">${
            lang === "zh" ? "EN" : "中"
          }</button>
          <button type="button" class="tb-icon-btn" data-action="toggle-theme" aria-label="Toggle theme">${
            dark ? ICONS.sun : ICONS.moon
          }</button>
        </div>
      </header>

      ${renderUnsavedHtml()}
      <main class="wb-scroll${isWelcome ? " is-welcome" : ""}" id="wb-scroll">
        ${isWelcome ? welcomeHtml : renderFeedHtml(thread)}
      </main>

      ${
        !isWelcome
          ? `<div class="wb-dock"><div class="wb-dock-inner">${renderComposerHtml()}<div class="dock-note">${escapeHtml(
              dict.dockNote,
            )}</div></div></div>`
          : ""
      }
    </div>
    ${renderSettingsModalHtml()}
    ${renderCmdModalHtml()}
  `;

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
      if (sendBtn && !live) {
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

  const keySession = document.getElementById("set-key-session") as HTMLInputElement | null;
  keySession?.addEventListener("change", () => {
    settings.keyStorage = keySession.checked ? "session" : "local";
    saveSettings();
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
    if (id) deleteThreads([id], COPY[lang].deletedOne);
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
    settings.providerId = prov;
    if (prov !== "custom" && model) settings.model = model;
    modelMenuOpen = false;
    saveSettings();
    render();
    return;
  }

  const fillModelBtn = target.closest("[data-fill-model]") as HTMLElement | null;
  if (fillModelBtn) {
    const input = document.getElementById("set-model") as HTMLInputElement | null;
    if (input) input.value = fillModelBtn.getAttribute("data-fill-model") ?? "";
    return;
  }

  const settingsProvBtn = target.closest("[data-settings-provider]") as HTMLElement | null;
  if (settingsProvBtn) {
    const prov = settingsProvBtn.getAttribute("data-settings-provider") as WebProviderId;
    const curKeyEl = document.getElementById("set-api-key") as HTMLInputElement | null;
    if (curKeyEl) settings.keys[settings.providerId] = curKeyEl.value.trim();
    if (prov !== settings.providerId && prov !== "custom") {
      settings.model = getProviderPreset(prov).defaultModel;
    }
    settings.providerId = prov;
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
    case "toggle-sidebar":
      if (window.innerWidth <= 820) mobileSidebarOpen = !mobileSidebarOpen;
      else sidebarCollapsed = !sidebarCollapsed;
      render();
      break;
    case "close-mobile-sidebar":
      mobileSidebarOpen = false;
      render();
      break;
    case "new-chat":
      newThread();
      break;
    case "open-cmd":
      cmdOpen = true;
      cmdQuery = "";
      cmdActiveIdx = 0;
      render();
      break;
    case "open-settings-cloud":
      modelMenuOpen = false;
      settingsTab = "cloud";
      settingsOpen = true;
      render();
      break;
    case "close-modals":
      settingsOpen = false;
      cmdOpen = false;
      render();
      break;
    case "toggle-theme":
      toggleTheme();
      break;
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
    case "continue":
      void continueLast();
      break;
    case "openrouter-oauth":
      void startOpenRouterOAuth();
      break;
    case "save-cloud": {
      const keyEl = document.getElementById("set-api-key") as HTMLInputElement | null;
      if (keyEl) settings.keys[settings.providerId] = keyEl.value.trim();
      if (settings.providerId === "custom") {
        settings.customBaseUrl =
          (document.getElementById("set-custom-url") as HTMLInputElement | null)?.value.trim() ?? "";
        settings.customModel =
          (document.getElementById("set-custom-model") as HTMLInputElement | null)?.value.trim() ?? "";
        if (Boolean(settings.customBaseUrl) !== Boolean(settings.customModel)) {
          showToast(COPY[lang].customIncomplete);
          break;
        }
      } else {
        const typed = (document.getElementById("set-model") as HTMLInputElement | null)?.value.trim();
        settings.model = typed || getProviderPreset(settings.providerId).defaultModel;
      }
      if (saveSettings()) showToast(COPY[lang].savedToast);
      settingsOpen = false;
      render();
      break;
    }
    case "save-general": {
      settings.systemPrompt =
        (document.getElementById("set-sys-prompt") as HTMLTextAreaElement | null)?.value ?? "";
      const temp = (document.getElementById("set-temp") as HTMLInputElement | null)?.value ?? "";
      settings.temperature = temp === "" ? null : Math.min(2, Math.max(0, Number(temp)));
      if (saveSettings()) showToast(COPY[lang].savedToast);
      settingsOpen = false;
      render();
      break;
    }
    case "export-all":
      downloadBlob(
        `stoa-web-threads-${new Date().toISOString().slice(0, 10)}.json`,
        JSON.stringify(threads, null, 2),
        "application/json",
      );
      break;
    case "clear-all":
      if (window.confirm(COPY[lang].deleteConfirm)) {
        settingsOpen = false;
        syncActiveThread();
        deleteThreads(
          threads.map((t) => t.id),
          COPY[lang].deletedAll,
        );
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
    runAction("toggle-sidebar");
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
    if (cmdOpen || settingsOpen || modelMenuOpen) {
      cmdOpen = false;
      settingsOpen = false;
      modelMenuOpen = false;
      render();
    } else if (live) {
      stopStreaming();
      render();
    }
  }
});

// Another tab changed where keys are kept: follow it, or our next save would undo that,
// putting removed keys back or erasing the ones it just saved.
window.addEventListener("storage", (e) => {
  if (e.key === STORAGE_THREADS_KEY || e.key === STORAGE_DELETED_KEY) {
    followOtherTabs();
    return;
  }
  if (e.key !== STORAGE_SETTINGS_KEY) return;
  const moved = settings.keyStorage;
  settings = followWebSettings(settings, localStorage, sessionStorage);
  // The keys move to where the other tab chose to keep them.
  if (settings.keyStorage !== moved) saveSettings();
  const typing = document.activeElement?.id === "composer-ta";
  render();
  if (typing) focusComposer();
});

// Stopped first: the browser ends the request anyway, which would be saved as a network error.
window.addEventListener("pagehide", () => {
  if (!live) return;
  stopStreaming();
  saveThreads();
  render();
});

async function boot(): Promise<void> {
  initTheme();
  document.documentElement.lang = lang === "zh" ? "zh-CN" : "en";
  render();

  try {
    const key = await completeOpenRouterOAuthIfPresent();
    if (key) {
      settings.keys.openrouter = key;
      settings.providerId = "openrouter";
      if (saveSettings()) showToast(COPY[lang].oauthSuccess);
      render();
    }
  } catch (err) {
    showToast(err instanceof Error ? err.message : "OAuth error");
  }

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (getTheme() === "system") render();
  });
}

void boot();
