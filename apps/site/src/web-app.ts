import "@fontsource-variable/ysabeau";
import "@fontsource/newsreader/400-italic.css";
import { getTheme, initTheme, setTheme } from "ranui/theme";
import { DOWNLOADS_PUBLIC } from "./content";
import { escapeHtml, renderMarkdownBlocks } from "./web-markdown";
import {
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
import {
  renderAssistantInnerHtml as renderAssistantInnerView,
  renderCmdModalHtml as renderCmdModalView,
  renderCmdRowsHtml as renderCmdRowsView,
  renderComposerHtml as renderComposerView,
  renderFeedHtml as renderFeedView,
  renderSettingsModalHtml as renderSettingsModalView,
  renderThreadListHtml as renderThreadListView,
  type CmdEntry,
  type SettingsTab,
} from "./web-views";

const STORAGE_ACTIVE_KEY = "stoa.web.activeThread.v1";
const STORAGE_LANG_KEY = "stoa-lang";
const IS_APPLE_PLATFORM =
  typeof navigator !== "undefined" &&
  /(Mac|iPhone|iPad|iPod)/i.test(navigator.platform || navigator.userAgent);
const MOD_KEY = IS_APPLE_PLATFORM ? "⌘" : "Ctrl+";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

function safeBrowserStorage(pick: () => Storage): Storage {
  try {
    const store = pick();
    // Probe access in strict sandboxed/privacy contexts that throw SecurityError on read
    void store.length;
    return store;
  } catch {
    return createMemoryStorage();
  }
}

const safeLocal = safeBrowserStorage(() => localStorage);
const safeSession = safeBrowserStorage(() => sessionStorage);

let lang: Lang = loadLang();
let settings: WebSettings = loadWebSettings(safeLocal, safeSession);
let threads: WebThread[] = syncThreads(safeLocal, []);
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
  const thread = el.getAttribute("data-select-thread");
  if (thread) return `[data-select-thread="${CSS.escape(thread)}"]`;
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
  try {
    const saved = safeLocal.getItem(STORAGE_LANG_KEY);
    if (saved === "zh" || saved === "en") return saved;
  } catch {
    // ignore storage errors
  }
  return navigator.language.toLowerCase().startsWith("zh") ? "zh" : "en";
}

function saveSettings(): boolean {
  try {
    saveWebSettings(settings, safeLocal, safeSession);
    return true;
  } catch {
    showToast(COPY[lang].settingsUnsaved);
    return false;
  }
}

