import {
  computed,
  lifecycle,
  Notifications,
  signal,
  Storage,
  type NotificationPermission,
} from "nsh";
import { Window } from "nsh/desktop";
import { isDesktopPlatform } from "./platform";
import { idleMs } from "./idle";
import { pushAddress, sendPush } from "./push";
import type { AppStore } from "./store/useAppStore";

export type NotificationCategory = "reply" | "approval" | "error" | "task" | "system";

export interface AppNotificationItem {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  createdAt: number;
  read: boolean;
  /** True only when the user explicitly visited/handled this item (approvals & errors require visit). */
  visited?: boolean;
  sessionId?: string;
}

export interface PushNotificationInput {
  category: NotificationCategory;
  title: string;
  body?: string;
  sessionId?: string;
}

/** Finished work, a step that needs a yes, or a question to the user. */
export type AlertKind = "done" | "approval" | "question";

export type AlertSettings = Pick<AppStore, "notifyDone" | "notifyApproval" | "notifyQuestion" | "locale">;

export interface AlertInput {
  kind: AlertKind;
  title: string;
  body: string;
  sessionId?: string;
  /** The work ended with an error. */
  failed?: boolean;
  /** Stoa's own window shows the conversation (or the request) now, whether or not it is in front. */
  onScreen: boolean;
}

const STORAGE_KEY = "stoa.notifications.v1";
const MAX_NOTIFICATIONS = 60;
const REPEAT_WINDOW_MS = 15_000;
const OS_BODY_CHARS = 180;

export const appNotifications = signal<AppNotificationItem[]>([]);
export const osNotificationPermission = signal<NotificationPermission>("default");

export const unreadNotificationCount = computed(
  () => appNotifications().filter((n) => !n.read).length,
);

const PREVIEW_CHARS = 140;

