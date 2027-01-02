import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";
import {
  appNotifications,
  clearAllNotifications,
  formatNotificationRelativeTime,
  hydrateNotifications,
  inferNoticeCategory,
  isMissed,
  markAllNotificationsRead,
  markNotificationRead,
  markSeenOnFocus,
  notifyUser,
  pushAppNotification,
  unreadNotificationCount,
  wantsOsAlert,
} from "./notifications";
import type { Locale } from "./i18n";
import type { DoneAlert } from "./storage";

function alertSettings(done: DoneAlert, approval = true, question = true) {
  return {
    locale: signal<Locale>("en"),
    notifyDone: signal<DoneAlert>(done),
    notifyApproval: signal(approval),
    notifyQuestion: signal(question),
  };
}

const LOOKING = { inFront: true, onScreen: true };
const ELSEWHERE_IN_APP = { inFront: true, onScreen: false };
const AWAY = { inFront: false, onScreen: true };

describe("When the system shows an alert", () => {
  test("finished work follows the never / in background / always choice", () => {
    expect(wantsOsAlert("done", alertSettings("never"), AWAY)).toBe(false);
    expect(wantsOsAlert("done", alertSettings("background"), AWAY)).toBe(true);
    expect(wantsOsAlert("done", alertSettings("background"), ELSEWHERE_IN_APP)).toBe(false);
    expect(wantsOsAlert("done", alertSettings("always"), LOOKING)).toBe(true);
  });

  test("a request alerts unless its switch is off or the user already sees it", () => {
    for (const kind of ["approval", "question"] as const) {
      expect(wantsOsAlert(kind, alertSettings("never"), LOOKING)).toBe(false);
      expect(wantsOsAlert(kind, alertSettings("never"), ELSEWHERE_IN_APP)).toBe(true);
      expect(wantsOsAlert(kind, alertSettings("never"), AWAY)).toBe(true);
    }
    expect(wantsOsAlert("approval", alertSettings("always", false, true), AWAY)).toBe(false);
    expect(wantsOsAlert("question", alertSettings("always", false, true), AWAY)).toBe(true);
    expect(wantsOsAlert("question", alertSettings("always", true, false), AWAY)).toBe(false);
  });

  test("a phone is told later only when nobody is at the desk, and not about what was answered", () => {
    const [atDesk, away] = [1000, 90_000];
    expect(["done" as const, "approval" as const].map((k) => isMissed(k, false, away))).toEqual([true, true]);
    expect(["done" as const, "approval" as const].map((k) => isMissed(k, false, atDesk))).toEqual([false, false]);
    expect([isMissed("question", true, away), isMissed("done", true, away)]).toEqual([false, true]);
    expect([isMissed("question", false, null), isMissed("done", false, null)]).toEqual([true, false]);
  });

  test("the list gets the entry even when every alert is off", () => {
    clearAllNotifications();
    const off = alertSettings("never", false, false);
    notifyUser(off, { kind: "done", title: "Done", body: "x", failed: true, onScreen: false });
    notifyUser(off, { kind: "question", title: "Q", body: "y", onScreen: false });
    expect(appNotifications().map((n) => n.category)).toEqual(["approval", "error"]);
    expect(unreadNotificationCount()).toBe(2);
  });

  test("after a restart an old request no longer counts as waiting", async () => {
    clearAllNotifications();
    notifyUser(alertSettings("never"), { kind: "approval", title: "A", body: "", onScreen: false });
    const saved = appNotifications();
    await new Promise((resolve) => setTimeout(resolve, 20));
    appNotifications.set([]);
    await hydrateNotifications();
    expect(appNotifications().map((n) => n.id)).toEqual(saved.map((n) => n.id));
    expect(unreadNotificationCount()).toBe(0);
  });
});

describe("Cross-platform Notification Center", () => {
  test("pushes, deduplicates, tracks unread counts, marks read, and clears notifications", () => {
    clearAllNotifications();
    expect(unreadNotificationCount()).toBe(0);

    const n1 = pushAppNotification({
      category: "reply",
      title: "Reply finished",
      body: "Summary ready",
      sessionId: "s-1",
    });
    // Rapid duplicate within 2s is deduplicated
    const dup = pushAppNotification({
      category: "reply",
      title: "Reply finished",
      body: "Summary ready",
      sessionId: "s-1",
    });
    expect(dup.id).toBe(n1.id);
    expect(appNotifications().length).toBe(1);
    expect(unreadNotificationCount()).toBe(1);

    pushAppNotification({
      category: "approval",
      title: "Approval needed: run_shell",
      body: "npm test",
      sessionId: "s-2",
    });
    expect(appNotifications().length).toBe(2);
    expect(unreadNotificationCount()).toBe(2);

    markNotificationRead(n1.id);
    expect(unreadNotificationCount()).toBe(1);

    markAllNotificationsRead();
    expect(unreadNotificationCount()).toBe(0);

    clearAllNotifications();
    expect(appNotifications().length).toBe(0);
  });

  test("infers categories and formats bilingual relative timestamps", () => {
    expect(inferNoticeCategory("Failed to start engine")).toBe("error");
    expect(inferNoticeCategory("无效的配对链接")).toBe("error");
    // Only a real request may look like one; a passing notice about it never gets settled
    expect(inferNoticeCategory("需要审批")).toBe("system");
    expect(inferNoticeCategory("Added scheduled task")).toBe("task");
    expect(inferNoticeCategory("Copied")).toBe("system");

    const now = Date.now();
    expect(formatNotificationRelativeTime(now - 5_000, "en")).toBe("just now");
    expect(formatNotificationRelativeTime(now - 5_000, "zh")).toBe("刚刚");
    expect(formatNotificationRelativeTime(now - 120_000, "en")).toBe("2m ago");
    expect(formatNotificationRelativeTime(now - 120_000, "zh")).toBe("2 分钟前");
  });

  test("markSeenOnFocus settles routine replies while keeping approvals and errors unread until visited", () => {
    clearAllNotifications();
    const reply = pushAppNotification({ category: "reply", title: "Done", body: "ok", sessionId: "s-focus" });
    const err = pushAppNotification({ category: "error", title: "Failed", body: "boom", sessionId: "s-focus" });
    const appr = pushAppNotification({ category: "approval", title: "Approve", body: "cmd", sessionId: "s-focus" });
    expect(unreadNotificationCount()).toBe(3);

    markSeenOnFocus("s-focus");
    const afterSeen = appNotifications();
    expect(afterSeen.find((n) => n.id === reply.id)?.read).toBe(true);
    expect(afterSeen.find((n) => n.id === err.id)?.read).toBe(false);
    expect(afterSeen.find((n) => n.id === appr.id)?.read).toBe(false);
    expect(unreadNotificationCount()).toBe(2);

    markNotificationRead(err.id);
    expect(appNotifications().find((n) => n.id === err.id)?.visited).toBe(true);
    expect(unreadNotificationCount()).toBe(1);
    clearAllNotifications();
  });
});
