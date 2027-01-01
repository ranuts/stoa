import "@fontsource-variable/ysabeau";
import "@fontsource/newsreader/400-italic.css";
import { getTheme, initTheme, setTheme } from "ranui/theme";
import { DOWNLOADS_PUBLIC } from "./content";
import { escapeHtml, renderMarkdown, renderMarkdownBlocks } from "./web-markdown";
import {
  WEB_PROVIDERS,
  completeOpenRouterOAuthIfPresent,
  getActiveEndpointLabel,
  getProviderPreset,
  isValidHttpUrl,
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
import { WEB_COPY as COPY, WEB_ICONS as ICONS, type WebLang as Lang } from "./web-copy";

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
const IS_APPLE_PLATFORM =
  typeof navigator !== "undefined" &&
  /(Mac|iPhone|iPad|iPod)/i.test(navigator.platform || navigator.userAgent);
const MOD_KEY = IS_APPLE_PLATFORM ? "⌘" : "Ctrl+";

let lang: Lang = loadLang();
let settings: WebSettings = loadWebSettings(localStorage, sessionStorage);
let threads: WebThread[] = syncThreads(localStorage, []);
let activeThreadId: string = loadActiveThreadId();
const draftsByThread = new Map<string, string>();
const attachmentsByThread = new Map<string, WebAttachment[]>();
const getDraft = (id = activeThreadId): string => draftsByThread.get(id) ?? "";
const setDraft = (val: string, id = activeThreadId): void => {
  if (val) draftsByThread.set(id, val);
  else draftsByThread.delete(id);
};
const getAttachments = (id = activeThreadId): WebAttachment[] => attachmentsByThread.get(id) ?? [];
const setAttachments = (list: WebAttachment[], id = activeThreadId): void => {
  if (list.length > 0) attachmentsByThread.set(id, list);
  else attachmentsByThread.delete(id);
};
let sidebarCollapsed = false;
let mobileSidebarOpen = false;
let modelMenuOpen = false;
let settingsOpen = false;
let settingsTab: SettingsTab = "cloud";
let cmdOpen = false;
let cmdQuery = "";
let cmdActiveIdx = 0;
let modalReturnFocusSelector: string | null = null;

function captureReturnFocusSelector(): string | null {
  const el = document.activeElement as HTMLElement | null;
  if (!el || el === document.body) return null;
  if (el.id) return `#${CSS.escape(el.id)}`;
  const action = el.getAttribute("data-action");
  if (action) return `[data-action="${CSS.escape(action)}"]`;
  const thread = el.getAttribute("data-thread-id");
  if (thread) return `[data-thread-id="${CSS.escape(thread)}"]`;
  return null;
}

function restoreModalFocus(): void {
  const sel = modalReturnFocusSelector;
  modalReturnFocusSelector = null;
  const target = sel ? (document.querySelector(sel) as HTMLElement | null) : null;
  if (target) {
    target.focus();
  } else {
    focusComposer();
  }
}

function focusModalDialog(): void {
  const card = document.querySelector(".modal-overlay.open .modal-card") as HTMLElement | null;
  if (!card) return;
  const first = card.querySelector<HTMLElement>(
    'input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
  );
  first?.focus();
}
let lastSidebarHtml = "";
/** The answer being written in a conversation (survives switching to view another thread). */
let live: { threadId: string; msg: WebMessage; abort: AbortController } | null = null;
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
  if ((before.messages.length === 0) !== (active.messages.length === 0)) {
    render();
    return;
  }
  const list = document.querySelector(".sb-threads");
  if (list) {
    const nextHtml = renderThreadListHtml();
    if (nextHtml !== lastSidebarHtml) {
      lastSidebarHtml = nextHtml;
      list.innerHTML = nextHtml;
    }
  }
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
  const existingEmpty = threads.find((t) => t.messages.length === 0);
  if (existingEmpty) {
    activeThreadId = existingEmpty.id;
  } else {
    const t = createEmptyThread();
    threads.unshift(t);
    activeThreadId = t.id;
  }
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
  activeThreadId = id;
  mobileSidebarOpen = false;
  saveThreads();
  render();
}

