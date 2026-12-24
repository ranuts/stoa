import { cleanup, effect, keymap, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { UiStrings } from "../i18n";
import { getMonoFontFamily } from "../theme";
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
  workspacePanelOpen: () => boolean;
  settingsActive: () => boolean;
  onToggleSidebar: () => void;
  onOpenModels: () => void;
  onOpenAdvanced: () => void;
  onToggleWorkspacePanel: () => void;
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
  return (
    <View class="px-5 pt-10 pb-2 flex-row items-center justify-between gap-2">
      <View class="flex-1 min-w-0 flex-row items-center gap-2">
        <View
          role="button"
          accessibilityLabel="Toggle Sidebar"
          class="w-7 h-7 rounded-[8px] hover:bg-muted/70 active:scale-[0.93] items-center justify-center transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onToggleSidebar}
        >
          <Icon name="panel-left" size={15} tone="muted" />
        </View>

        <If when={!props.isEmptyThread()}>
          <If
            when={editingTitle()}
            else={
              <View
                role="button"
                class="px-1.5 py-0.5 rounded-[6px] hover:bg-muted/60 transition-colors max-w-[420px]"
                onPress={() => {
                  const now = Date.now();
                  if (now - lastTitleClick < 340 && props.onRenameSession) {
                    lastTitleClick = 0;
                    titleDraft.set(props.sessionTitle());
                    editingTitle.set(true);
                    return;
                  }
                  lastTitleClick = now;
                }}
              >
                <Text
                  class="text-[13px] font-medium text-foreground/90"
                  style={{ numberOfLines: 1 }}
                >
                  {props.sessionTitle()}
                </Text>
              </View>
            }
          >
            <View
              class="px-2 py-0.5 rounded-[8px] bg-card border border-accent flex-row items-center gap-1.5 max-w-[380px] flex-1"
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

        <If when={props.isGenerating()}>
          <View class="px-2 py-0.5 rounded-full bg-muted/70 flex-row items-center gap-1.5">
            <View class="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: "#0a6cff" }} />
            <Text class="text-[11px] text-muted-foreground">
              {props.t().streamingLabel}
              {props.progressDots()}
            </Text>
          </View>
        </If>
      </View>

      <View class="flex-row items-center gap-1.5">
        <If when={props.engineRssMb() !== null}>
          <View
            role="button"
            class="px-2 py-1 rounded-[7px] hover:bg-muted/60 active:scale-[0.96] transition-all duration-150"
            onPress={props.onOpenModels}
          >
            <Text
              class="text-[11px] text-muted-foreground/80"
              style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
            >
              {((props.engineRssMb() ?? 0) / 1024).toFixed(1)} GB
            </Text>
          </View>
        </If>

        <If when={Boolean(props.contextOccupancyLabel())}>
          <View
            role="button"
            class="px-2 py-1 rounded-[7px] hover:bg-muted/60 active:scale-[0.96] transition-all duration-150"
            onPress={props.onOpenAdvanced}
          >
            <Text
              class="text-[11px] text-muted-foreground/80"
              style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
            >
              {props.contextOccupancyLabel()}
            </Text>
          </View>
        </If>

        <If when={props.desktop && Boolean(props.workspaceDir())}>
          <View
            role="button"
            accessibilityLabel="Toggle Workspace Dock"
            class={`w-7 h-7 rounded-[8px] items-center justify-center transition-all duration-150 active:scale-[0.93] focus-visible:ring-2 focus-visible:ring-ring ${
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
            class={`px-2 py-1 rounded-[7px] flex-row items-center gap-1 active:scale-[0.94] transition-all duration-150 ${
              exported() ? "bg-primary/10" : "hover:bg-muted/60"
            }`}
            onPress={() => {
              props.onExportMarkdown?.();
              exported.set(true);
              setTimeout(() => exported.set(false), 1600);
            }}
          >
            <If when={exported()} else={<Icon name="copy" size={13} tone="muted" />}>
              <Text class="text-[11px] font-semibold text-accent">✓</Text>
            </If>
            <Text
              class={`text-[11px] ${
                exported() ? "text-accent font-medium" : "text-muted-foreground/85"
              }`}
            >
              {exported() ? props.t().copied : props.t().exportMd}
            </Text>
          </View>
        </If>

        {/* Only show top-right Settings icon when sidebar is collapsed (avoid duplicate Settings icons) */}
        <If when={!props.sidebarOpen?.()}>
          <View
            role="button"
            accessibilityLabel="Settings"
            class={`w-7 h-7 rounded-[8px] items-center justify-center transition-all duration-150 active:scale-[0.93] focus-visible:ring-2 focus-visible:ring-ring ${
              props.settingsActive() ? "bg-muted" : "hover:bg-muted/70"
            }`}
            onPress={props.onOpenSettings}
          >
            <Icon
              name="settings"
              size={14}
              tone={props.settingsActive() ? "foreground" : "muted"}
            />
          </View>
        </If>
      </View>
    </View>
  );
}
