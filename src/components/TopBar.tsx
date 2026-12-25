import { cleanup, effect, keymap, safeArea, signal, Text, View } from "nsh";
import { Input, Tooltip } from "nsh/base";
import type { UiStrings } from "../i18n";
import { detectPlatform } from "../platform";
import { Icon } from "./Icon";

export interface TopBarProps {
  t: () => UiStrings;
  desktop: boolean;
  sidebarOpen?: () => boolean;
  isEmptyThread: () => boolean;
  sessionTitle: () => string;
  isGenerating: () => boolean;
  progressDots: () => string;
  engineRssMb: () => number | null;
  contextOccupancyLabel: () => string;
  workspaceDir: () => string;
  hasRightDockContent?: () => boolean;
  workspacePanelOpen: () => boolean;
  settingsActive: () => boolean;
  remoteDeviceName?: () => string | null;
  remoteDeviceCount?: () => number;
  remoteConnected?: () => boolean;
  unreadNotifications?: () => number;
  onOpenNotifications?: () => void;
  onOpenDeviceSwitcher?: () => void;
  onOpenRemoteScreen?: () => void;
  onToggleSidebar: () => void;
  onOpenModels: () => void;
  onOpenAdvanced: () => void;
  onToggleWorkspacePanel: () => void;
  mainView?: () => "chat" | "scheduled";
  onNewThread?: () => void;
  onExportMarkdown?: () => void;
  onRenameSession?: (title: string) => void;
  onOpenSettings: () => void;
}

