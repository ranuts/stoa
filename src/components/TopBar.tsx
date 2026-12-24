import { Text, View } from "nsh";
import type { UiStrings } from "../i18n";
import { getMonoFontFamily } from "../theme";
import { Icon } from "./Icon";

export interface TopBarProps {
  t: () => UiStrings;
  desktop: boolean;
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
  onOpenSettings: () => void;
}

export function TopBar(props: TopBarProps) {
  return (
    <View class="px-5 pt-10 pb-2.5 flex-row items-center justify-between gap-2">
      <View class="flex-1 min-w-0 flex-row items-center gap-2">
        <View
          role="button"
          accessibilityLabel="Toggle Sidebar"
          class="w-7 h-7 rounded-[10px] bg-muted/70 hover:bg-muted active:scale-[0.93] items-center justify-center transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onToggleSidebar}
        >
          <Icon name="panel-left" size={14} tone="foreground" />
        </View>

        <If when={!props.isEmptyThread()}>
          <Text class="text-[13px] font-medium text-foreground px-1" style={{ numberOfLines: 1 }}>
            {props.sessionTitle()}
          </Text>
        </If>

        <If when={props.isGenerating()}>
          <View class="px-2 py-0.5 rounded-[8px] bg-muted flex-row items-center gap-1.5">
            <View class="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: "#0a6cff" }} />
            <Text class="text-[11px] text-muted-foreground">
              {props.t().streamingLabel}
              {props.progressDots()}
            </Text>
          </View>
        </If>
      </View>

      <View class="flex-row items-center gap-2">
        <If when={props.engineRssMb() !== null}>
          <View
            role="button"
            class="px-2 py-1 rounded-[8px] bg-secondary border border-border hover:bg-muted/70 transition-colors"
            onPress={props.onOpenModels}
          >
            <Text
              class="text-[11px] text-muted-foreground"
              style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
            >
              {((props.engineRssMb() ?? 0) / 1024).toFixed(1)} GB RAM
            </Text>
          </View>
        </If>

        <If when={Boolean(props.contextOccupancyLabel())}>
          <View
            role="button"
            class="px-2 py-1 rounded-[8px] bg-secondary border border-border hover:bg-muted/70 transition-colors"
            onPress={props.onOpenAdvanced}
          >
            <Text
              class="text-[11px] text-muted-foreground"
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
            class={`w-7 h-7 rounded-[8px] border items-center justify-center transition-all duration-150 active:scale-[0.93] focus-visible:ring-2 focus-visible:ring-ring ${
              props.workspacePanelOpen()
                ? "bg-primary border-primary"
                : "bg-secondary border-border hover:bg-muted/70"
            }`}
            onPress={props.onToggleWorkspacePanel}
          >
            <Icon
              name="folder"
              size={14}
              tone={props.workspacePanelOpen() ? "primary-foreground" : "muted"}
            />
          </View>
        </If>

        <View
          role="button"
          accessibilityLabel="Settings"
          class={`w-7 h-7 rounded-[8px] border items-center justify-center transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
            props.settingsActive()
              ? "bg-primary border-primary"
              : "bg-secondary border-border hover:bg-muted/70"
          }`}
          onPress={props.onOpenSettings}
        >
          <Icon
            name="settings"
            size={14}
            tone={props.settingsActive() ? "primary-foreground" : "muted"}
          />
        </View>
      </View>
    </View>
  );
}
