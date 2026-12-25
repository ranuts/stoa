import { cleanup, computed, effect, keymap, safeArea, Scroll, signal, Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../i18n";
import {
  appNotifications,
  clearAllNotifications,
  dismissNotification,
  formatNotificationRelativeTime,
  markAllNotificationsRead,
  markNotificationRead,
  osNotificationPermission,
  pushAppNotification,
  requestOsNotificationPermission,
  unreadNotificationCount,
  type AppNotificationItem,
  type NotificationCategory,
} from "../notifications";
import { Icon, type IconName } from "./Icon";

export interface NotificationCenterModalProps {
  open: () => boolean;
  desktop: boolean;
  locale: () => Locale;
  onSelectSession: (sessionId: string) => void;
  onClose: () => void;
  onNotice?: (msg: string) => void;
}

type FilterMode = "all" | "unread" | "alerts";

function categoryMeta(cat: NotificationCategory): {
  icon: IconName;
  dot: string;
  bgClass: string;
  tone: "foreground" | "muted" | "accent" | "destructive";
} {
  if (cat === "reply") {
    return { icon: "sparkles", dot: "#28a948", bgClass: "bg-emerald-500/12", tone: "foreground" };
  }
  if (cat === "approval") {
    return { icon: "shield", dot: "#d97706", bgClass: "bg-amber-500/12", tone: "foreground" };
  }
  if (cat === "error") {
    return { icon: "zap", dot: "#ef4444", bgClass: "bg-red-500/12", tone: "destructive" };
  }
  if (cat === "task") {
    return { icon: "clock", dot: "#3b82f6", bgClass: "bg-sky-500/12", tone: "accent" };
  }
  return { icon: "bell", dot: "#8a8a94", bgClass: "bg-secondary", tone: "muted" };
}

export function NotificationCenterModal(props: NotificationCenterModalProps) {
  const filter = signal<FilterMode>("all");
  const nowTick = signal(0);
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const FILTER_TABS: ReadonlyArray<{ id: FilterMode; labelKey: I18nKey }> = [
    { id: "all", labelKey: "notifications.filterAll" },
    { id: "unread", labelKey: "notifications.filterUnread" },
    { id: "alerts", labelKey: "notifications.filterAlerts" },
  ];

  const alertCount = computed(
    () =>
      appNotifications().filter((n) => n.category === "error" || n.category === "approval").length,
  );

  const filteredItems = computed<AppNotificationItem[]>(() => {
    const all = appNotifications();
    const mode = filter();
    if (mode === "unread") return all.filter((n) => !n.read);
    if (mode === "alerts") {
      return all.filter((n) => n.category === "error" || n.category === "approval");
    }
    return all;
  });

  effect(() => {
    if (!props.open()) return;
    nowTick.update((v) => v + 1);
    const tickTimer = setInterval(() => nowTick.update((v) => v + 1), 30_000);
    const offEsc = keymap.bind(
      "escape",
      () => {
        props.onClose();
      },
      { when: "always", overFocused: true },
    );
    cleanup(() => {
      clearInterval(tickTimer);
      offEsc();
    });
  });

  const handleEnableOsNotifications = () => {
    void requestOsNotificationPermission().then((perm) => {
      if (perm === "granted") {
        props.onNotice?.(L("notifications.enabledNotice"));
      } else if (perm === "denied") {
        props.onNotice?.(L("notifications.deniedNotice"));
      }
    });
  };

  return (
    <If when={props.open()}>
      <View
        role="button"
        class={`absolute inset-0 ${
          props.desktop
            ? "bg-transparent items-end justify-start pt-14 pr-3.5"
            : "bg-black/35 justify-end"
        }`}
        style={{ zIndex: 110 }}
        onPress={props.onClose}
      >
        <View
          class={
            props.desktop
              ? "w-96 h-96 rounded-2xl bg-card border border-border/85 shadow-2xl flex-col overflow-hidden"
              : "w-full h-3/4 rounded-t-2xl bg-card border-t border-border shadow-2xl flex-col overflow-hidden"
          }
          style={!props.desktop ? { paddingBottom: Math.max(safeArea().bottom, 12) } : undefined}
          onPress={() => {}}
        >
          {/* Linear / Vercel-style Header */}
          <View class="px-4 pt-3.5 pb-2.5 flex-row items-center justify-between gap-2">
            <View class="flex-row items-center gap-2">
              <Text class="text-sm font-semibold tracking-tight text-foreground">
                {L("notifications.title")}
              </Text>
              <If when={unreadNotificationCount() > 0}>
                <View class="px-1.5 py-0.5 rounded-full bg-accent/12">
                  <Text class="text-xs font-semibold text-accent">
                    {unreadNotificationCount()}
                  </Text>
                </View>
              </If>
            </View>
            <View class="flex-row items-center gap-1">
              <View
                role="button"
                class="px-2 py-1 rounded-md hover:bg-secondary active:scale-95 transition-colors"
                onPress={() => {
                  pushAppNotification({
                    category: "reply",
                    title: L("notifications.testTitle"),
                    body: L("notifications.testBody"),
                    osNotify: true,
                  });
                }}
              >
                <Text class="text-xs font-medium text-muted-foreground">
                  {L("notifications.testBtn")}
                </Text>
              </View>
              <If when={unreadNotificationCount() > 0}>
                <View
                  role="button"
                  class="px-2 py-1 rounded-md hover:bg-secondary active:scale-95 transition-colors"
                  onPress={markAllNotificationsRead}
                >
                  <Text class="text-xs font-medium text-muted-foreground">
                    {L("notifications.markAllRead")}
                  </Text>
                </View>
              </If>
              <If when={appNotifications().length > 0}>
                <View
                  role="button"
                  class="px-2 py-1 rounded-md hover:bg-secondary active:scale-95 transition-colors"
                  onPress={clearAllNotifications}
                >
                  <Text class="text-xs font-medium text-muted-foreground">
                    {L("notifications.clearAll")}
                  </Text>
                </View>
              </If>
            </View>
          </View>

          {/* Clean Underline Tab Bar (Linear / GitHub Inbox pattern) */}
          <View class="px-4 border-b border-border/60 flex-row items-center gap-5">
            {FILTER_TABS.map((tab) => {
              const badgeCount = () =>
                tab.id === "unread"
                  ? unreadNotificationCount()
                  : tab.id === "alerts"
                    ? alertCount()
                    : 0;
              const isActive = () => filter() === tab.id;
              return (
                <View
                  role="button"
                  class="pb-2 flex-col items-center relative"
                  onPress={() => filter.set(tab.id)}
                >
                  <View class="flex-row items-center gap-1.5">
                    <Text
                      class={`text-xs ${
                        isActive()
                          ? "font-medium text-foreground"
                          : "font-normal text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {L(tab.labelKey)}
                    </Text>
                    <If when={badgeCount() > 0}>
                      <View class="px-1.5 py-0.5 rounded-full bg-secondary">
                        <Text class="text-xs font-medium text-muted-foreground">
                          {badgeCount()}
                        </Text>
                      </View>
                    </If>
                  </View>
                  <View
                    class={`h-0.5 w-full rounded-full mt-1.5 transition-all ${
                      isActive() ? "bg-foreground" : "bg-transparent"
                    }`}
                  />
                </View>
              );
            })}
          </View>

          {/* Subtle OS Notification Permission Banner (only when not yet granted) */}
          <If when={osNotificationPermission() === "default"}>
            <View class="px-4 py-2.5 bg-secondary/45 border-b border-border/60 flex-row items-center justify-between gap-2.5">
              <Text class="text-xs text-muted-foreground flex-1 leading-4">
                {L("notifications.enableOsHint")}
              </Text>
              <View
                role="button"
                class="px-2.5 py-1 rounded-lg bg-foreground active:scale-95 shrink-0"
                onPress={handleEnableOsNotifications}
              >
                <Text class="text-xs font-medium text-background">
                  {L("notifications.enableOsBtn")}
                </Text>
              </View>
            </View>
          </If>

          {/* Edge-to-edge Hairline-Divided Feed */}
          <Scroll class="flex-1" contentClass="flex-col">
            <If
              when={filteredItems().length > 0}
              else={
                <View class="py-16 px-8 items-center justify-center gap-2">
                  <View class="w-10 h-10 rounded-full bg-secondary/80 items-center justify-center">
                    <Icon name="bell" size={16} tone="muted" />
                  </View>
                  <Text class="text-sm font-medium text-foreground/85">
                    {L("notifications.empty")}
                  </Text>
                  <Text class="text-xs text-muted-foreground text-center leading-4">
                    {L("notifications.emptyHint")}
                  </Text>
                </View>
              }
            >
              <Each of={filteredItems()} key={(item) => item.id}>
                {(item) => {
                  const meta = () => categoryMeta(item().category);
                  const hasBody = () => Boolean(item().body);
                  return (
                    <View
                      role="button"
                      class={`px-4 py-3 border-b border-border/45 flex-row gap-3 transition-colors ${
                        hasBody() ? "items-start" : "items-center"
                      } ${
                        item().read
                          ? "bg-transparent hover:bg-secondary/40"
                          : "bg-accent/5 hover:bg-secondary/60"
                      }`}
                      onPress={() => {
                        markNotificationRead(item().id);
                        if (item().sessionId) {
                          props.onSelectSession(item().sessionId!);
                          props.onClose();
                        }
                      }}
                    >
                      {/* Fixed-width unread rail so every icon & title aligns strictly */}
                      <View class={`w-1.5 items-center justify-center shrink-0 ${hasBody() ? "mt-2.5" : ""}`}>
                        <If when={!item().read}>
                          <View
                            class="w-1.5 h-1.5 rounded-full"
                            style={{ backgroundColor: meta().dot }}
                          />
                        </If>
                      </View>

                      {/* Semantic circular category icon */}
                      <View
                        class={`w-7 h-7 rounded-full items-center justify-center shrink-0 ${
                          hasBody() ? "mt-0.5" : ""
                        } ${meta().bgClass}`}
                      >
                        <Icon name={meta().icon} size={13} tone={meta().tone} />
                      </View>

                      {/* Title + Timestamp + Optional Body */}
                      <View class="flex-1 min-w-0 flex-col gap-0.5">
                        <View class="flex-row items-center justify-between gap-2">
                          <Text
                            class={`text-sm flex-1 min-w-0 ${
                              item().read
                                ? "font-normal text-foreground/75"
                                : "font-medium text-foreground"
                            }`}
                            style={{ numberOfLines: 1 }}
                          >
                            {item().title}
                          </Text>
                          <View class="flex-row items-center gap-1.5 shrink-0">
                            <Text class="text-xs text-muted-foreground/75">
                              {(() => {
                                nowTick();
                                return formatNotificationRelativeTime(item().createdAt, props.locale());
                              })()}
                            </Text>
                            <View
                              role="button"
                              accessibilityLabel={L("common.close")}
                              class="w-5 h-5 rounded-md items-center justify-center hover:bg-muted active:scale-90"
                              onPress={() => dismissNotification(item().id)}
                            >
                              <Text class="text-xs text-muted-foreground/70">×</Text>
                            </View>
                          </View>
                        </View>
                        <If when={hasBody()}>
                          <Text
                            class="text-xs text-muted-foreground leading-4"
                            style={{ numberOfLines: 2 }}
                          >
                            {item().body}
                          </Text>
                        </If>
                      </View>
                    </View>
                  );
                }}
              </Each>
            </If>
          </Scroll>
        </View>
      </View>
    </If>
  );
}