function deleteThreads(ids: readonly string[], toast: string): void {
  const removed = threads.filter((t) => ids.includes(t.id));
  const wasActive = activeThreadId;
  if (live && ids.includes(live.threadId)) stopStreaming();
  for (const id of ids) {
    draftsByThread.delete(id);
    attachmentsByThread.delete(id);
  }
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

const ALLOWED_IMAGE_MIME = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 300_000;
const MAX_TEXT_CHARS = 40_000;
const MAX_FILES_AT_ONCE = 6;

async function handleFiles(fileList: FileList | File[]): Promise<void> {
  const targetThreadId = activeThreadId;
  const remaining = Math.max(0, MAX_FILES_AT_ONCE - getAttachments(targetThreadId).length);
  const all = Array.from(fileList);
  const files = all.slice(0, remaining);
  const skipped = all.slice(remaining).map((f) => f.name);
  const added: WebAttachment[] = [];
  const cut: string[] = [];
  for (const file of files) {
    if (file.type.startsWith("image/")) {
      if (!ALLOWED_IMAGE_MIME.has(file.type.toLowerCase()) || file.size > MAX_IMAGE_BYTES) {
        skipped.push(file.name);
        continue;
      }
      const dataUrl = await new Promise<string>((resolve) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ""));
        reader.onerror = () => resolve("");
        reader.onabort = () => resolve("");
        reader.readAsDataURL(file);
      });
      if (dataUrl) {
        added.push({ id: uid(), name: file.name || "pasted-image.png", kind: "image", dataUrl, size: file.size });
      } else skipped.push(file.name);
    } else if (file.size <= MAX_TEXT_FILE_BYTES) {
      const textContent = await file.text().catch(() => "");
      // Reject binary files containing NUL bytes
      if (textContent && !textContent.includes("\0")) {
        const isCut = textContent.length > MAX_TEXT_CHARS;
        if (isCut) cut.push(file.name);
        added.push({
          id: uid(),
          name: file.name,
          kind: "text",
          textContent: isCut ? `${textContent.slice(0, MAX_TEXT_CHARS)}\n[The rest of this file was left out]` : textContent,
          size: file.size,
        });
      } else skipped.push(file.name);
    } else {
      skipped.push(file.name);
    }
  }
  if (added.length > 0) {
    setAttachments([...getAttachments(targetThreadId), ...added], targetThreadId);
  }
  const notes = [
    skipped.length > 0 ? COPY[lang].filesSkipped.replace("{names}", () => skipped.join(", ")) : "",
    cut.length > 0 ? COPY[lang].filesCut.replace("{names}", () => cut.join(", ")) : "",
  ].filter(Boolean);
  if (notes.length > 0) showToast(notes.join(" · "));
  render();
}

