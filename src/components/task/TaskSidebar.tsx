import { computed, Scroll, signal, Text, View } from "nsh";
import { Tooltip } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { detectPlatform } from "../../platform";
import { formatSchedule } from "../../schedule";
import { groupTasks, type TaskActivity } from "../../task-state";
import type { ScheduledTask, Session } from "../../types";
import { Icon } from "../Icon";

const DONE_LIMIT = 12;

export interface TaskSidebarProps {
  locale: () => Locale;
  sessions: () => Session[];
  /** The item on screen, or null while another page is. */
  selectedId: () => string | null;
  activity: () => TaskActivity;
  titleOf: (s: Session) => string;
  scheduledTasks: () => ScheduledTask[];
  scheduledOpen: () => boolean;
  onSearch: () => void;
  onNew: () => void;
  onSelect: (id: string) => void;
  onMenu: (s: Session, at?: { x: number; y: number }) => void;
  onOpenScheduled: () => void;
  onOpenSettings: () => void;
  onLeave: () => void;
}

function GroupLabel(props: { label: string; count?: number; urgent?: boolean }) {
  return (
    <View class="px-2.5 pt-4 pb-1 flex-row items-center gap-1.5">
      <Text
        class={`text-xs font-medium ${
          props.urgent ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"
        }`}
      >
        {props.label}
      </Text>
      <If when={Boolean(props.count)}>
        <Text class="text-xs text-muted-foreground/70">{String(props.count ?? "")}</Text>
      </If>
    </View>
  );
}

