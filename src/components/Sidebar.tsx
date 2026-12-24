import { Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { HardwareProfile } from "../fit";
import type { UiStrings } from "../i18n";
import { filterSessions } from "../session-utils";
import type { RouteTarget, ServerStatus, Session } from "../types";

export interface SidebarProps {
  t: () => UiStrings;
  platformName: string;
  sessions: () => Session[];
  activeSessionId: () => string;
  searchQuery: () => string;
  onSearchChange: (q: string) => void;
  onNewThread: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  routeTarget: () => RouteTarget;
  onSetRouteTarget: (target: RouteTarget) => void;
  hardware: () => HardwareProfile;
  runningModelName: () => string;
  status: () => ServerStatus;
  onOpenModelsDrawer: () => void;
}

export function Sidebar(props: SidebarProps) {
  const filtered = () => filterSessions(props.sessions(), props.searchQuery());

  return (
    <View class="w-[244px] bg-secondary/80 border-r border-border flex-col">
      {/* Header (extra top breathing room for macOS hidden titlebar traffic lights) */}
      <View class="px-4 pt-11 pb-3 flex-row items-center justify-between">
        <Text class="text-[15px] font-semibold text-foreground">Stoa</Text>
        <View
          role="button"
          class="px-2.5 py-1 rounded-lg bg-muted"
          onPress={props.onNewThread}
        >
          <Text class="text-[11px] font-medium text-foreground">{props.t().newThread}</Text>
        </View>
      </View>

      {/* Subtle Route Segmented Control */}
      <View class="px-3 pb-2.5">
        <View class="p-0.5 rounded-lg bg-muted flex-row">
          <View
            role="button"
            class={`flex-1 py-1 rounded-md items-center ${
              props.routeTarget() === "local" ? "bg-card" : ""
            }`}
            onPress={() => props.onSetRouteTarget("local")}
          >
            <Text
              class={`text-[11px] font-medium ${
                props.routeTarget() === "local" ? "text-foreground" : "text-muted-foreground"
              }`}
            >
              {props.t().local}
            </Text>
          </View>
          <View
            role="button"
            class={`flex-1 py-1 rounded-md items-center ${
              props.routeTarget() === "cloud" ? "bg-card" : ""
            }`}
            onPress={() => props.onSetRouteTarget("cloud")}
          >
            <Text
              class={`text-[11px] font-medium ${
                props.routeTarget() === "cloud" ? "text-foreground" : "text-muted-foreground"
              }`}
            >
              {props.t().cloud}
            </Text>
          </View>
        </View>
      </View>

      {/* Search */}
      <View class="px-3 pb-2">
        <Input
          class="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
          placeholder={props.t().searchThreads}
          value={props.searchQuery()}
          onChange={(e) => props.onSearchChange(e.value)}
        />
      </View>

      {/* Calm Thread List */}
      <Scroll class="flex-1 px-2 py-1">
        <Text class="px-2 pb-1.5 text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
          {props.t().threads} ({filtered().length})
        </Text>

        <Each of={filtered()}>
          {(s) => (
            <View
              role="button"
              class={`px-2.5 py-2 mb-0.5 rounded-lg flex-row items-center justify-between ${
                props.activeSessionId() === s().id ? "bg-muted" : ""
              }`}
              onPress={() => props.onSelectSession(s().id)}
            >
              <Text
                class={`flex-1 text-[12.5px] ${
                  props.activeSessionId() === s().id
                    ? "font-medium text-foreground"
                    : "text-muted-foreground"
                }`}
                style={{ numberOfLines: 1 }}
              >
                {s().title}
              </Text>
              <If when={props.sessions().length > 1}>
                <View role="button" class="pl-2" onPress={() => props.onDeleteSession(s().id)}>
                  <Text class="text-[12px] text-muted-foreground">×</Text>
                </View>
              </If>
            </View>
          )}
        </Each>
      </Scroll>

      {/* Bottom Active Model Status Pill */}
      <View class="p-3 border-t border-border">
        <View
          role="button"
          class="px-3 py-2 rounded-xl bg-card border border-border flex-row items-center justify-between"
          onPress={props.onOpenModelsDrawer}
        >
          <View class="flex-1 min-w-0 flex-row items-center gap-2">
            <View
              class="w-2 h-2 rounded-full"
              style={{
                backgroundColor:
                  props.status().state === "online"
                    ? "#28a948"
                    : props.status().state === "checking"
                      ? "#ffae00"
                      : "#8a8a94",
              }}
            />
            <View class="flex-1 min-w-0">
              <Text class="text-[12px] font-medium text-foreground" style={{ numberOfLines: 1 }}>
                {props.runningModelName()}
              </Text>
              <Text class="text-[10px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                {props.platformName} · {props.hardware().totalRamGb} GB · {props.t().switchLabel}
              </Text>
            </View>
          </View>
          <Text class="text-[11px] text-muted-foreground">›</Text>
        </View>
      </View>
    </View>
  );
}
