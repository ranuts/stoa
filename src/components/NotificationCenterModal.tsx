import { cleanup, computed, effect, keymap, safeArea, Scroll, signal, Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../i18n";
import {
  appNotifications,
  clearAllNotifications,
  formatNotificationRelativeTime,
  markAllNotificationsRead,
  markNotificationRead,
  osNotificationPermission,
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
} {
  if (cat === "reply") {
    return { icon: "sparkles", dot: "#28a948", bgClass: "bg-emerald-500/10" };
  }
  if (cat === "approval") {
    return { icon: "shield", dot: "#d97706", bgClass: "bg-amber-500/10" };
  }
  if (cat === "error") {
    return { icon: "zap", dot: "#ef4444", bgClass: "bg-red-500/10" };
  }
  if (cat === "task") {
    return { icon: "clock", dot: "#3b82f6", bgClass: "bg-sky-500/10" };
  }
  return { icon: "bell", dot: "#8a8a94", bgClass: "bg-secondary" };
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
            ? "bg-transparent items-end justify-start pt-12 pr-5"
            : "bg-black/35 justify-end"
        }`}
        style={{ zIndex: 110 }}
        onPress={props.onClose}
      >
        <View
          class={
            props.desktop
              ? "w-[376px] h-[440px] rounded-2xl bg-card border border-border/85 shadow-xl flex-col overflow-hidden"
              : "w-full h-[72%] rounded-t-2xl bg-card border-t border-border shadow-xl flex-col overflow-hidden"
          }
          style={!props.desktop ? { paddingBottom: Math.max(safeArea().bottom, 12) } : undefined}
          onPress={() => {}}
        >
          {/* Clean Linear / Vercel-style Header */}
          <View class="px-4 pt-3.5 pb-3 border-b border-border/60 flex-col gap-3">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <Text class="text-[13.5px] font-semibold tracking-tight text-foreground">
                  {L("notifications.title")}
                </Text>
                <If when={unreadNotificationCount() > 0}>
                  <View class="px-1.5 py-0.5 rounded-full bg-secondary border border-border/70">
                    <Text class="text-[10px] font-semibold text-foreground/80">
                      {unreadNotificationCount()}
                    </Text>
                  </View>
                </If>
              </View>
              <View class="flex-row items-center gap-1">
                <If when={unreadNotificationCount() > 0}>
                  <View
                    role="button"
                    class="px-2 py-1 rounded-md hover:bg-secondary active:scale-95 transition-colors"
                    onPress={markAllNotificationsRead}
                  >
                    <Text class="text-[11px] font-medium text-muted-foreground">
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
                    <Text class="text-[11px] font-medium text-muted-foreground">
                      {L("notifications.clearAll")}
                    </Text>
                  </View>
                </If>
              </View>
            </View>

            {/* Refined Segmented Filter Control (no heavy black pills) */}
            <View class="p-0.5 rounded-[10px] bg-secondary/85 border border-border/50 flex-row items-center">
              {FILTER_TABS.map((tab) => (
                <View
                  role="button"
                  class={`flex-1 py-1 rounded-[8px] items-center justify-center transition-all duration-150 ${
                    filter() === tab.id ? "bg-card shadow-xs" : "hover:bg-muted/40"
                  }`}
                  onPress={() => filter.set(tab.id)}
                >
                  <Text
                    class={`text-[11.5px] ${
                      filter() === tab.id
                        ? "font-medium text-foreground"
                        : "font-normal text-muted-foreground"
                    }`}
                  >
                    {L(tab.labelKey)}
                  </Text>
                </View>
              ))}
            </View>
          </View>

          {/* Subtle OS Notification Permission Banner (only when not yet granted) */}
          <If when={osNotificationPermission() === "default"}>
            <View class="px-4 py-2.5 bg-secondary/45 border-b border-border/60 flex-row items-center justify-between gap-2.5">
              <Text class="text-[11px] text-muted-foreground flex-1 leading-4">
                {L("notifications.enableOsHint")}
              </Text>
              <View
                role="button"
                class="px-2.5 py-1 rounded-lg bg-foreground active:scale-95 shrink-0"
                onPress={handleEnableOsNotifications}
              >
                <Text class="text-[11px] font-medium text-background">
                  {L("notifications.enableOsBtn")}
                </Text>
              </View>
            </View>
          </If>

          {/* Notification Feed (explicit flex-1 inside fixed-height card so Scroll never collapses) */}
          <Scroll class="flex-1" contentClass="px-2.5 py-2 flex-col gap-1">
            <If
              when={filteredItems().length > 0}
              else={
                <View class="py-16 px-6 items-center justify-center gap-2">
                  <View class="w-10 h-10 rounded-full bg-secondary/80 items-center justify-center">
                    <Icon name="bell" size={16} tone="muted" />
                  </View>
                  <Text class="text-[12.5px] font-medium text-foreground/80">
                    {L("notifications.empty")}
                  </Text>
                  <Text class="text-[11px] text-muted-foreground text-center leading-4">
                    {L("notifications.emptyHint")}
                  </Text>
                </View>
              }
            >
              <Each of={filteredItems()} key={(item) => item.id}>
                {(item) => {
                  const meta = () => categoryMeta(item().category);
                  return (
                    <View
                      role="button"
                      class={`px-3 py-2.5 rounded-xl transition-colors active:scale-[0.99] flex-row items-start gap-2.5 ${
                        item().read
                          ? "bg-transparent hover:bg-secondary/60"
                          : "bg-secondary/55 hover:bg-secondary/85"
                      }`}
                      onPress={() => {
                        markNotificationRead(item().id);
                        if (item().sessionId) {
                          props.onSelectSession(item().sessionId!);
                          props.onClose();
                        }
                      }}
                    >
                      <View
                        class={`w-7 h-7 rounded-lg items-center justify-center shrink-0 mt-0.5 ${meta().bgClass}`}
                      >
                        <Icon name={meta().icon} size={13} tone="foreground" />
                      </View>
                      <View class="flex-1 min-w-0 flex-col gap-0.5">
                        <View class="flex-row items-center justify-between gap-2">
                          <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                            <If when={!item().read}>
                              <View
                                class="w-1.5 h-1.5 rounded-full shrink-0"
                                style={{ backgroundColor: meta().dot }}
                              />
                            </If>
                            <Text
                              class={`text-[12.5px] flex-1 min-w-0 ${
                                item().read
                                  ? "font-normal text-foreground/80"
                                  : "font-medium text-foreground"
                              }`}
                              style={{ numberOfLines: 1 }}
                            >
                              {item().title}
                            </Text>
                          </View>
                          <Text class="text-[10.5px] text-muted-foreground/80 shrink-0">
                            {(() => {
                              nowTick();
                              return formatNotificationRelativeTime(item().createdAt, props.locale());
                            })()}
                          </Text>
                        </View>
                        <If when={Boolean(item().body)}>
                          <Text
                            class="text-[11.5px] text-muted-foreground leading-4"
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
