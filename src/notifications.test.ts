import { describe, expect, test } from "nsh/test";
import {
  appNotifications,
  clearAllNotifications,
  formatNotificationRelativeTime,
  inferNoticeCategory,
  markAllNotificationsRead,
  markNotificationRead,
  pushAppNotification,
  unreadNotificationCount,
} from "./notifications";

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
    expect(inferNoticeCategory("需要审批")).toBe("approval");
    expect(inferNoticeCategory("Added scheduled task")).toBe("task");
    expect(inferNoticeCategory("Copied")).toBe("system");

    const now = Date.now();
    expect(formatNotificationRelativeTime(now - 5_000, "en")).toBe("just now");
    expect(formatNotificationRelativeTime(now - 5_000, "zh")).toBe("刚刚");
    expect(formatNotificationRelativeTime(now - 120_000, "en")).toBe("2m ago");
    expect(formatNotificationRelativeTime(now - 120_000, "zh")).toBe("2 分钟前");
  });
});