async function sendPrompt(overrideText?: string): Promise<void> {
  if (live) {
    showToast(COPY[lang].streamingWait);
    return;
  }
  const currentDraft = getDraft();
  const currentAttachments = getAttachments();
  const text = (overrideText ?? currentDraft).trim();
  if (!text && currentAttachments.length === 0) return;

  const thread = syncActiveThread();
  if (thread.messages.length === 0 && text) thread.title = text.replace(/\s+/g, " ").slice(0, 36);

  thread.messages.push({
    id: uid(),
    role: "user",
    content: text,
    attachments: currentAttachments.length > 0 ? [...currentAttachments] : undefined,
    createdAt: Date.now(),
  });

  const assistantMsg = createAnswer();
  thread.messages.push(assistantMsg);
  thread.updatedAt = Date.now();

  if (overrideText === undefined) setDraft("", thread.id);
  setAttachments([], thread.id);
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
  const own = { threadId: thread.id, msg, abort };
  live = own;
  let rafScheduled = false;
  const paint = () => {
    if (rafScheduled) return;
    rafScheduled = true;
    window.requestAnimationFrame(() => {
      rafScheduled = false;
      if (live === own && activeThreadId === thread.id) updateStreamingMessageDom(msg);
    });
  };
  const answered = runAnswer(
    msg,
    abort.signal,
    async (cb) => {
      if (!msg.isPreview) return streamWebCompletion(thread, settings, abort.signal, cb);
      await streamPreviewDemo(prompt, lang, abort.signal, cb, MOD_KEY);
      return undefined;
    },
    { change: paint, save: saveAndRepaint },
  );
  renderKeepingInput();
  scrollToBottom();
  await answered;
  // Stopped, and maybe already answering something else.
  if (live !== own) return;
  live = null;
  await compositionEnd();
  // Sent meanwhile: that answer paints itself
  if (live) return;
  const isReadingEnd = isNearBottom();
  renderKeepingInput();
  if (isReadingEnd) scrollToBottom();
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
  const dict = COPY[lang];
  // Incremental DOM update: keep settled Markdown blocks intact to preserve text selection and avoid layout thrashing.
  let thinkEl = container.querySelector(":scope > details.thinking-box") as HTMLDetailsElement | null;
  if (msg.reasoning) {
    if (!thinkEl) {
      thinkEl = document.createElement("details");
      thinkEl.className = "thinking-box";
      if (!msg.content) thinkEl.open = true;
      thinkEl.innerHTML = `<summary></summary><div class="thinking-content"></div>`;
      container.prepend(thinkEl);
    }
    const sum = thinkEl.querySelector("summary");
    if (sum) sum.textContent = !msg.content ? dict.thinkingLive : dict.thinking;
    const body = thinkEl.querySelector(".thinking-content");
    if (body) body.textContent = msg.reasoning;
  }

  let blocksHost = container.querySelector(":scope > .md-stream-blocks") as HTMLElement | null;
  if (!blocksHost) {
    // Replace any initial server/first-render content cleanly once with a dedicated block container
    for (const child of Array.from(container.children)) {
      if (child !== thinkEl) child.remove();
    }
    blocksHost = document.createElement("div");
    blocksHost.className = "md-stream-blocks";
    container.appendChild(blocksHost);
  }

  const htmlBlocks = msg.content ? renderMarkdownBlocks(msg.content, dict.copy) : [];
  const existing = blocksHost.children;
  for (let i = 0; i < htmlBlocks.length; i++) {
    const isTail = i === htmlBlocks.length - 1;
    const nextHtml = isTail ? `${htmlBlocks[i]}<span class="stream-caret" aria-hidden="true"></span>` : htmlBlocks[i];
    const slot = existing[i] as HTMLElement | undefined;
    if (!slot) {
      const wrap = document.createElement("div");
      wrap.className = "md-stream-block";
      wrap.dataset.rendered = nextHtml;
      wrap.innerHTML = nextHtml;
      blocksHost.appendChild(wrap);
    } else if (slot.dataset.rendered !== nextHtml) {
      slot.dataset.rendered = nextHtml;
      slot.innerHTML = nextHtml;
    }
  }
  while (blocksHost.children.length > htmlBlocks.length) {
    blocksHost.lastElementChild?.remove();
  }
  if (htmlBlocks.length === 0) {
    let caret = container.querySelector(":scope > .stream-caret");
    if (!caret) {
      caret = document.createElement("span");
      caret.className = "stream-caret";
      caret.setAttribute("aria-hidden", "true");
      container.appendChild(caret);
    }
  } else {
    container.querySelector(":scope > .stream-caret")?.remove();
  }
  scrollToBottom(true);
}

function isNearBottom(): boolean {
  const scroller = document.getElementById("wb-scroll");
  return !scroller || scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 140;
}

