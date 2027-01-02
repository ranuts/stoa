import { cleanup, computed, effect, safeArea, Scroll, signal, Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../i18n";
import {
  appNotifications,
  clearAllNotifications,
  dismissNotification,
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
import { GLASS_POPOVER_STYLE, glassPopoverSurfaceClass } from "./ui/glass";
import { isSwipeDownDismiss, Z_LAYER } from "./ui/layers";

export interface NotificationCenterModalProps {
  open: () => boolean;
  desktop: boolean;
  locale: () => Locale;
  onSelectSession: (sessionId: string) => void;
  onClose: () => void;
  onNotice?: (msg: string) => void;
}

type FilterMode = "all" | "unread";

const FILTER_TABS: ReadonlyArray<{ id: FilterMode; labelKey: I18nKey }> = [
  { id: "all", labelKey: "notifications.filterAll" },
  { id: "unread", labelKey: "notifications.filterUnread" },
];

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

function HeaderButton(p: { desktop: boolean; label: string; onPress: () => void }) {
  return (
    <View
      role="button"
      class={`${p.desktop ? "py-1" : "min-h-11 justify-center"} px-2 rounded-md hover:bg-secondary active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring`}
      onPress={p.onPress}
    >
      <Text class="text-xs font-medium text-muted-foreground">{p.label}</Text>
    </View>
  );
}

export function NotificationCenterModal(props: NotificationCenterModalProps) {
  const filter = signal<FilterMode>("all");
  const nowTick = signal(0);
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const filteredItems = computed<AppNotificationItem[]>(() =>
    filter() === "unread" ? appNotifications().filter((n) => !n.read) : appNotifications(),
  );

  effect(() => {
    if (!props.open()) return;
    nowTick.update((v) => v + 1);
    const tickTimer = setInterval(() => nowTick.update((v) => v + 1), 30_000);
    cleanup(() => {
      clearInterval(tickTimer);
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
        class={`absolute inset-0 ${props.desktop ? "items-end justify-start pt-12 pr-2" : "justify-end"}`}
        style={{ zIndex: Z_LAYER.NOTIFICATIONS }}
      >
        <View
          role="button"
          focusable={false}
          accessibilityLabel={L("common.close")}
          class={`absolute inset-0 ${props.desktop ? "bg-transparent" : "bg-black/35"}`}
          onPress={props.onClose}
        />
        <View
          role="dialog"
          accessibilityLabel={L("notifications.title")}
          focusable={false}
          accessible={false}
            class={
              props.desktop
                ? `w-96 h-96 flex-col ${glassPopoverSurfaceClass()}`
                : "w-full h-3/4 rounded-t-3xl bg-card/85 border-t border-white/50 dark:border-white/12 shadow-2xl flex-col overflow-hidden"
            }
            style={
              props.desktop
                ? GLASS_POPOVER_STYLE
                : {
                    ...GLASS_POPOVER_STYLE,
                    paddingLeft: safeArea().left,
                    paddingRight: safeArea().right,
                    paddingBottom: Math.max(safeArea().bottom, 12),
                  }
            }
          onPress={() => {}}
        >
          <View
            onPanEnd={
              !props.desktop
                ? (e) => {
                    if (!isSwipeDownDismiss(e)) return;
                    props.onClose();
                  }
                : undefined
            }
          >
            <If when={!props.desktop}>
              <View class="items-center pt-2.5 pb-1">
                <View class="w-9 h-1 rounded-full bg-border" />
              </View>
            </If>
            <View class="px-4 pt-3.5 pb-2.5 flex-row items-center justify-between gap-2">
              <Text class="text-sm font-semibold tracking-tight text-foreground">
                {L("notifications.title")}
              </Text>
              <View class="flex-row items-center gap-1">
                <If when={unreadNotificationCount() > 0}>
                  <HeaderButton
                    desktop={props.desktop}
                    label={L("notifications.markAllRead")}
                    onPress={markAllNotificationsRead}
                  />
                </If>
                <If when={appNotifications().length > 0}>
                  <HeaderButton
                    desktop={props.desktop}
                    label={L("notifications.clearAll")}
                    onPress={clearAllNotifications}
                  />
                </If>
              </View>
            </View>
          </View>

          <View role="tablist" class="px-4 border-b border-border/60 flex-row items-center gap-5">
            <Each of={FILTER_TABS} key={(tab) => tab.id}>
              {(tab) => {
                const isActive = () => filter() === tab().id;
                const label = () => {
                  const count = tab().id === "unread" ? unreadNotificationCount() : 0;
                  return count > 0 ? `${L(tab().labelKey)} ${count}` : L(tab().labelKey);
                };
                return (
                  <View
                    role="tab"
                    accessibilityLabel={label()}
                    accessibilityState={{ selected: isActive() }}
                    class={`${props.desktop ? "" : "min-h-11 justify-end"} flex-col items-center rounded-sm focus-visible:ring-2 focus-visible:ring-ring`}
                    onPress={() => filter.set(tab().id)}
                  >
                    <Text
                      class={`text-xs ${
                        isActive()
                          ? "font-medium text-foreground"
                          : "text-muted-foreground hover:text-foreground"
                      }`}
                    >
                      {label()}
                    </Text>
                    <View
                      class={`h-0.5 w-full rounded-full mt-2 ${
                        isActive() ? "bg-foreground" : "bg-transparent"
                      }`}
                    />
                  </View>
                );
              }}
            </Each>
          </View>

          <If when={osNotificationPermission() === "default"}>
            <View class="px-4 py-2.5 bg-secondary/45 border-b border-border/60 flex-row items-center justify-between gap-2.5">
              <Text class="text-xs text-muted-foreground flex-1 leading-4">
                {L("notifications.enableOsHint")}
              </Text>
              <View
                role="button"
                class={`${props.desktop ? "py-1" : "min-h-11 justify-center"} px-2.5 rounded-lg bg-foreground active:scale-95 shrink-0 focus-visible:ring-2 focus-visible:ring-ring`}
                onPress={handleEnableOsNotifications}
              >
                <Text class="text-xs font-medium text-background">
                  {L("notifications.enableOsBtn")}
                </Text>
              </View>
            </View>
          </If>

          <Scroll class="flex-1" contentClass="flex-col">
            <If
              when={filteredItems().length > 0}
              else={
                <View class="py-16 px-8 items-center justify-center gap-2">
                  <View class="w-10 h-10 rounded-full bg-secondary/80 items-center justify-center">
                    <Icon name="bell" size={16} tone="muted" />
                  </View>
                  <Text class="text-sm font-medium text-foreground/85">
                    {L(filter() === "unread" ? "notifications.emptyUnread" : "notifications.empty")}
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
                      accessibilityActions={[{ name: "remove", label: L("notifications.remove") }]}
                      onAccessibilityAction={(e) => {
                        if (e.actionName === "remove") dismissNotification(item().id);
                      }}
                      class={`px-4 py-3 border-b border-border/45 flex-row gap-3 transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring ${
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
                            <Text class="text-xs text-muted-foreground">
                              {(() => {
                                nowTick();
                                return formatNotificationRelativeTime(item().createdAt, props.locale());
                              })()}
                            </Text>
                            <View
                              role="button"
                              accessibilityLabel={L("notifications.remove")}
                              class={`${props.desktop ? "w-5 h-5" : "w-11 h-11 -my-1.5 -mr-1.5"} rounded-md items-center justify-center hover:bg-muted active:scale-90 focus-visible:ring-2 focus-visible:ring-ring`}
                              onPress={() => dismissNotification(item().id)}
                            >
                              <Text class="text-xs text-muted-foreground">×</Text>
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
