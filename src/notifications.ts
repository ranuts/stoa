import { computed, Notifications, signal, Storage, type NotificationPermission } from "nsh";

export type NotificationCategory = "reply" | "approval" | "error" | "task" | "system";

export interface AppNotificationItem {
  id: string;
  category: NotificationCategory;
  title: string;
  body: string;
  createdAt: number;
  read: boolean;
  sessionId?: string;
}

export interface PushNotificationInput {
  category: NotificationCategory;
  title: string;
  body?: string;
  sessionId?: string;
  /** Also deliver a native OS banner via `Notifications.show` when permission is granted. */
  osNotify?: boolean;
}

const STORAGE_KEY = "stoa.notifications.v1";
const MAX_NOTIFICATIONS = 60;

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

async function syncOsBadge(count: number): Promise<void> {
  try {
    await Notifications.setBadge(Math.max(0, Math.floor(count)));
  } catch {
    // unsupported platform or missing permission
  }
}

export async function hydrateNotifications(): Promise<void> {
  try {
    const raw = await Storage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        const valid = parsed
          .filter(
            (x): x is AppNotificationItem =>
              Boolean(x && typeof x === "object" && "id" in x && "title" in x) &&
              // Purge legacy low-signal "system" clipboard/toast entries persisted before signal filtering
              x.category !== "system",
          )
          .slice(0, MAX_NOTIFICATIONS);
        // Merge with any notifications pushed before async storage hydration completed
        const existing = appNotifications();
        const seenIds = new Set(existing.map((n) => n.id));
        const merged = [
          ...existing,
          ...valid.filter((n) => !seenIds.has(n.id)),
        ].slice(0, MAX_NOTIFICATIONS);
        appNotifications.set(merged);
        if (valid.length !== parsed.length) {
          void persistNotifications(merged);
        }
        void syncOsBadge(merged.filter((n) => !n.read).length);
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

export function pushAppNotification(input: PushNotificationInput): AppNotificationItem {
  const title = input.title.trim();
  const raw = (input.body ?? "").trim();
  const body = input.category === "reply" ? plainPreview(raw) : raw;
  const now = Date.now();
  const prev = appNotifications();

  // Deduplicate rapid identical notices within 15 seconds
  const latest = prev[0];
  if (
    latest &&
    latest.title === title &&
    latest.body === body &&
    latest.category === input.category &&
    now - latest.createdAt < 15_000
  ) {
    return latest;
  }

  const item: AppNotificationItem = {
    id: makeNotificationId(),
    category: input.category,
    title: title || "Stoa",
    body,
    createdAt: now,
    read: false,
    sessionId: input.sessionId,
  };

  const next = [item, ...prev].slice(0, MAX_NOTIFICATIONS);
  appNotifications.set(next);
  void persistNotifications(next);
  void syncOsBadge(next.filter((n) => !n.read).length);

  if (input.osNotify) {
    void (async () => {
      try {
        const perm = await Notifications.permission();
        osNotificationPermission.set(perm);
        if (perm === "granted") {
          await Notifications.show({
            id: item.id,
            title: item.title,
            body: (item.body || item.title).slice(0, 180),
          });
        }
      } catch {
        // non-fatal on headless/unsigned targets
      }
    })();
  }

  return item;
}

export function markNotificationRead(id: string): void {
  const prev = appNotifications();
  if (!prev.some((n) => n.id === id && !n.read)) return;
  const next = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
  appNotifications.set(next);
  void persistNotifications(next);
  void syncOsBadge(next.filter((n) => !n.read).length);
}

export function dismissNotification(id: string): void {
  const prev = appNotifications();
  const next = prev.filter((n) => n.id !== id);
  if (next.length === prev.length) return;
  appNotifications.set(next);
  void persistNotifications(next);
  void syncOsBadge(next.filter((n) => !n.read).length);
}

export function markAllNotificationsRead(): void {
  const prev = appNotifications();
  if (!prev.some((n) => !n.read)) return;
  const next = prev.map((n) => (n.read ? n : { ...n, read: true }));
  appNotifications.set(next);
  void persistNotifications(next);
  void syncOsBadge(0);
}

export function clearAllNotifications(): void {
  appNotifications.set([]);
  void persistNotifications([]);
  void syncOsBadge(0);
  try {
    void Notifications.closeAll();
  } catch {
    // ignore
  }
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
  if (lower.includes("approval") || text.includes("审批")) return "approval";
  if (lower.includes("task") || text.includes("定时任务")) return "task";
  return "system";
}