function scrollToBottom(onlyIfNearBottom = false): void {
  const scroller = document.getElementById("wb-scroll");
  if (!scroller) return;
  if (onlyIfNearBottom && !isNearBottom()) return;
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
    { kind: "action", id: "new-chat", label: dict.cmdNewChat, meta: `${MOD_KEY}N` },
    { kind: "action", id: "open-settings-cloud", label: dict.cmdOpenSettings, meta: `${MOD_KEY},` },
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
  const preserveFocusForSettings = entry.kind === "action" && entry.id === "open-settings-cloud";
  if (!preserveFocusForSettings) cmdOpen = false;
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
    const isCustomReady = Boolean(isValidHttpUrl(settings.customBaseUrl.trim()) && settings.customModel.trim());
    if (p.id === "custom" ? !isCustomReady : !key) continue;
    hasAnyKey = true;
    const currentModel = settings.model.trim();
    const typedModel =
      settings.providerId === p.id && currentModel && !p.models.includes(currentModel)
        ? [currentModel]
        : [];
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
  const currentDraft = getDraft();
  const currentAttachments = getAttachments();
  const canSend = Boolean(currentDraft.trim() || currentAttachments.length > 0);
  const chipsHtml =
    currentAttachments.length > 0
      ? `<div class="composer-chips">${currentAttachments
          .map(
            (a) =>
              `<span class="composer-chip">${
                a.kind === "image" && a.dataUrl ? `<img src="${escapeHtml(a.dataUrl)}" alt="" />` : ""
              }<span>${escapeHtml(a.name)}</span><button type="button" data-remove-att="${escapeHtml(a.id)}" aria-label="${escapeHtml(dict.remove)}">×</button></span>`,
          )
          .join("")}</div>`
      : "";

  return `<div class="composer-card" id="composer-card">
    ${renderModelPopoverHtml()}
    ${chipsHtml}
    <textarea id="composer-ta" class="composer-textarea" rows="1" aria-label="${escapeHtml(
      dict.placeholder,
    )}" placeholder="${escapeHtml(
      dict.placeholder,
    )}">${escapeHtml(currentDraft)}</textarea>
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
      }" data-action="${live ? "stop" : "send"}" aria-label="${escapeHtml(
        live ? dict.stop : dict.send,
      )}">${live ? ICONS.stop : ICONS.arrowUp}</button>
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
            <label class="field-label" for="set-custom-url">${escapeHtml(dict.customBaseLabel)}</label>
            <input id="set-custom-url" class="field-input field-mono" type="url" placeholder="https://api.example.com/v1" value="${escapeHtml(
              settings.customBaseUrl,
            )}" />
          </div>
          <div>
            <label class="field-label" for="set-custom-model">${escapeHtml(dict.customModelLabel)}</label>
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
        <label class="field-label" for="set-api-key">${escapeHtml(dict.apiKeyLabel)}</label>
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
        <label class="field-label" for="set-sys-prompt">${escapeHtml(dict.sysPromptLabel)}</label>
        <textarea id="set-sys-prompt" class="field-textarea" rows="3" placeholder="${escapeHtml(
          dict.sysPromptPlaceholder,
        )}">${escapeHtml(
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
      <div>
        <label class="check-row"><input id="set-thinking" type="checkbox"${
          settings.enableThinking ? " checked" : ""
        } /><span>${escapeHtml(lang === "zh" ? "启用深度思考 / 推理过程" : "Enable thinking / reasoning")}</span></label>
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
        <button type="button" class="tb-icon-btn" data-action="close-modals" aria-label="${escapeHtml(dict.close)}">${ICONS.close}</button>
      </div>
      <div class="modal-tabs" role="tablist">
        <button type="button" role="tab" aria-selected="${settingsTab === "cloud"}" class="modal-tab${settingsTab === "cloud" ? " active" : ""}" data-settings-tab="cloud">${escapeHtml(dict.tabCloud)}</button>
        <button type="button" role="tab" aria-selected="${settingsTab === "general"}" class="modal-tab${settingsTab === "general" ? " active" : ""}" data-settings-tab="general">${escapeHtml(dict.tabGeneral)}</button>
      </div>
      <div class="modal-body">${tabBody}</div>
    </div>
  </div>`;
}

function renderCmdRowsHtml(): string {
  const dict = COPY[lang];
  const entries = getCmdEntries();
  if (cmdActiveIdx >= entries.length) cmdActiveIdx = 0;

  let hasActionHeader = false;
  let hasThreadHeader = false;
  return entries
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
}

function updateCmdListDom(): void {
  const listEl = document.querySelector(".cmd-list");
  if (listEl) listEl.innerHTML = renderCmdRowsHtml();
}

