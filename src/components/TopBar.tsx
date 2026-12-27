import { cleanup, effect, keymap, safeArea, signal, Text, View } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { tr, type Locale, type UiStrings } from "../i18n";
import { hapticSelection } from "../mobile-haptics";
import { friendlyModelName } from "../model-names";
import { isWebPlatform, openDownloadPage } from "../platform";
import { Icon } from "./Icon";

export interface TopBarProps {
  t: () => UiStrings;
  locale?: () => Locale;
  sidebarOpen?: () => boolean;
  isEmptyThread: () => boolean;
  sessionTitle: () => string;
  /** The shown thread is stopped at a question or an approval. */
  isWaiting?: () => boolean;
  /** Something outside the shown thread wants a look; marks the menu button. */
  hasNews?: () => boolean;
  settingsActive: () => boolean;
  remoteDeviceName?: () => string | null;
  remoteDeviceCount?: () => number;
  remoteConnected?: () => boolean;
  modelLabel?: () => string;
  isModelReady?: () => boolean;
  unreadNotifications?: () => number;
  onOpenNotifications?: () => void;
  onOpenDeviceSwitcher?: () => void;
  remoteModelLabel?: () => string;
  onOpenRemoteModels?: () => void;
  onOpenRemoteScreen?: () => void;
  onToggleSidebar: () => void;
  onOpenModels: () => void;
  onOpenNetwork?: () => void;
  onNewThread?: () => void;
  onRenameSession?: (title: string) => void;
  onOpenSettings: () => void;
}

