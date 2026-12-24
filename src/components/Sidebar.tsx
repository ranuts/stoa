import { Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { UiStrings } from "../i18n";
import { filterSessions } from "../session-utils";
import type { Session } from "../types";
import { Icon } from "./Icon";

export interface SidebarProps {
  t: () => UiStrings;
  sessions: () => Session[];
  activeSessionId: () => string;
  searchQuery: () => string;
  onSearchChange: (q: string) => void;
  onNewThread: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onOpenSettings: () => void;
}

export function Sidebar(props: SidebarProps) {
  const filtered = () => filterSessions(props.sessions(), props.searchQuery());

  return (
    <View class="w-[236px] bg-secondary/80 border-r border-border flex-col">
      {/* Shared top axis below macOS traffic lights */}
      <View class="px-4 pt-11 pb-3 flex-row items-center justify-between">
        <Text class="text-[14px] font-medium text-foreground">Stoa</Text>
        <View
          role="button"
          class="px-2.5 py-1.5 rounded-[8px] bg-muted hover:bg-muted/80 active:opacity-80 flex-row items-center gap-1.5 transition-colors"
          onPress={props.onNewThread}
        >
          <Icon name="plus" size={13} tone="foreground" />
          <Text class="text-[12px] font-medium text-foreground">{props.t().newThread}</Text>
        </View>
      </View>

      {/* Search (R12 standard control) */}
      <View class="px-3 pb-2.5">
        <Input
          class="w-full px-3 py-1.5 rounded-[12px] bg-background/80 border border-border text-[13px] text-foreground"
          placeholder={props.t().searchThreads}
          value={props.searchQuery()}
          onChange={(e) => props.onSearchChange(e.value)}
        />
      </View>

      {/* Clean Thread List (13px golden row size, R12) */}
      <Scroll class="flex-1 px-2.5 py-1">
        <Each of={filtered()}>
          {(s) => {
            const active = () => props.activeSessionId() === s().id;
            return (
              <View
                role="button"
                class={`px-3 py-2 mb-0.5 rounded-[12px] flex-row items-center justify-between transition-colors ${
                  active() ? "bg-muted" : "hover:bg-muted/50"
                }`}
                onPress={() => props.onSelectSession(s().id)}
              >
                <Text
                  class={`flex-1 text-[13px] ${
                    active() ? "font-medium text-foreground" : "text-muted-foreground"
                  }`}
                  style={{ numberOfLines: 1 }}
                >
                  {s().title}
                </Text>
                <If when={props.sessions().length > 1}>
                  <View
                    role="button"
                    class="pl-2 opacity-40 hover:opacity-100 transition-opacity"
                    onPress={() => props.onDeleteSession(s().id)}
                  >
                    <Text class="text-[13px] text-muted-foreground">×</Text>
                  </View>
                </If>
              </View>
            );
          }}
        </Each>
      </Scroll>

      {/* Minimal Bottom Settings Entry (Lucide settings icon, same-foreground rule) */}
      <View class="p-3 border-t border-border">
        <View
          role="button"
          class="px-2.5 py-2 rounded-[10px] hover:bg-muted/60 active:bg-muted flex-row items-center justify-between transition-colors"
          onPress={props.onOpenSettings}
        >
          <View class="flex-row items-center gap-2">
            <Icon name="settings" size={14} tone="muted" />
            <Text class="text-[13px] text-muted-foreground">{props.t().settingsLabel}</Text>
          </View>
          <Text class="text-[11px] text-muted-foreground">⌘,</Text>
        </View>
      </View>
    </View>
  );
}