function renderCmdModalHtml(): string {
  if (!cmdOpen) return "";
  const dict = COPY[lang];
  const rowsHtml = renderCmdRowsHtml();

  return `<div class="modal-overlay open" data-close-modal="cmd">
    <div class="modal-card" role="dialog" aria-modal="true" aria-label="${escapeHtml(dict.cmdPaletteLabel)}">
      <input id="cmd-input" class="cmd-input" type="text" aria-label="${escapeHtml(
        dict.cmdPaletteLabel,
      )}" placeholder="${escapeHtml(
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
                    }">
                      <button type="button" class="sb-thread-select" data-select-thread="${escapeHtml(t.id)}">
                        <span class="sb-thread-title">${escapeHtml(t.title)}</span>
                      </button>
                      <span class="sb-thread-tools">
                        <button type="button" class="sb-mini-btn" data-export-thread="${escapeHtml(t.id)}" title="${escapeHtml(
                          dict.exportMd,
                        )}" aria-label="${escapeHtml(dict.exportMd)}">${ICONS.download}</button>
                        <button type="button" class="sb-mini-btn" data-delete-thread="${escapeHtml(t.id)}" title="${escapeHtml(
                          dict.delete,
                        )}" aria-label="${escapeHtml(dict.delete)}">${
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
          const bubbleHtml = m.content ? `<div class="msg-user-bubble">${escapeHtml(m.content)}</div>` : "";
          return `<div class="msg-row user">${attHtml}${bubbleHtml}</div>`;
        }
        const isLive = live?.msg.id === m.id || isBeingWritten(m);
        return `<div class="msg-row assistant">
          <div class="msg-assistant-body" id="msg-body-${escapeHtml(m.id)}">${renderAssistantInnerHtml(
            m,
            isLive,
          )}</div>
          ${
            !isLive
              ? `<div class="msg-meta-bar">
                  <button type="button" class="msg-action-btn" data-copy-msg="${escapeHtml(m.id)}">${ICONS.copy}<span>${escapeHtml(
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

/** The field a word is being composed in. One that was replaced never says that it ended. */
let composingIn: Node | null = null;
document.addEventListener("compositionstart", (e) => {
  composingIn = e.target as Node | null;
});
document.addEventListener("compositionend", () => {
  composingIn = null;
});

/** Waits for a word being composed (Chinese, Japanese), which replacing the field would break off. */
async function compositionEnd(): Promise<void> {
  if (!composingIn?.isConnected) return;
  await new Promise<void>((resolve) => {
    // After the field's own input event, so that the draft has the finished word
    document.addEventListener("compositionend", () => window.setTimeout(resolve), { once: true });
  });
}

/** `render` replaces every field, so one the user is typing in gets its text, focus and cursor back. */
function renderKeepingInput(): void {
  if (settingsOpen) captureSettingsFormDrafts();
  const before = document.activeElement;
  const isField = before instanceof HTMLTextAreaElement || before instanceof HTMLInputElement;
  const [start, end] = isField ? [before.selectionStart, before.selectionEnd] : [null, null];
  render();
  if (!isField || !before.id) return;
  const after = document.getElementById(before.id);
  if (!(after instanceof HTMLTextAreaElement || after instanceof HTMLInputElement)) return;
  after.focus({ preventScroll: true });
  // Null for fields such as numbers, which have no cursor to set
  if (start !== null && end !== null) after.setSelectionRange(start, end);
}

let lastRenderedThreadId = "";

function render(): void {
  const app = document.getElementById("app");
  if (!app) return;
  const dict = COPY[lang];
  const thread = getActiveThread();
  const prevScroller = document.getElementById("wb-scroll");
  const savedScrollTop =
    prevScroller && lastRenderedThreadId === thread.id ? prevScroller.scrollTop : null;
  lastRenderedThreadId = thread.id;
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

  const sidebarHidden = window.innerWidth <= 820 ? !mobileSidebarOpen : sidebarCollapsed;

  app.innerHTML = `
    <div class="wb-backdrop" data-action="close-mobile-sidebar"></div>
    <aside class="wb-sidebar" aria-label="${escapeHtml(dict.sidebar)}"${sidebarHidden ? ' aria-hidden="true" inert' : ""}>
      <div class="sb-head">
        <a class="sb-brand" href="/">
          <img src="/favicon.svg" alt="Stoa" width="21" height="21" />
          <span>Stoa</span>
        </a>
        <button type="button" class="tb-icon-btn" data-action="toggle-sidebar" title="${escapeHtml(
          dict.toggleSidebar,
        )} (${MOD_KEY}\\)" aria-label="${escapeHtml(dict.toggleSidebar)}">${ICONS.sidebar}</button>
      </div>
      <div class="sb-actions">
        <button type="button" class="sb-action-btn" data-action="new-chat">
          <span class="sb-action-left">${ICONS.newChat}<span>${escapeHtml(dict.newChat)}</span></span>
          <span class="sb-kbd">${MOD_KEY}N</span>
        </button>
        <button type="button" class="sb-action-btn" data-action="open-cmd">
          <span class="sb-action-left">${ICONS.search}<span>${escapeHtml(dict.search)}</span></span>
          <span class="sb-kbd">${MOD_KEY}K</span>
        </button>
      </div>
      <nav class="sb-threads" aria-label="${escapeHtml(dict.conversations)}">${renderThreadListHtml()}</nav>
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
          <button type="button" class="tb-icon-btn tb-collapsed-only" data-action="toggle-sidebar" title="${escapeHtml(
            dict.showSidebar,
          )} (${MOD_KEY}\\)" aria-label="${escapeHtml(dict.showSidebar)}">${ICONS.sidebar}</button>
          <button type="button" class="tb-icon-btn tb-collapsed-only" data-action="new-chat" title="${escapeHtml(
            dict.newChat,
          )} (${MOD_KEY}N)" aria-label="${escapeHtml(dict.newChat)}">${ICONS.newChat}</button>
          ${
            !isWelcome
              ? `<button type="button" class="tb-title-btn" data-rename-thread="${escapeHtml(thread.id)}" title="${escapeHtml(
                  dict.renamePrompt,
                )}">${escapeHtml(thread.title)}</button>`
              : ""
          }
        </div>
        <div class="tb-right">
          <a class="c-download-link${DOWNLOADS_PUBLIC ? "" : " c-download-link-textonly"}" href="/download" aria-label="${escapeHtml(dict.getApp)}" title="${escapeHtml(dict.getApp)}">
            ${DOWNLOADS_PUBLIC ? ICONS.download : ""}
            <span>${escapeHtml(dict.getApp)}</span>
          </a>
          <span class="c-util-sep" aria-hidden="true"></span>
          <button type="button" class="c-lang-btn" data-action="toggle-lang" aria-label="${escapeHtml(
            dict.switchLang,
          )}">${
            lang === "zh" ? "EN" : "中"
          }</button>
          <button type="button" class="tb-icon-btn" data-action="toggle-theme" aria-label="${escapeHtml(
            dict.toggleTheme,
          )}">${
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
  if (savedScrollTop !== null && !isWelcome) {
    const nextScroller = document.getElementById("wb-scroll");
    if (nextScroller) nextScroller.scrollTop = savedScrollTop;
  }
}