/** A reply as one short plain line: a banner shows Markdown marks as they are. */
export function plainPreview(markdown: string): string {
  const text = markdown
    .replace(/```[\s\S]*?(?:```|$)/g, " ")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/gm, "")
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS - 1)}…` : text;
}

/** Opens the thread a system notification was about when the user taps it. */
export function onNotificationPress(open: (sessionId: string) => void): () => void {
  try {
    return Notifications.on("press", ({ id }) => {
      const item = appNotifications().find((n) => n.id === id);
      if (!item?.sessionId) return;
      markNotificationRead(item.id);
      open(item.sessionId);
    });
  } catch {
    return () => {};
  }
}

let seq = 0;
function makeNotificationId(): string {
  seq += 1;
  return `ntf-${Date.now().toString(36)}-${seq}`;
}

async function persistNotifications(list: AppNotificationItem[]): Promise<void> {
  try {
    await Storage.setItem(STORAGE_KEY, JSON.stringify(list.slice(0, MAX_NOTIFICATIONS)));
  } catch {
    // ignore storage quota errors in headless tests
  }
}

function closeOsAlert(id: string): void {
  try {
    void Notifications.close(id).catch(() => undefined);
  } catch {
    // unsupported platform
  }
}

function closeAllOsAlerts(): void {
  try {
    void Notifications.closeAll().catch(() => undefined);
  } catch {
    // unsupported platform
  }
}

async function syncOsBadge(count: number): Promise<void> {
  try {
    await Notifications.setBadge(Math.max(0, Math.floor(count)));
  } catch {
    // unsupported platform or missing permission
  }
}

function saveList(next: AppNotificationItem[]): void {
  appNotifications.set(next);
  void persistNotifications(next);
  void syncOsBadge(next.filter((n) => !n.read).length);
}

export async function hydrateNotifications(): Promise<void> {
  try {
    const raw = await Storage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const stored = parsed
          .filter((x): x is AppNotificationItem =>
            Boolean(x && typeof x === "object" && "id" in x && "title" in x),
          )
          // What still waits is asked again; a request of an earlier run can no longer be answered
          .map((n) => (n.category === "approval" ? { ...n, read: true } : n));
        const existing = appNotifications();
        const seenIds = new Set(existing.map((n) => n.id));
        saveList(
          [...existing, ...stored.filter((n) => !seenIds.has(n.id))].slice(0, MAX_NOTIFICATIONS),
        );
      }
    }
  } catch {
    // ignore corrupt cache
  }
  await refreshNotificationPermission();
}

export async function refreshNotificationPermission(): Promise<NotificationPermission> {
  try {
    const perm = await Notifications.permission();
    osNotificationPermission.set(perm);
    return perm;
  } catch {
    osNotificationPermission.set("unavailable");
    return "unavailable";
  }
}

export async function requestOsNotificationPermission(): Promise<NotificationPermission> {
  try {
    const perm = await Notifications.requestPermission();
    osNotificationPermission.set(perm);
    return perm;
  } catch {
    osNotificationPermission.set("unavailable");
    return "unavailable";
  }
}

function bodyText(input: PushNotificationInput): string {
  const raw = (input.body ?? "").trim();
  return input.category === "reply" ? plainPreview(raw) : raw;
}

function addEntry(input: PushNotificationInput, read: boolean): AppNotificationItem {
  const item: AppNotificationItem = {
    id: makeNotificationId(),
    category: input.category,
    title: input.title.trim() || "Stoa",
    body: bodyText(input),
    createdAt: Date.now(),
    read,
    sessionId: input.sessionId,
  };
  saveList([item, ...appNotifications()].slice(0, MAX_NOTIFICATIONS));
  return item;
}

/** Lists a notice; the same notice again within 15 seconds stays one entry. */
export function pushAppNotification(input: PushNotificationInput): AppNotificationItem {
  const latest = appNotifications()[0];
  if (
    latest &&
    latest.title === input.title.trim() &&
    latest.body === bodyText(input) &&
    latest.category === input.category &&
    Date.now() - latest.createdAt < REPEAT_WINDOW_MS
  ) {
    return latest;
  }
  return addEntry(input, false);
}

/** Whether the user has Stoa's main window (or the app, on a phone) in front of them. */
export function isAppInFront(): boolean {
  if (!isDesktopPlatform()) return lifecycle() === "active";
  try {
    // No main window: Stoa runs in the menu bar only
    return Window.get("main")?.state()?.focused ?? false;
  } catch {
    return false;
  }
}

/** Whether Stoa's window shows this conversation, so its cards and answers can be seen there. */
export function isThreadOnScreen(
  store: Pick<AppStore, "drawerOpen" | "mainView" | "activeSessionId">,
  sessionId: string,
): boolean {
  return (
    !store.drawerOpen() && store.mainView() === "chat" && store.activeSessionId() === sessionId
  );
}

/** The only rule for when the system shows an alert. */
export function wantsOsAlert(
  kind: AlertKind,
  settings: AlertSettings,
  view: { inFront: boolean; onScreen: boolean },
): boolean {
  if (kind === "done") {
    const when = settings.notifyDone();
    return when === "always" || (when === "background" && !view.inFront);
  }
  const wanted = kind === "approval" ? settings.notifyApproval() : settings.notifyQuestion();
  return wanted && !(view.inFront && view.onScreen);
}

/** Whoever sits in front of Stoa answers or touches something within this time. */
const AWAY_MS = 60_000;

/** Whether a phone is told after all, a while after Stoa's window showed it to nobody. */
export const isMissed = (kind: AlertKind, isRead: boolean, idle: number | null): boolean =>
  kind === "done" ? idle !== null && idle >= AWAY_MS : !isRead && (idle === null || idle >= AWAY_MS);

/** The window was in front, but its user may have left the desk. */
async function pushIfMissed(settings: AlertSettings, input: AlertInput, id: string): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, AWAY_MS));
  const isRead = appNotifications().find((n) => n.id === id)?.read ?? true;
  if (isMissed(input.kind, isRead, await idleMs())) {
    await sendPush(settings.locale(), input.kind, Boolean(input.failed));
  }
}

async function showOsAlert(item: AppNotificationItem): Promise<void> {
  try {
    let permission = await refreshNotificationPermission();
    // The first alert is when a desktop user sees why Stoa asks. A phone asks once only, while the
    // app is in front (pairing, settings): a prompt nobody sees there would be lost for good.
    if (permission === "default" && isDesktopPlatform()) {
      permission = await requestOsNotificationPermission();
    }
    // The prompt can stay open for long; an entry read or removed meanwhile needs no alert
    const current = appNotifications().find((n) => n.id === item.id);
    if (permission !== "granted" || current?.read !== item.read) return;
    await Notifications.show({
      id: item.id,
      title: item.title,
      body: (item.body || item.title).slice(0, OS_BODY_CHARS),
    });
  } catch {
    // non-fatal on headless/unsigned targets
  }
}

/** Lists what happened and, when the user's settings ask for it, shows a system alert. */
export function notifyUser(settings: AlertSettings, input: AlertInput): AppNotificationItem {
  const view = { inFront: isAppInFront(), onScreen: input.onScreen };
  const category = input.kind !== "done" ? "approval" : input.failed ? "error" : "reply";
  // Requests and failures stay unread until explicitly visited/handled; successful replies seen on screen settle immediately
  const read = input.kind === "done" && !input.failed && view.inFront && view.onScreen;
  const item = addEntry({ ...input, category }, read);
  if (wantsOsAlert(input.kind, settings, view)) {
    void showOsAlert(item);
    void sendPush(settings.locale(), input.kind, Boolean(input.failed));
  } else if (pushAddress() && wantsOsAlert(input.kind, settings, { inFront: false, onScreen: false })) {
    void pushIfMissed(settings, input, item.id);
  }
  return item;
}

export function markNotificationRead(id: string): void {
  const prev = appNotifications();
  if (!prev.some((n) => n.id === id && (!n.read || !n.visited))) return;
  const next = prev.map((n) => (n.id === id ? { ...n, read: true, visited: true } : n));
  saveList(next);
  closeOsAlert(id);
}

/**
 * Passive foreground glance (`seen`): settles routine results/system notices in
 * the active thread without silently clearing actionable `approval` or `error` alerts.
 */
export function markSeenOnFocus(sessionId: string): void {
  const prev = appNotifications();
  let changed = false;
  const next = prev.map((n) => {
    if (n.sessionId === sessionId && !n.read && n.category !== "approval" && n.category !== "error") {
      changed = true;
      closeOsAlert(n.id);
      return { ...n, read: true };
    }
    return n;
  });
  if (changed) saveList(next);
}

/** Explicitly opening/visiting a conversation settles its results and errors; approvals stay until answered. */
export function markResultsRead(sessionId: string): void {
  for (const n of appNotifications()) {
    if (n.sessionId === sessionId && n.category !== "approval") markNotificationRead(n.id);
  }
}

export function dismissNotification(id: string): void {
  const prev = appNotifications();
  const next = prev.filter((n) => n.id !== id);
  if (next.length === prev.length) return;
  saveList(next);
  closeOsAlert(id);
}

export function markAllNotificationsRead(): void {
  const prev = appNotifications();
  if (!prev.some((n) => !n.read)) return;
  const next = prev.map((n) => (n.read ? n : { ...n, read: true }));
  saveList(next);
  closeAllOsAlerts();
}

export function clearAllNotifications(): void {
  saveList([]);
  closeAllOsAlerts();
}

export function formatNotificationRelativeTime(ts: number, locale: "en" | "zh"): string {
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return locale === "zh" ? "刚刚" : "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return locale === "zh" ? `${mins} 分钟前` : `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return locale === "zh" ? `${hrs} 小时前` : `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return locale === "zh" ? `${days} 天前` : `${days}d ago`;
}

/**
 * Classifies a short toast notice into a structured notification category.
 */
export function inferNoticeCategory(text: string): NotificationCategory {
  const lower = text.toLowerCase();
  if (
    lower.includes("fail") ||
    lower.includes("error") ||
    lower.includes("denied") ||
    lower.includes("invalid") ||
    text.includes("失败") ||
    text.includes("错误") ||
    text.includes("无效")
  ) {
    return "error";
  }
  if (lower.includes("task") || text.includes("定时任务")) return "task";
  return "system";
}
