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
import { Icon } from "./Icon";

export interface NotificationCenterModalProps {
  open: () => boolean;
  desktop: boolean;
  locale: () => Locale;
  onSelectSession: (sessionId: string) => void;
  onClose: () => void;
  onNotice?: (msg: string) => void;
}

type FilterMode = "all" | "unread" | "alerts";

function categoryDotColor(cat: NotificationCategory): string {
  if (cat === "reply") return "#28a948";
  if (cat === "approval") return "#d97706";
  if (cat === "error") return "#ef4444";
  if (cat === "task") return "#3b82f6";
  return "#8a8a94";
}

export function NotificationCenterModal(props: NotificationCenterModalProps) {
  const filter = signal<FilterMode>("all");
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const filteredItems = computed<AppNotificationItem[]>(() => {
    const all = appNotifications();
    const mode = filter();
    if (mode === "unread") return all.filter((n) => !n.read);
    if (mode === "alerts") return all.filter((n) => n.category === "error" || n.category === "approval");
    return all;
  });

  effect(() => {
    if (!props.open()) return;
    const offEsc = keymap.bind(
      "escape",
      () => {
        props.onClose();
      },
      { when: "always", overFocused: true },
    );
    cleanup(offEsc);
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
          props.desktop ? "bg-black/15 items-end justify-start pt-12 pr-5" : "bg-black/45 justify-end"
        }`}
        style={{ zIndex: 110 }}
        onPress={props.onClose}
      >
        <View
          class={
            props.desktop
              ? "w-[390px] max-h-[540px] rounded-2xl bg-card border border-border/90 shadow-lg flex-col overflow-hidden"
              : "w-full max-h-[82%] rounded-t-2xl bg-card border-t border-border shadow-lg flex-col overflow-hidden"
          }
          style={!props.desktop ? { paddingBottom: Math.max(safeArea().bottom, 16) } : undefined}
          onPress={() => {}}
        >
          {/* Header */}
          <View class="px-4 pt-3.5 pb-2.5 border-b border-border/70 flex-col gap-2.5">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-2">
                <Icon name="bell" size={14} tone="foreground" />
                <Text class="text-sm font-semibold text-foreground">
                  {L("notifications.title")}
                </Text>
                <If when={unreadNotificationCount() > 0}>
                  <View class="px-1.5 py-0.5 rounded-full bg-accent/15">
                    <Text class="text-[10.5px] font-semibold text-accent">
                      {unreadNotificationCount()}
                    </Text>
                  </View>
                </If>
              </View>
              <View class="flex-row items-center gap-1.5">
                <If when={unreadNotificationCount() > 0}>
                  <View
                    role="button"
                    class="px-2 py-1 rounded-md hover:bg-muted/80 active:scale-95"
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
                    class="px-2 py-1 rounded-md hover:bg-muted/80 active:scale-95"
                    onPress={clearAllNotifications}
                  >
                    <Text class="text-[11px] font-medium text-muted-foreground">
                      {L("notifications.clearAll")}
                    </Text>
                  </View>
                </If>
              </View>
            </View>

            {/* Filter Pills */}
            <View class="flex-row items-center gap-1.5">
              {(
                [
                  { id: "all" as const, label: L("notifications.filterAll") },
                  { id: "unread" as const, label: L("notifications.filterUnread") },
                  { id: "alerts" as const, label: L("notifications.filterAlerts") },
                ] as const
              ).map((tab) => (
                <View
                  role="button"
                  class={`px-2.5 py-1 rounded-full transition-colors active:scale-95 ${
                    filter() === tab.id
                      ? "bg-foreground"
                      : "bg-secondary hover:bg-muted"
                  }`}
                  onPress={() => filter.set(tab.id)}
                >
                  <Text
                    class={`text-[11px] font-medium ${
                      filter() === tab.id ? "text-background" : "text-muted-foreground"
                    }`}
                  >
                    {tab.label}
                  </Text>
                </View>
              ))}
            </View>
          </View>

          {/* Optional OS Notification Permission Prompt */}
          <If when={osNotificationPermission() === "default"}>
            <View class="px-4 py-2.5 bg-accent/8 border-b border-border/60 flex-row items-center justify-between gap-2">
              <Text class="text-[11.5px] text-foreground/90 flex-1">
                {L("notifications.enableOsHint")}
              </Text>
              <View
                role="button"
                class="px-2.5 py-1 rounded-lg bg-primary active:scale-95 shrink-0"
                onPress={handleEnableOsNotifications}
              >
                <Text class="text-[11px] font-medium text-primary-foreground">
                  {L("notifications.enableOsBtn")}
                </Text>
              </View>
            </View>
          </If>

          {/* Notification List */}
          <Scroll class="flex-1" contentClass="p-2 flex-col gap-1">
            <If
              when={filteredItems().length > 0}
              else={
                <View class="py-12 px-4 items-center justify-center gap-1.5">
                  <Icon name="bell" size={20} tone="muted" />
                  <Text class="text-xs font-medium text-muted-foreground">
                    {L("notifications.empty")}
                  </Text>
                </View>
              }
            >
              <Each of={filteredItems()} key={(item) => item.id}>
                {(item) => (
                  <View
                    role="button"
                    class={`px-3 py-2.5 rounded-xl border transition-colors active:scale-[0.99] flex-row items-start gap-2.5 ${
                      item().read
                        ? "bg-transparent border-transparent hover:bg-secondary/60"
                        : "bg-secondary/75 border-border/60 hover:bg-secondary"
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
                      class="w-2 h-2 rounded-full mt-1.5 shrink-0"
                      style={{ backgroundColor: categoryDotColor(item().category) }}
                    />
                    <View class="flex-1 min-w-0 flex-col gap-0.5">
                      <View class="flex-row items-center justify-between gap-2">
                        <Text
                          class={`text-[12.5px] flex-1 min-w-0 ${
                            item().read
                              ? "font-normal text-foreground/80"
                              : "font-semibold text-foreground"
                          }`}
                          style={{ numberOfLines: 1 }}
                        >
                          {item().title}
                        </Text>
                        <Text class="text-[10.5px] text-muted-foreground shrink-0">
                          {formatNotificationRelativeTime(item().createdAt, props.locale())}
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
                )}
              </Each>
            </If>
          </Scroll>
        </View>
      </View>
    </If>
  );
}