export function TopBar(props: TopBarProps) {
  const exported = signal(false);
  const editingTitle = signal(false);
  const titleDraft = signal("");
  let lastTitleClick = 0;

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
  const isMac = detectPlatform() === "macos";
  const needsTrafficLightPad = () => props.desktop && isMac && !props.sidebarOpen?.();
  const isScheduledView = () => props.mainView?.() === "scheduled";

  return (
    <View
      class={`${props.desktop ? "pt-2.5 pr-5" : "pr-3"} pb-1.5 ${
        needsTrafficLightPad() ? "pl-[78px]" : props.desktop ? "pl-5" : "pl-3"
      }`}
      style={!props.desktop ? { paddingTop: Math.max(safeArea().top, 12) } : undefined}
    >
      <View class={`${props.desktop ? "h-8" : "h-10"} flex-row items-center justify-between gap-2`}>
      <View class="flex-1 min-w-0 flex-row items-center gap-1.5">
        <View
          role="button"
          accessibilityLabel="Toggle Sidebar"
          tooltip={<Tooltip>{props.sidebarOpen?.() ? (isMac ? "Hide sidebar (⌘\\)" : "Hide sidebar (Ctrl+\\)") : (isMac ? "Show sidebar (⌘\\)" : "Show sidebar (Ctrl+\\)")}</Tooltip>}
          class={`${props.desktop ? "w-7 h-7" : "w-10 h-10"} rounded-lg hover:bg-muted/70 active:scale-95 items-center justify-center transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring`}
          onPress={props.onToggleSidebar}
        >
          <Icon name="panel-left" size={props.desktop ? 15 : 17} tone="muted" />
        </View>

        <If when={!props.sidebarOpen?.() && Boolean(props.onNewThread)}>
          <View
            role="button"
            accessibilityLabel={props.t().newThread}
            tooltip={<Tooltip>{props.t().newThread} ({isMac ? "⌘N" : "Ctrl+N"})</Tooltip>}
            class={`${props.desktop ? "w-7 h-7" : "w-10 h-10"} rounded-lg hover:bg-muted/70 active:scale-95 items-center justify-center transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring`}
            onPress={props.onNewThread}
          >
            <Icon name="pen-line" size={props.desktop ? 14 : 16} tone="muted" />
          </View>
        </If>

        <If when={!isScheduledView() && !props.isEmptyThread()}>
          <If
            when={editingTitle()}
            else={
              <View
                role="button"
                tooltip={<Tooltip>{props.t().renameThread}</Tooltip>}
                class="group px-2 py-0.5 rounded-md hover:bg-muted/60 transition-colors max-w-md min-w-0 shrink flex-row items-center gap-1.5 focus-visible:ring-2 focus-visible:ring-ring"
                onPress={() => {
                  if (!props.onRenameSession) return;
                  if (props.desktop) {
                    titleDraft.set(props.sessionTitle());
                    editingTitle.set(true);
                    return;
                  }
                  const now = Date.now();
                  if (now - lastTitleClick < 340) {
                    lastTitleClick = 0;
                    titleDraft.set(props.sessionTitle());
                    editingTitle.set(true);
                    return;
                  }
                  lastTitleClick = now;
                }}
              >
                <Text
                  class="text-sm font-medium text-foreground/90"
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
                class="flex-1 text-[13px] font-medium text-foreground bg-transparent border-0"
                value={titleDraft()}
                onChange={(e) => titleDraft.set(e.value)}
                onBlur={commitTitle}
                onSubmit={commitTitle}
              />
              <View role="button" class="px-1" onPress={commitTitle}>
                <Text class="text-[11px] font-semibold text-accent">✓</Text>
              </View>
            </View>
          </If>
        </If>

        {/* Keep TopBar calm during active generation (live status lives in MessageList & Sidebar dot) */}
      </View>

      <View class="flex-row items-center gap-1">
        <If when={props.desktop && (Boolean(props.workspaceDir()) || Boolean(props.hasRightDockContent?.()))}>
          <View
            role="button"
            accessibilityLabel="Toggle Workspace Dock"
            tooltip={<Tooltip>{props.t().workspaceFolder}</Tooltip>}
            class={`w-7 h-7 rounded-lg items-center justify-center transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
              props.workspacePanelOpen() ? "bg-muted" : "hover:bg-muted/70"
            }`}
            onPress={props.onToggleWorkspacePanel}
          >
            <Icon
              name="folder"
              size={14}
              tone={props.workspacePanelOpen() ? "foreground" : "muted"}
            />
          </View>
        </If>

        <If when={!props.isEmptyThread() && Boolean(props.onExportMarkdown)}>
          <View
            role="button"
            accessibilityLabel={props.t().exportMd}
            tooltip={<Tooltip>{props.t().exportMd}</Tooltip>}
            class={`h-7 px-2 rounded-lg flex-row items-center gap-1 active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
              exported() ? "bg-accent/10" : "hover:bg-muted/70"
            }`}
            onPress={() => {
              props.onExportMarkdown?.();
              exported.set(true);
              setTimeout(() => exported.set(false), 1600);
            }}
          >
            <If when={exported()} else={<Icon name="share" size={13} tone="muted" />}>
              <Text class="text-xs font-medium text-accent">✓</Text>
            </If>
            <If when={exported()}>
              <Text class="text-xs font-medium text-accent">{props.t().copied}</Text>
            </If>
          </View>
        </If>

        {/* Mobile Desktop Device Switcher pill (when 1+ desktops paired) */}
        <If when={!props.desktop && Boolean(props.remoteDeviceName?.()) && Boolean(props.onOpenDeviceSwitcher)}>
          <View
            role="button"
            accessibilityLabel="Switch Desktop Device"
            class="h-9 px-2.5 rounded-lg bg-secondary/90 hover:bg-muted active:scale-95 flex-row items-center gap-1.5 transition-all duration-150"
            onPress={props.onOpenDeviceSwitcher}
          >
            <View
              class={`w-1.5 h-1.5 rounded-full ${
                props.remoteConnected?.() ? "bg-emerald-500" : "bg-amber-500"
              }`}
            />
            <Text
              class="text-xs font-medium text-foreground max-w-[96px]"
              style={{ numberOfLines: 1 }}
            >
              {props.remoteDeviceName?.()}
            </Text>
            <Icon name="chevron-down" size={11} tone="muted" />
          </View>
        </If>

        {/* Mobile Remote Screen button when paired with Desktop */}
        <If when={!props.desktop && Boolean(props.remoteConnected?.()) && Boolean(props.onOpenRemoteScreen)}>
          <View
            role="button"
            accessibilityLabel="Remote Screen"
            class="w-9 h-9 rounded-lg bg-secondary/90 hover:bg-muted active:scale-95 items-center justify-center transition-all duration-150"
            onPress={props.onOpenRemoteScreen}
          >
            <Icon name="terminal" size={15} tone="foreground" />
          </View>
        </If>

        {/* Notification Center Bell button (all platforms) */}
        <If when={Boolean(props.onOpenNotifications)}>
          <View
            role="button"
            accessibilityLabel="Notifications"
            tooltip={<Tooltip>Notifications</Tooltip>}
            class={`relative ${props.desktop ? "w-7 h-7" : "w-9 h-9"} rounded-lg items-center justify-center hover:bg-muted/70 active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring`}
            onPress={props.onOpenNotifications}
          >
            <Icon name="bell" size={props.desktop ? 14 : 16} tone="muted" />
            <If when={(props.unreadNotifications?.() ?? 0) > 0}>
              <View class="absolute top-0.5 right-0.5 min-w-[14px] h-[14px] px-1 rounded-full bg-accent items-center justify-center">
                <Text class="text-[9px] font-bold text-accent-foreground">
                  {(props.unreadNotifications?.() ?? 0) > 9
                    ? "9+"
                    : String(props.unreadNotifications?.() ?? 0)}
                </Text>
              </View>
            </If>
          </View>
        </If>

        {/* Only show top-right Settings icon when sidebar is collapsed (avoid duplicate Settings icons) */}
        <If when={!props.sidebarOpen?.()}>
          <View
            role="button"
            accessibilityLabel="Settings"
            tooltip={<Tooltip>{props.t().settingsLabel} ({isMac ? "⌘," : "Ctrl+,"})</Tooltip>}
            class={`${props.desktop ? "w-7 h-7" : "w-10 h-10"} rounded-lg items-center justify-center transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
              props.settingsActive() ? "bg-muted" : "hover:bg-muted/70"
            }`}
            onPress={props.onOpenSettings}
          >
            <Icon
              name="settings"
              size={props.desktop ? 14 : 16}
              tone={props.settingsActive() ? "foreground" : "muted"}
            />
          </View>
        </If>
      </View>
      </View>
    </View>
  );
}