export function TaskSidebar(props: TaskSidebarProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const groups = computed(() => groupTasks(props.sessions(), props.activity()));
  const showAll = signal(false);
  const doneRows = () => (showAll() ? groups().done : groups().done.slice(0, DONE_LIMIT));
  const showAllFailed = signal(false);
  const failedRows = () =>
    showAllFailed() ? groups().failed : groups().failed.slice(0, DONE_LIMIT);
  const isEmpty = () =>
    groups().waiting.length +
      groups().active.length +
      groups().failed.length +
      groups().done.length ===
    0;
  const mac = detectPlatform() === "macos";

  const row = (s: () => Session, mark: () => "waiting" | "running" | "queued" | "failed" | "unread" | null) => (
    <View
      role="button"
      accessibilityLabel={props.titleOf(s())}
      class={`h-8 px-2.5 rounded-lg flex-row items-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
        props.selectedId() === s().id ? "bg-sidebar-accent" : "hover:bg-sidebar-accent/60"
      }`}
      onPress={() => props.onSelect(s().id)}
      onContextMenu={(e) => props.onMenu(s(), e.pagePosition)}
    >
      <Text
        class={`flex-1 min-w-0 text-sm ${
          props.selectedId() === s().id || mark() === "waiting" || mark() === "unread"
            ? "text-sidebar-foreground font-medium"
            : "text-sidebar-foreground/80"
        }`}
        style={{ numberOfLines: 1 }}
      >
        {props.titleOf(s())}
      </Text>
      <If
        when={mark() === "queued"}
        else={
          <If when={mark() !== null}>
            <View
              class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                mark() === "waiting"
                  ? "bg-amber-500"
                  : mark() === "failed"
                    ? "bg-destructive"
                    : "bg-accent"
              }`}
            />
          </If>
        }
      >
        <Text class="text-xs text-muted-foreground shrink-0">{L("task.queued")}</Text>
      </If>
    </View>
  );

  return (
    <View class="w-60 h-full bg-sidebar border-r border-sidebar-border flex-col">
      <View class={`px-2.5 pb-1 flex-row items-center gap-1 ${mac ? "pt-11" : "pt-3"}`}>
        <View
          role="button"
          accessibilityLabel={L("task.newOrFind")}
          class="flex-1 min-w-0 h-8 px-2.5 rounded-lg bg-background border border-sidebar-border hover:border-foreground/20 flex-row items-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onSearch}
        >
          <Icon name="search" size={13} tone="muted" />
          <Text class="flex-1 text-sm text-muted-foreground" style={{ numberOfLines: 1 }}>
            {L("task.newOrFind")}
          </Text>
          <Text class="text-xs text-muted-foreground/70">{mac ? "⌘K" : "Ctrl+K"}</Text>
        </View>
        <View
          role="button"
          accessibilityLabel={L("task.newItem")}
          tooltip={<Tooltip>{`${L("task.newItem")} ${mac ? "⌘N" : "Ctrl+N"}`}</Tooltip>}
          class="w-8 h-8 rounded-lg hover:bg-sidebar-accent items-center justify-center active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onNew}
        >
          <Icon name="plus" size={15} tone="foreground" />
        </View>
      </View>

      <Scroll class="flex-1" contentClass="px-2.5 pb-3">
        <If when={isEmpty()}>
          <Text class="px-2.5 pt-4 text-xs leading-5 text-muted-foreground">{L("task.emptyList")}</Text>
        </If>
        <If when={groups().waiting.length > 0}>
          <GroupLabel label={L("task.groupWaiting")} urgent />
          <Each of={groups().waiting} key={(s) => s.id}>
            {(s) => row(s, () => "waiting")}
          </Each>
        </If>
        <If when={groups().active.length > 0}>
          <GroupLabel label={L("task.groupActive")} />
          <Each of={groups().active} key={(s) => s.id}>
            {(s) =>
              row(s, () => (props.activity().generatingSessionId === s().id ? "running" : "queued"))
            }
          </Each>
        </If>
        <If when={groups().failed.length > 0}>
          <GroupLabel label={L("task.groupFailed")} />
          <Each of={failedRows()} key={(s) => s.id}>
            {(s) => row(s, () => "failed")}
          </Each>
          <If when={groups().failed.length > DONE_LIMIT && !showAllFailed()}>
            <View
              role="button"
              class="h-8 px-2.5 rounded-lg hover:bg-sidebar-accent/60 justify-center focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => showAllFailed.set(true)}
            >
              <Text class="text-xs text-muted-foreground">
                {L("task.showAll", { count: groups().failed.length })}
              </Text>
            </View>
          </If>
        </If>
        <If when={groups().done.length > 0}>
          <GroupLabel label={L("task.groupDone")} />
          <Each of={doneRows()} key={(s) => s.id}>
            {(s) => row(s, () => (s().unread ? "unread" : null))}
          </Each>
          <If when={groups().done.length > DONE_LIMIT && !showAll()}>
            <View
              role="button"
              class="h-8 px-2.5 rounded-lg hover:bg-sidebar-accent/60 justify-center focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => showAll.set(true)}
            >
              <Text class="text-xs text-muted-foreground">
                {L("task.showAll", { count: groups().done.length })}
              </Text>
            </View>
          </If>
        </If>
        <If when={props.scheduledTasks().length > 0}>
          <GroupLabel label={L("task.groupScheduled")} />
          <Each of={props.scheduledTasks()} key={(t) => t.id}>
            {(t) => (
              <View
                role="button"
                class={`h-8 px-2.5 rounded-lg flex-row items-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
                  props.scheduledOpen() ? "bg-sidebar-accent/60" : "hover:bg-sidebar-accent/60"
                } ${t().enabled ? "" : "opacity-50"}`}
                onPress={props.onOpenScheduled}
              >
                <Text class="flex-1 min-w-0 text-sm text-sidebar-foreground/80" style={{ numberOfLines: 1 }}>
                  {t().title}
                </Text>
                <Text class="text-xs text-muted-foreground shrink-0">
                  {t().enabled ? formatSchedule(t(), props.locale()) : L("common.off")}
                </Text>
              </View>
            )}
          </Each>
        </If>
      </Scroll>

      <View class="px-2.5 py-2 border-t border-sidebar-border flex-col">
        <View
          role="button"
          class="h-8 px-2.5 rounded-lg hover:bg-sidebar-accent/60 flex-row items-center gap-2 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onOpenSettings}
        >
          <Icon name="settings" size={14} tone="muted" />
          <Text class="text-sm text-sidebar-foreground/80">{L("sidebar.settings")}</Text>
        </View>
        <View
          role="button"
          class="h-7 px-2.5 rounded-lg hover:bg-sidebar-accent/60 justify-center focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onLeave}
        >
          <Text class="text-xs text-muted-foreground">{L("task.oldInterface")}</Text>
        </View>
      </View>
    </View>
  );
}