function bindDynamicElements(): void {
  const ta = document.getElementById("composer-ta") as HTMLTextAreaElement | null;
  if (ta) {
    autoResizeTextarea(ta);
    ta.addEventListener("input", () => {
      setDraft(ta.value);
      autoResizeTextarea(ta);
      const sendBtn = document.querySelector(".composer-send");
      if (sendBtn && !live) {
        sendBtn.classList.toggle("ready", Boolean(getDraft().trim() || getAttachments().length > 0));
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
  });

  const cmdInput = document.getElementById("cmd-input") as HTMLInputElement | null;
  if (cmdInput) {
    cmdInput.focus();
    cmdInput.setSelectionRange(cmdInput.value.length, cmdInput.value.length);
    cmdInput.addEventListener("input", () => {
      cmdQuery = cmdInput.value;
      cmdActiveIdx = 0;
      updateCmdListDom();
    });
    cmdInput.addEventListener("keydown", (e) => {
      const entries = getCmdEntries();
      if (e.key === "ArrowDown" && entries.length > 0) {
        e.preventDefault();
        cmdActiveIdx = (cmdActiveIdx + 1) % entries.length;
        updateCmdListDom();
      } else if (e.key === "ArrowUp" && entries.length > 0) {
        e.preventDefault();
        cmdActiveIdx = (cmdActiveIdx - 1 + entries.length) % entries.length;
        updateCmdListDom();
      } else if (e.key === "Enter" && entries.length > 0 && !e.isComposing) {
        e.preventDefault();
        const chosen = entries[cmdActiveIdx] ?? entries[0];
        if (chosen) executeCmdEntry(chosen);
      }
    });
  }
}

function captureSettingsFormDrafts(): void {
  const keyEl = document.getElementById("set-api-key") as HTMLInputElement | null;
  if (keyEl) settings.keys[settings.providerId] = keyEl.value.trim();
  const modelEl = document.getElementById("set-model") as HTMLInputElement | null;
  if (modelEl && settings.providerId !== "custom") {
    settings.model = modelEl.value.trim();
    if (settings.model) {
      settings.providerModels = { ...settings.providerModels, [settings.providerId]: settings.model };
    }
  }
  const customUrlEl = document.getElementById("set-custom-url") as HTMLInputElement | null;
  if (customUrlEl) settings.customBaseUrl = customUrlEl.value.trim();
  const customModelEl = document.getElementById("set-custom-model") as HTMLInputElement | null;
  if (customModelEl) settings.customModel = customModelEl.value.trim();
  const sysPromptEl = document.getElementById("set-sys-prompt") as HTMLTextAreaElement | null;
  if (sysPromptEl) settings.systemPrompt = sysPromptEl.value;
  const tempEl = document.getElementById("set-temp") as HTMLInputElement | null;
  if (tempEl) {
    const raw = tempEl.value.trim();
    const parsed = raw === "" ? NaN : Number(raw);
    settings.temperature = Number.isFinite(parsed) ? Math.min(2, Math.max(0, parsed)) : null;
  }
  const thinkingEl = document.getElementById("set-thinking") as HTMLInputElement | null;
  if (thinkingEl) {
    settings.enableThinking = thinkingEl.checked;
  }
}

function discardUnsavedSettingsIfOpen(): void {
  if (!settingsOpen) return;
  settingsOpen = false;
  settings = loadWebSettings(localStorage, sessionStorage);
}

document.addEventListener("click", (e) => {
  const target = e.target as HTMLElement | null;
  if (!target) return;

  const overlay = target.closest("[data-close-modal]") as HTMLElement | null;
  if (overlay && target === overlay) {
    discardUnsavedSettingsIfOpen();
    cmdOpen = false;
    render();
    restoreModalFocus();
    return;
  }

  if (modelMenuOpen && !target.closest("#model-popover") && !target.closest('[data-action="toggle-model-menu"]')) {
    modelMenuOpen = false;
    document.getElementById("model-popover")?.classList.remove("open");
    const pill = document.querySelector('[data-action="toggle-model-menu"]');
    pill?.classList.remove("open");
    pill?.setAttribute("aria-expanded", "false");
  }

  const copyCodeBtn = target.closest("[data-copy-code]") as HTMLElement | null;
  if (copyCodeBtn) {
    const code =
      copyCodeBtn.closest(".md-code-wrap")?.querySelector("pre code")?.textContent ?? "";
    void navigator.clipboard
      ?.writeText(code)
      .then(() => {
        copyCodeBtn.textContent = COPY[lang].copied;
        setTimeout(() => {
          copyCodeBtn.textContent = COPY[lang].copy;
        }, 1500);
      })
      .catch(() => undefined);
    return;
  }

  const copyMsgBtn = target.closest("[data-copy-msg]") as HTMLElement | null;
  if (copyMsgBtn) {
    const id = copyMsgBtn.getAttribute("data-copy-msg");
    const msg = getActiveThread().messages.find((m) => m.id === id);
    if (msg) {
      void navigator.clipboard
        ?.writeText(msg.content)
        .then(() => showToast(COPY[lang].copied))
        .catch(() => undefined);
    }
    return;
  }

  const removeAtt = target.closest("[data-remove-att]") as HTMLElement | null;
  if (removeAtt) {
    const id = removeAtt.getAttribute("data-remove-att");
    setAttachments(getAttachments().filter((a) => a.id !== id));
    render();
    return;
  }

  const starterBtn = target.closest("[data-starter-idx]") as HTMLElement | null;
  if (starterBtn) {
    const idx = Number(starterBtn.getAttribute("data-starter-idx"));
    const starter = COPY[lang].starters[idx];
    if (starter) {
      setDraft(starter.prompt);
      render();
      focusComposer();
    }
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
    if (prov !== "custom" && model) {
      settings.model = model;
      settings.providerModels = { ...settings.providerModels, [prov]: model };
    }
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
    captureSettingsFormDrafts();
    if (prov !== settings.providerId && prov !== "custom") {
      settings.model = settings.providerModels?.[prov] || getProviderPreset(prov).defaultModel;
    }
    settings.providerId = prov;
    render();
    return;
  }

  const settingsTabBtn = target.closest("[data-settings-tab]") as HTMLElement | null;
  if (settingsTabBtn) {
    captureSettingsFormDrafts();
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
      if (!cmdOpen && !settingsOpen) modalReturnFocusSelector = captureReturnFocusSelector();
      cmdOpen = true;
      cmdQuery = "";
      cmdActiveIdx = 0;
      render();
      break;
    case "open-settings-cloud":
      if (!cmdOpen && !settingsOpen) modalReturnFocusSelector = captureReturnFocusSelector();
      cmdOpen = false;
      modelMenuOpen = false;
      settingsTab = "cloud";
      settingsOpen = true;
      render();
      focusModalDialog();
      break;
    case "close-modals":
      discardUnsavedSettingsIfOpen();
      cmdOpen = false;
      render();
      restoreModalFocus();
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
        if (settings.customBaseUrl && !isValidHttpUrl(settings.customBaseUrl)) {
          showToast(
            lang === "zh"
              ? "自定义 Base URL 必须以 http:// 或 https:// 开头"
              : "Custom Base URL must start with http:// or https://",
          );
          break;
        }
      } else {
        const typed = (document.getElementById("set-model") as HTMLInputElement | null)?.value.trim();
        settings.model = typed || getProviderPreset(settings.providerId).defaultModel;
        settings.providerModels = { ...settings.providerModels, [settings.providerId]: settings.model };
      }
      if (saveSettings()) showToast(COPY[lang].savedToast);
      settingsOpen = false;
      render();
      restoreModalFocus();
      break;
    }
    case "save-general": {
      settings.systemPrompt =
        (document.getElementById("set-sys-prompt") as HTMLTextAreaElement | null)?.value ?? "";
      const temp = (document.getElementById("set-temp") as HTMLInputElement | null)?.value.trim() ?? "";
      const parsedTemp = temp === "" ? NaN : Number(temp);
      settings.temperature = Number.isFinite(parsedTemp)
        ? Math.min(2, Math.max(0, parsedTemp))
        : null;
      const thinkingEl = document.getElementById("set-thinking") as HTMLInputElement | null;
      if (thinkingEl) settings.enableThinking = thinkingEl.checked;
      if (saveSettings()) showToast(COPY[lang].savedToast);
      settingsOpen = false;
      render();
      restoreModalFocus();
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
  // Trap Tab focus inside open dialogs (Settings or Command Palette)
  if (e.key === "Tab" && (settingsOpen || cmdOpen)) {
    const dialog = document.querySelector(".modal-overlay.open .modal-card");
    if (dialog) {
      const focusables = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
      );
      if (focusables.length > 0) {
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
          return;
        }
        if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
          return;
        }
      }
    }
  }
  const mod = e.metaKey || e.ctrlKey;
  if (mod && e.key.toLowerCase() === "k") {
    e.preventDefault();
    if (!cmdOpen && !settingsOpen) modalReturnFocusSelector = captureReturnFocusSelector();
    cmdOpen = !cmdOpen;
    cmdQuery = "";
    cmdActiveIdx = 0;
    discardUnsavedSettingsIfOpen();
    render();
    if (!cmdOpen) restoreModalFocus();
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
    if (settingsOpen) {
      discardUnsavedSettingsIfOpen();
    } else {
      if (!cmdOpen) modalReturnFocusSelector = captureReturnFocusSelector();
      settingsOpen = true;
    }
    cmdOpen = false;
    render();
    if (settingsOpen) focusModalDialog();
    else restoreModalFocus();
    return;
  }
  if (e.key === "Escape") {
    if (cmdOpen || settingsOpen || modelMenuOpen || mobileSidebarOpen) {
      const hadModal = cmdOpen || settingsOpen;
      cmdOpen = false;
      discardUnsavedSettingsIfOpen();
      modelMenuOpen = false;
      mobileSidebarOpen = false;
      render();
      if (hadModal) restoreModalFocus();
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
  if (settingsOpen) return;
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
      const prevProvider = settings.providerId;
      settings.keys.openrouter = key;
      settings.providerId = "openrouter";
      if (prevProvider !== "openrouter" || !settings.model.includes("/")) {
        settings.model = getProviderPreset("openrouter").defaultModel;
      }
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