function saveThreads(change?: { remove?: readonly string[]; restore?: readonly string[] }): void {
  ({ threads, unsaved } = writeThreads(safeLocal, threads, { ...change, liveId: live?.msg.id }));
  ensureActiveThread();
  try {
    safeLocal.setItem(STORAGE_ACTIVE_KEY, activeThreadId);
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
  threads = syncThreads(safeLocal, threads, live?.msg.id);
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
  threads = syncThreads(safeLocal, threads, live?.msg.id);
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
  try {
    const saved = safeLocal.getItem(STORAGE_ACTIVE_KEY);
    if (saved && threads.some((t) => t.id === saved)) return saved;
  } catch {
    // ignore storage errors
  }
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
  try {
    safeLocal.setItem(STORAGE_LANG_KEY, lang);
  } catch {
    // ignore
  }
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
  // Patch finished assistant message in place when possible to preserve `<details>` state, selection, and avoid re-animating all rows
  const bodyEl = document.getElementById(`msg-body-${msg.id}`);
  const rowEl = bodyEl?.closest(".msg-row.assistant") as HTMLElement | null;
  if (bodyEl && rowEl && thread.id === activeThreadId && !msg.error && !msg.incomplete && !msg.isPreview) {
    const dict = COPY[lang];
    const blocksHost = bodyEl.querySelector(":scope > .md-stream-blocks") as HTMLElement | null;
    const thinkEl = bodyEl.querySelector(":scope > .thinking-box") as HTMLDetailsElement | null;
    const needsFullBody =
      (Boolean(msg.content) && !blocksHost) ||
      (Boolean(msg.reasoning) && !thinkEl);
    if (needsFullBody) {
      bodyEl.innerHTML = renderAssistantInnerHtml(msg, false);
    } else {
      if (thinkEl && msg.reasoning) {
        const sum = thinkEl.querySelector("summary");
        if (sum) sum.textContent = dict.thinking;
        const body = thinkEl.querySelector(".thinking-content");
        if (body) body.textContent = msg.reasoning;
        if (msg.content) thinkEl.open = false;
      }
      if (blocksHost && msg.content) {
        // Finalize every changed block without caret and with full syntax highlighting
        const finalBlocks = renderMarkdownBlocks(msg.content, dict.copy, false);
        if (finalBlocks.length === blocksHost.children.length) {
          for (let i = 0; i < finalBlocks.length; i++) {
            const slot = blocksHost.children[i] as HTMLElement | undefined;
            const html = finalBlocks[i] ?? "";
            if (slot && renderedStreamHtml.get(slot) !== html) {
              renderedStreamHtml.set(slot, html);
              slot.innerHTML = html;
            }
          }
        } else {
          bodyEl.innerHTML = renderAssistantInnerHtml(msg, false);
        }
      } else {
        bodyEl.querySelector(":scope > .stream-caret")?.remove();
      }
    }
    const existingMeta = rowEl.querySelector(":scope > .msg-meta-bar");
    if (!existingMeta) {
      const meta = document.createElement("div");
      meta.className = "msg-meta-bar";
      meta.innerHTML = `<button type="button" class="msg-action-btn" data-copy-msg="${escapeHtml(msg.id)}">${ICONS.copy}<span>${escapeHtml(
        dict.copy,
      )}</span></button><button type="button" class="msg-action-btn" data-action="regenerate">${ICONS.refresh}<span>${escapeHtml(
        dict.regenerate,
      )}</span></button>${msg.model ? `<span class="msg-model-tag">${escapeHtml(msg.model)}</span>` : ""}`;
      rowEl.appendChild(meta);
    }
    const sendBtn = document.querySelector(".composer-send") as HTMLButtonElement | null;
    if (sendBtn) {
      sendBtn.setAttribute("data-action", "send");
      sendBtn.setAttribute("aria-label", dict.send);
      sendBtn.classList.remove("streaming");
      sendBtn.classList.toggle("ready", Boolean(getDraft().trim() || getAttachments().length > 0));
      sendBtn.innerHTML = ICONS.arrowUp;
    }
  } else {
    renderKeepingInput();
  }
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

const renderedStreamHtml = new WeakMap<HTMLElement, string>();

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
    if (msg.content && !thinkEl.dataset.autoClosed) {
      thinkEl.dataset.autoClosed = "1";
      thinkEl.open = false;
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

  const htmlBlocks = msg.content ? renderMarkdownBlocks(msg.content, dict.copy, true) : [];
  const existing = blocksHost.children;
  for (let i = 0; i < htmlBlocks.length; i++) {
    const isTail = i === htmlBlocks.length - 1;
    const nextHtml = isTail ? `${htmlBlocks[i]}<span class="stream-caret" aria-hidden="true"></span>` : htmlBlocks[i];
    const slot = existing[i] as HTMLElement | undefined;
    if (!slot) {
      const wrap = document.createElement("div");
      wrap.className = "md-stream-block";
      renderedStreamHtml.set(wrap, nextHtml);
      wrap.innerHTML = nextHtml;
      blocksHost.appendChild(wrap);
    } else if (renderedStreamHtml.get(slot) !== nextHtml) {
      renderedStreamHtml.set(slot, nextHtml);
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

function renderAssistantInnerHtml(msg: WebMessage, isLive: boolean): string {
  return renderAssistantInnerView(msg, isLive, lang, getActiveThread().messages.at(-1) === msg);
}

function renderComposerHtml(): string {
  return renderComposerView({
    settings,
    lang,
    draft: getDraft(),
    attachments: getAttachments(),
    modelMenuOpen,
    isLive: Boolean(live),
  });
}

function renderSettingsModalHtml(): string {
  return renderSettingsModalView(settings, lang, settingsOpen, settingsTab);
}

function renderCmdRowsHtml(): string {
  const entries = getCmdEntries();
  if (cmdActiveIdx >= entries.length) cmdActiveIdx = 0;
  return renderCmdRowsView(entries, cmdActiveIdx, lang);
}

function updateCmdListDom(): void {
  const listEl = document.querySelector(".cmd-list");
  if (listEl) listEl.innerHTML = renderCmdRowsHtml();
}

function renderCmdModalHtml(): string {
  const entries = getCmdEntries();
  if (cmdActiveIdx >= entries.length) cmdActiveIdx = 0;
  return renderCmdModalView({ cmdOpen, cmdQuery, entries, cmdActiveIdx, lang });
}

function renderThreadListHtml(): string {
  return renderThreadListView(groupNonEmptyThreads(), activeThreadId, lang);
}

function renderFeedHtml(thread: WebThread): string {
  return renderFeedView(thread, live?.msg.id, lang);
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

  const modalOpen = settingsOpen || cmdOpen;
  const sidebarHidden = window.innerWidth <= 820 ? !mobileSidebarOpen : sidebarCollapsed;

  app.innerHTML = `
    <div class="wb-backdrop" data-action="close-mobile-sidebar"></div>
    <aside class="wb-sidebar" aria-label="${escapeHtml(dict.sidebar)}"${sidebarHidden || modalOpen ? ' aria-hidden="true" inert' : ""}>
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

    <div class="wb-main"${modalOpen ? ' aria-hidden="true" inert' : ""}>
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
          ? `<button type="button" class="jump-bottom-btn" id="wb-jump-bottom" data-action="jump-bottom" aria-label="${escapeHtml(
              lang === "zh" ? "滚动到底部" : "Scroll to bottom",
            )}" hidden>↓</button>`
          : ""
      }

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
      // On touch/mobile keyboards, Return inserts a newline instead of accidentally submitting mid-thought
      const isTouch = window.matchMedia?.("(pointer: coarse)").matches ?? false;
      if (e.key === "Enter" && !e.shiftKey && !e.isComposing && !isTouch) {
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

  const scroller = document.getElementById("wb-scroll");
  const jumpBtn = document.getElementById("wb-jump-bottom");
  if (scroller && jumpBtn) {
    const syncJump = () => {
      jumpBtn.toggleAttribute("hidden", isNearBottom());
    };
    scroller.addEventListener("scroll", syncJump, { passive: true });
    syncJump();
  }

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
  settings = loadWebSettings(safeLocal, safeSession);
}

async function copyTextWithFallback(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall through to legacy textarea copy (e.g. non-secure context or restricted iframe)
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.pointerEvents = "none";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch {
    return false;
  }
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
    void copyTextWithFallback(code).then((ok) => {
      if (!ok) return;
      copyCodeBtn.textContent = COPY[lang].copied;
      showToast(COPY[lang].copied);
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
    if (msg) {
      void copyTextWithFallback(msg.content).then((ok) => {
        if (ok) showToast(COPY[lang].copied);
      });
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
    (document.querySelector(`[data-settings-provider="${prov}"]`) as HTMLElement | null)?.focus();
    return;
  }

  const settingsTabBtn = target.closest("[data-settings-tab]") as HTMLElement | null;
  if (settingsTabBtn) {
    captureSettingsFormDrafts();
    settingsTab = settingsTabBtn.getAttribute("data-settings-tab") as SettingsTab;
    render();
    (document.querySelector(`[data-settings-tab="${settingsTab}"]`) as HTMLElement | null)?.focus();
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
    case "toggle-sidebar": {
      if (window.innerWidth <= 820) mobileSidebarOpen = !mobileSidebarOpen;
      else sidebarCollapsed = !sidebarCollapsed;
      const app = document.getElementById("app");
      const aside = document.querySelector(".wb-sidebar");
      if (app && aside) {
        app.classList.toggle("sidebar-collapsed", sidebarCollapsed);
        app.classList.toggle("mobile-sidebar-open", mobileSidebarOpen);
        const hidden = window.innerWidth <= 820 ? !mobileSidebarOpen : sidebarCollapsed;
        aside.toggleAttribute("inert", hidden || settingsOpen || cmdOpen);
        if (hidden || settingsOpen || cmdOpen) aside.setAttribute("aria-hidden", "true");
        else aside.removeAttribute("aria-hidden");
      } else {
        render();
      }
      break;
    }
    case "close-mobile-sidebar": {
      mobileSidebarOpen = false;
      const app = document.getElementById("app");
      const aside = document.querySelector(".wb-sidebar");
      if (app && aside) {
        app.classList.remove("mobile-sidebar-open");
        aside.setAttribute("aria-hidden", "true");
        aside.setAttribute("inert", "");
      } else {
        render();
      }
      break;
    }
    case "jump-bottom":
      scrollToBottom();
      document.getElementById("wb-jump-bottom")?.setAttribute("hidden", "");
      break;
    case "toggle-api-key-vis": {
      const inp = document.getElementById("set-api-key") as HTMLInputElement | null;
      const btn = document.querySelector('[data-action="toggle-api-key-vis"]');
      if (inp && btn) {
        const show = inp.type === "password";
        inp.type = show ? "text" : "password";
        btn.textContent = show ? (lang === "zh" ? "隐藏" : "Hide") : (lang === "zh" ? "显示" : "Show");
      }
      break;
    }
    case "new-chat":
      newThread();
      break;
    case "open-cmd":
      if (!cmdOpen && !settingsOpen) modalReturnFocusSelector = captureReturnFocusSelector();
      modelMenuOpen = false;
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
    case "toggle-model-menu": {
      modelMenuOpen = !modelMenuOpen;
      const popover = document.getElementById("model-popover");
      const pill = document.querySelector('[data-action="toggle-model-menu"]');
      if (popover && pill) {
        popover.classList.toggle("open", modelMenuOpen);
        pill.classList.toggle("open", modelMenuOpen);
        pill.setAttribute("aria-expanded", modelMenuOpen ? "true" : "false");
      } else {
        renderKeepingInput();
      }
      break;
    }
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
      void startOpenRouterOAuth().catch((err) => {
        showToast(err instanceof Error ? err.message : String(err));
      });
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
      const nextSysPrompt =
        (document.getElementById("set-sys-prompt") as HTMLTextAreaElement | null)?.value ?? "";
      const temp = (document.getElementById("set-temp") as HTMLInputElement | null)?.value.trim() ?? "";
      const parsedTemp = temp === "" ? NaN : Number(temp);
      const nextTemp = Number.isFinite(parsedTemp) ? Math.min(2, Math.max(0, parsedTemp)) : null;
      const thinkingEl = document.getElementById("set-thinking") as HTMLInputElement | null;
      const nextThinking = thinkingEl ? thinkingEl.checked : settings.enableThinking;
      // Preserve keyStorage & API key changes made in another tab while this Settings modal was open.
      settings = followWebSettings(settings, safeLocal, safeSession);
      settings.systemPrompt = nextSysPrompt;
      settings.temperature = nextTemp;
      settings.enableThinking = nextThinking;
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
        discardUnsavedSettingsIfOpen();
        syncActiveThread();
        deleteThreads(
          threads.map((t) => t.id),
          COPY[lang].deletedAll,
        );
        restoreModalFocus();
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
        if (!dialog.contains(document.activeElement)) {
          e.preventDefault();
          (e.shiftKey ? last : first).focus();
          return;
        }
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
    modelMenuOpen = false;
    cmdOpen = !cmdOpen;
    cmdQuery = "";
    cmdActiveIdx = 0;
    discardUnsavedSettingsIfOpen();
    render();
    if (!cmdOpen) restoreModalFocus();
    return;
  }
  if (mod && e.key.toLowerCase() === "n") {
    if (settingsOpen || cmdOpen) return;
    e.preventDefault();
    newThread();
    return;
  }
  if (mod && e.key === "\\") {
    if (settingsOpen || cmdOpen) return;
    e.preventDefault();
    runAction("toggle-sidebar");
    return;
  }
  if (mod && e.key === ",") {
    e.preventDefault();
    modelMenuOpen = false;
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
  settings = followWebSettings(settings, safeLocal, safeSession);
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

  window.matchMedia("(max-width: 820px)").addEventListener("change", (ev) => {
    if (!ev.matches) {
      mobileSidebarOpen = false;
      document.getElementById("app")?.classList.remove("mobile-sidebar-open");
    }
    const aside = document.querySelector<HTMLElement>(".wb-sidebar");
    if (aside) {
      const hidden = (ev.matches ? !mobileSidebarOpen : sidebarCollapsed) || settingsOpen || cmdOpen;
      aside.inert = hidden;
      if (hidden) aside.setAttribute("aria-hidden", "true");
      else aside.removeAttribute("aria-hidden");
    }
  });

  window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
    if (!getTheme() || getTheme() === "system") renderKeepingInput();
  });
}

void boot();