export function TopBar(props: TopBarProps) {
  const editingTitle = signal(false);
  const titleDraft = signal("");

  const commitTitle = () => {
    const next = titleDraft().trim();
    editingTitle.set(false);
    if (next && next !== props.sessionTitle()) {
      props.onRenameSession?.(next);
    }
  };

  effect(() => {
    if (!editingTitle()) return;
    const offEsc = keymap.bind(
      "escape",
      () => {
        editingTitle.set(false);
      },
      { when: "always", overFocused: true },
    );
    cleanup(offEsc);
  });
  const isWeb = isWebPlatform();
  /** The first screen has its own button for this in the middle. */
  const showsModelPill = () =>
    Boolean(props.isModelReady?.()) || !props.isEmptyThread();

  return (
    <View
      class={isWeb ? "pt-2.5 px-5 pb-1.5" : "px-3 pb-1.5"}
      style={!isWeb ? { paddingTop: Math.max(safeArea().top, 12) } : undefined}
    >
      <View class={`${isWeb ? "h-8" : "h-11"} flex-row items-center justify-between gap-2`}>
      <If
        when={isWeb}
        else={
          /* Mobile Native TopBar: [menu] [title] [new] */
          <>
            <View class="flex-row items-center gap-1">
              <View
                role="button"
                accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.toggleSidebar")}
                class="relative w-11 h-11 rounded-full active:bg-muted items-center justify-center transition-colors"
                onPress={() => {
                  hapticSelection();
                  props.onToggleSidebar();
                }}
              >
                <Icon name="menu" size={22} tone="foreground" />
                <If when={Boolean(props.hasNews?.())}>
                  <View class="absolute top-2 right-2 w-2 h-2 rounded-full bg-accent" />
                </If>
              </View>
            </View>

            <View class="flex-1 min-w-0 items-center justify-center px-1">
              <If
                when={Boolean(props.remoteDeviceName?.())}
                else={
              <If when={showsModelPill()}>
              <View
                role="button"
                accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.switchModelOrDesktop")}
                class="h-10 px-3 rounded-full bg-card border border-border/80 active:bg-muted active:scale-95 flex-row items-center gap-1.5 max-w-full overflow-hidden transition-all"
                onPress={() => {
                  hapticSelection();
                  if (props.isModelReady?.()) {
                    props.onOpenModels();
                  } else if (props.onOpenNetwork) {
                    props.onOpenNetwork();
                  } else {
                    props.onOpenModels();
                  }
                }}
              >
                <View
                  class={`w-2 h-2 rounded-full shrink-0 ${
                    props.isModelReady?.() ? "bg-emerald-500" : "bg-accent"
                  }`}
                />
                <Text
                  class="text-xs font-semibold text-foreground shrink"
                  style={{ numberOfLines: 1 }}
                >
                  {props.isModelReady?.()
                    ? friendlyModelName(props.modelLabel?.() ?? "") || "Stoa"
                    : tr(props.locale?.() ?? "en", "mobileOnboard.connectPill")}
                </Text>
                <Icon name="chevron-down" size={12} tone="muted" />
              </View>
              </If>
                }
              >
                <View
                  role="button"
                  accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.chooseDesktopModel")}
                  class="h-11 px-3 rounded-xl active:bg-muted/70 items-center justify-center max-w-full transition-colors"
                  onPress={() => {
                    hapticSelection();
                    if (props.remoteConnected?.()) props.onOpenRemoteModels?.();
                    else props.onOpenNetwork?.();
                  }}
                >
                  <Text class="text-base font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                    {props.isEmptyThread() ? props.t().newThread : props.sessionTitle()}
                  </Text>
                  <View class="flex-row items-center gap-1.5 max-w-full">
                    <View
                      class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        props.remoteConnected?.() && !props.isWaiting?.() ? "bg-emerald-500" : "bg-amber-500"
                      }`}
                    />
                    <Text class="text-xs text-muted-foreground shrink" style={{ numberOfLines: 1 }}>
                      {!props.remoteConnected?.()
                        ? tr(props.locale?.() ?? "en", "mobileHub.desktopOfflineBar", {
                            name: props.remoteDeviceName?.() ?? "",
                          })
                        : props.isWaiting?.()
                          ? tr(props.locale?.() ?? "en", "mobileHub.sidebarNeedsApproval")
                          : props.remoteModelLabel?.()}
                    </Text>
                    <Icon name="chevron-down" size={11} tone="muted" />
                  </View>
                </View>
              </If>
            </View>

            <If when={!props.isEmptyThread()} else={<View class="w-11" />}>
              <View
                role="button"
                accessibilityLabel={props.t().newThread}
                class="w-11 h-11 rounded-full active:bg-muted items-center justify-center transition-colors"
                onPress={() => {
                  hapticSelection();
                  props.onNewThread?.();
                }}
              >
                <Icon name="pen-line" size={19} tone="foreground" />
              </View>
            </If>
          </>
        }
      >
      <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
        <View
          role="button"
          accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.toggleSidebar")}
          tooltip={
            <Tooltip>
              {tr(
                props.locale?.() ?? "en",
                props.sidebarOpen?.() ? "topbar.hideSidebar" : "topbar.showSidebar",
              )}{" "}
              (Ctrl+\)
            </Tooltip>
          }
          class="w-10 h-10 rounded-lg hover:bg-muted/70 active:scale-95 items-center justify-center transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onToggleSidebar}
        >
          <Icon name="panel-left" size={17} tone="muted" />
        </View>

        <If when={!props.sidebarOpen?.() && Boolean(props.onNewThread)}>
          <View
            role="button"
            accessibilityLabel={props.t().newThread}
            tooltip={<Tooltip>{props.t().newThread} (Ctrl+N)</Tooltip>}
            class="w-10 h-10 rounded-lg hover:bg-muted/70 active:scale-95 items-center justify-center transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={props.onNewThread}
          >
            <Icon name="pen-line" size={16} tone="muted" />
          </View>
        </If>

        <If when={!props.isEmptyThread()}>
          <If
            when={editingTitle()}
            else={
              <View
                role="button"
                tooltip={<Tooltip>{props.t().renameThread}</Tooltip>}
                class="group px-2 py-0.5 rounded-md hover:bg-muted/60 transition-colors max-w-md min-w-0 shrink flex-row items-center gap-1.5 focus-visible:ring-2 focus-visible:ring-ring"
                onPress={() => {
                  if (!props.onRenameSession) return;
                  titleDraft.set(props.sessionTitle());
                  editingTitle.set(true);
                }}
              >
                <Text
                  class="min-w-0 shrink text-sm font-medium text-foreground/90"
                  style={{ numberOfLines: 1 }}
                >
                  {props.sessionTitle()}
                </Text>
                <If when={Boolean(props.onRenameSession)}>
                  <View class="opacity-0 group-hover:opacity-60 transition-opacity">
                    <Icon name="pen-line" size={11} tone="muted" />
                  </View>
                </If>
              </View>
            }
          >
            <View
              class="px-2 py-0.5 rounded-lg bg-card border border-accent flex-row items-center gap-1.5 max-w-sm flex-1"
              onKeyDown={(e) => {
                if (e.key === "Escape") editingTitle.set(false);
              }}
            >
              <Input
                autoFocus
                class="flex-1 text-sm font-medium text-foreground bg-transparent border-0 placeholder:text-muted-foreground"
                value={titleDraft()}
                onChange={(e) => titleDraft.set(e.value)}
                onBlur={commitTitle}
                onSubmit={commitTitle}
              />
              <View role="button" class="px-1" onPress={commitTitle}>
                <Text class="text-xs font-semibold text-accent">✓</Text>
              </View>
            </View>
          </If>
        </If>

        {/* Keep TopBar calm during active generation (live status lives in MessageList & Sidebar dot) */}
      </View>

      <View class="flex-row items-center gap-1">
        {/* Which computer this page is paired with */}
        <If when={Boolean(props.remoteDeviceName?.()) && Boolean(props.onOpenDeviceSwitcher)}>
          <View
            role="button"
            accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.switchDesktopDevice")}
            class="h-10 px-2.5 rounded-lg bg-secondary/90 hover:bg-muted active:scale-95 flex-row items-center gap-1.5 transition-all duration-150"
            onPress={props.onOpenDeviceSwitcher}
          >
            <View
              class={`w-1.5 h-1.5 rounded-full ${
                props.remoteConnected?.() ? "bg-emerald-500" : "bg-amber-500"
              }`}
            />
            <Text
              class="text-xs font-medium text-foreground max-w-24"
              style={{ numberOfLines: 1 }}
            >
              {props.remoteDeviceName?.()}
            </Text>
            <Icon name="chevron-down" size={11} tone="muted" />
          </View>
        </If>

        {/* The paired computer's screen */}
        <If when={Boolean(props.remoteConnected?.()) && Boolean(props.onOpenRemoteScreen)}>
          <View
            role="button"
            accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.remoteScreen")}
            class="w-10 h-10 rounded-lg bg-secondary/90 hover:bg-muted active:scale-95 items-center justify-center transition-all duration-150"
            onPress={props.onOpenRemoteScreen}
          >
            <Icon name="terminal" size={15} tone="foreground" />
          </View>
        </If>

        {/* Prominent native app download pill in Web mode */}
        <If when={isWeb}>
          <View
            role="button"
            accessibilityLabel={tr(props.locale?.() ?? "en", "web.getNativeApp")}
            class="h-7 px-2.5 rounded-full bg-card border border-border/80 hover:bg-muted/80 active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring mr-1"
            onPress={openDownloadPage}
          >
            <Icon name="download" size={12} tone="foreground" />
            <Text class="text-xs font-medium text-foreground">
              {tr(props.locale?.() ?? "en", "web.getNativeApp")}
            </Text>
          </View>
        </If>

        {/* Notification Center Bell button (all platforms) — sleek cutout dot badge */}
        <If when={Boolean(props.onOpenNotifications)}>
          <View
            role="button"
            accessibilityLabel={props.t().notificationsLabel}
            tooltip={<Tooltip>{props.t().notificationsLabel}</Tooltip>}
            class="relative w-10 h-10 rounded-lg items-center justify-center hover:bg-muted/70 active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={props.onOpenNotifications}
          >
            <Icon name="bell" size={16} tone="muted" />
            <If when={(props.unreadNotifications?.() ?? 0) > 0}>
              <View
                class="absolute top-2 right-2 w-2 h-2 rounded-full bg-accent border border-background"
              />
            </If>
          </View>
        </If>

        {/* Only show top-right Settings icon when sidebar is collapsed (avoid duplicate Settings icons) */}
        <If when={!props.sidebarOpen?.()}>
          <View
            role="button"
            accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.settings")}
            tooltip={<Tooltip>{props.t().settingsLabel} (Ctrl+,)</Tooltip>}
            class={`w-10 h-10 rounded-lg items-center justify-center transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
              props.settingsActive() ? "bg-muted" : "hover:bg-muted/70"
            }`}
            onPress={props.onOpenSettings}
          >
            <Icon
              name="settings"
              size={16}
              tone={props.settingsActive() ? "foreground" : "muted"}
            />
          </View>
        </If>
      </View>
      </If>
      </View>
    </View>
  );
}
