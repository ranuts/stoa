import { Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { UiStrings } from "../i18n";
import { filterSessions } from "../session-utils";
import type { Session } from "../types";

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
    <View class="w-[232px] bg-secondary/80 border-r border-border flex-col">
      {/* Header below macOS traffic lights */}
      <View class="px-4 pt-11 pb-3 flex-row items-center justify-between">
        <Text class="text-[14px] font-semibold text-foreground">Stoa</Text>
        <View
          role="button"
          class="px-2.5 py-1 rounded-lg bg-muted"
          onPress={props.onNewThread}
        >
          <Text class="text-[11px] font-medium text-foreground">{props.t().newThread}</Text>
        </View>
      </View>

      {/* Quiet Search */}
      <View class="px-3 pb-2.5">
        <Input
          class="w-full px-2.5 py-1.5 rounded-lg bg-background/80 border border-border text-[12px] text-foreground"
          placeholder={props.t().searchThreads}
          value={props.searchQuery()}
          onChange={(e) => props.onSearchChange(e.value)}
        />
      </View>

      {/* Clean Thread List */}
      <Scroll class="flex-1 px-2 py-1">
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

      {/* Minimal Bottom Settings Entry */}
      <View class="p-3 border-t border-border">
        <View
          role="button"
          class="px-3 py-2 rounded-lg flex-row items-center justify-between"
          onPress={props.onOpenSettings}
        >
          <Text class="text-[12px] text-muted-foreground">⚙ {props.t().settingsLabel}</Text>
          <Text class="text-[11px] text-muted-foreground">⌘,</Text>
        </View>
      </View>
    </View>
  );
}
