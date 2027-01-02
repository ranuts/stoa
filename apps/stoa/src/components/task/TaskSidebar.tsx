import { cleanup, computed, effect, keymap, Scroll, signal, Text, View } from "nsh";
import { Tooltip } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { otaReadyInfo, otaState } from "../../ota-updater";
import { detectPlatform } from "../../platform";
import { groupSessionsByWorkspace, groupTasks, type TaskActivity } from "../../task-state";
import type { DownloadProgress } from "../../inference/engine";
import type { ScheduledTask, Session } from "../../types";
import { Icon } from "../Icon";
import { LiveDot } from "../ui/Enter";
import {
  GLASS_CHROME_STYLE,
  GLASS_PILL_STYLE,
  glassActiveRowClass,
  glassClusterClass,
  titleBarInsets,
} from "../ui/glass";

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
  onNewInWorkspace?: (dir: string) => void;
  onToggleSidebar?: () => void;
  /** Optional dynamic width in points from drag-to-resize. */
  width?: () => number;
  onSelect: (id: string) => void;
  onMenu: (s: Session, at?: { x: number; y: number }) => void;
  onOpenScheduled: () => void;
  onOpenSettings: () => void;
  onOpenModels?: () => void;
  downloadProgress?: () => DownloadProgress | null;
  onApplyUpdate?: () => void;
  /** Conversations ticked for deletion, or null outside that mode. */
  marked: () => string[] | null;
  onMark: (ids: string[] | null) => void;
  onDeleteMarked: () => void;
}

function GroupLabel(props: { label: string; count?: number; urgent?: boolean; mac?: boolean }) {
  return (
    <View class="px-2.5 pt-4 pb-1 flex-row items-center gap-1.5">
      <Text
        class={`text-xs font-medium ${
          props.urgent
            ? "text-amber-700 dark:text-amber-400"
            : props.mac
              ? "text-sidebar-foreground/65"
              : "text-muted-foreground"
        }`}
      >
        {props.label}
      </Text>
      <If when={Boolean(props.count)}>
        <Text class={`text-xs tabular-nums ${props.mac ? "text-sidebar-foreground/55" : "text-muted-foreground"}`}>
          {String(props.count ?? "")}
        </Text>
      </If>
    </View>
  );
}

export function TaskSidebar(props: TaskSidebarProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const groups = computed(() => groupTasks(props.sessions(), props.activity()));
  const showAll = signal(false);
  const doneRows = computed(() => (showAll() ? groups().done : groups().done.slice(0, DONE_LIMIT)));
  const showAllFailed = signal(false);
  const failedRows = computed(() =>
    showAllFailed() ? groups().failed : groups().failed.slice(0, DONE_LIMIT),
  );
  const groupByWorkspace = signal(true);
  const collapsedFolders = signal<Record<string, boolean>>({});
  const expandedFolders = signal<Record<string, boolean>>({});
  const workspaceGroups = computed(() =>
    groupSessionsByWorkspace(groups().done, L("desktopShell.generalGroup")),
  );
  const hasMultipleWorkspaces = computed(() =>
    workspaceGroups().some((g) => g.key !== "__general__"),
  );
  const toggleFolder = (key: string) =>
    collapsedFolders.update((map) => ({ ...map, [key]: !map[key] }));
  const isEmpty = computed(
    () =>
      groups().waiting.length +
        groups().active.length +
        groups().failed.length +
        groups().done.length ===
      0,
  );
  const enabledTasks = computed(() => props.scheduledTasks().filter((t) => t.enabled).length);
  const platform = detectPlatform();
  const mac = platform === "macos";

  const isMarked = (id: string) => props.marked()?.includes(id) ?? false;
  const press = (id: string) => {
    const ids = props.marked();
    if (!ids) props.onSelect(id);
    else props.onMark(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  };

  // Leaves the mode only; the app's own Esc would stop the reply being written
  effect(() => {
    if (props.marked() === null) return;
    cleanup(keymap.bind("escape", () => props.onMark(null), { when: "always", overFocused: true }));
  });

  const MARK_LABEL = {
    waiting: "home.waiting",
    running: "home.running",
    queued: "home.queued",
    failed: "home.failed",
    unread: "home.unread",
  } as const;
  const spoken = (s: Session, mark: keyof typeof MARK_LABEL | null) =>
    mark ? `${props.titleOf(s)}, ${L(MARK_LABEL[mark])}` : props.titleOf(s);

  const row = (s: () => Session, mark: () => keyof typeof MARK_LABEL | null) => (
    <View
      role={props.marked() === null ? "button" : "checkbox"}
      accessibilityLabel={spoken(s(), mark())}
      accessibilityState={
        props.marked() === null ? { selected: props.selectedId() === s().id } : { checked: isMarked(s().id) }
      }
      class={`h-8 px-2.5 rounded-xl flex-row items-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
        props.selectedId() === s().id
          ? glassActiveRowClass(platform)
          : "border border-transparent hover:bg-background/30 dark:hover:bg-white/8"
      }`}
      style={props.selectedId() === s().id && mac ? GLASS_PILL_STYLE : undefined}
      onPress={() => press(s().id)}
      onContextMenu={(e) => props.onMenu(s(), e.pagePosition)}
    >
      <If when={props.marked() !== null}>
        <View
          class={`w-4 h-4 rounded border items-center justify-center shrink-0 ${
            isMarked(s().id) ? "bg-primary border-primary" : "border-muted-foreground/50"
          }`}
        >
          <If when={isMarked(s().id)}>
            <Text class="text-xs font-bold text-primary-foreground">✓</Text>
          </If>
        </View>
      </If>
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
      <If when={Boolean(s().pinned)}>
        <Icon name="pin" size={11} tone="muted" />
      </If>
      <If
        when={mark() === "queued"}
        else={
          <If when={mark() === "running"} else={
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
          }>
            <LiveDot small />
          </If>
        }
      >
        <Text class="text-xs text-muted-foreground shrink-0">{L("task.queued")}</Text>
      </If>
    </View>
  );

  return (
    <View
      class={`${props.width ? "shrink-0" : "w-60"} h-full flex-col ${
        mac ? "bg-transparent" : "bg-sidebar border-r border-border"
      }`}
      style={props.width ? { width: props.width() } : undefined}
    >
      {/* Unified h-11 Liquid Glass top bar aligned with dynamic OS window buttons */}
      <View
        desktop={{ windowDrag: true }}
        class="h-11 pr-2.5 flex-row items-center justify-end gap-1"
        style={{ paddingLeft: Math.max(10, titleBarInsets().left) }}
      >
        <View
          class={`h-8 px-0.5 rounded-xl flex-row items-center gap-0.5 ${glassClusterClass(platform)}`}
          style={mac ? GLASS_PILL_STYLE : undefined}
        >
          <If when={Boolean(props.onToggleSidebar)}>
            <View
              role="button"
              accessibilityLabel={L("a11y.toggleSidebar")}
              tooltip={<Tooltip>{L("a11y.toggleSidebar")}</Tooltip>}
              class="w-7 h-7 rounded-lg hover:bg-background/45 dark:hover:bg-white/10 items-center justify-center active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => props.onToggleSidebar?.()}
            >
              <Icon name="panel-left" size={14} tone="muted" />
            </View>
          </If>
          <View
            role="button"
            accessibilityLabel={L("task.newItem")}
            tooltip={<Tooltip>{`${L("task.newItem")} ${mac ? "⌘N" : "Ctrl+N"}`}</Tooltip>}
            class="w-7 h-7 rounded-lg hover:bg-background/45 dark:hover:bg-white/10 items-center justify-center active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
            onPress={props.onNew}
          >
            <Icon name="plus" size={14} tone="foreground" />
          </View>
        </View>
      </View>

      {/* Search bar aligned cleanly at y=44px */}
      <View class="px-2.5 pb-2 flex-row items-center gap-1.5">
        <View
          role="button"
          accessibilityLabel={L("task.newOrFind")}
          class={`flex-1 min-w-0 h-8 px-2.5 rounded-xl flex-row items-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
            mac
              ? "bg-background/35 dark:bg-white/8 border border-white/50 dark:border-white/15 hover:bg-background/50"
              : "bg-background border border-border hover:border-foreground/25"
          }`}
          style={mac ? GLASS_CHROME_STYLE : undefined}
          onPress={props.onSearch}
        >
          <Icon name="search" size={13} tone="muted" />
          <Text class="flex-1 text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
            {L("task.newOrFind")}
          </Text>
          <Text class="text-xs text-muted-foreground/80">{mac ? "⌘K" : "Ctrl+K"}</Text>
        </View>
        <If when={hasMultipleWorkspaces()}>
          <View
            role="button"
            accessibilityLabel={
              groupByWorkspace()
                ? L("desktopShell.groupByRecent")
                : L("desktopShell.groupByWorkspace")
            }
            tooltip={
              <Tooltip>
                {groupByWorkspace()
                  ? L("desktopShell.groupByRecent")
                  : L("desktopShell.groupByWorkspace")}
              </Tooltip>
            }
            class={`w-8 h-8 rounded-xl items-center justify-center active:scale-95 transition-colors shrink-0 ${
              groupByWorkspace()
                ? glassClusterClass(platform)
                : "hover:bg-background/35 dark:hover:bg-white/8 border border-transparent"
            }`}
            style={groupByWorkspace() && mac ? GLASS_PILL_STYLE : undefined}
            onPress={() => groupByWorkspace.update((v) => !v)}
          >
            <Icon name="folder" size={13} tone={groupByWorkspace() ? "foreground" : "muted"} />
          </View>
        </If>
      </View>

      <Scroll class="flex-1" contentClass="px-2.5 pb-2">
        <If when={isEmpty()}>
          <Text class="px-2.5 pt-4 text-xs leading-5 text-muted-foreground">{L("task.emptyList")}</Text>
        </If>
        <If when={groups().waiting.length > 0}>
          <GroupLabel label={L("task.groupWaiting")} urgent mac={mac} />
          <Each of={groups().waiting} key={(s) => s.id}>
            {(s) => row(s, () => "waiting")}
          </Each>
        </If>
        <If when={groups().active.length > 0}>
          <GroupLabel label={L("task.groupActive")} mac={mac} />
          <Each of={groups().active} key={(s) => s.id}>
            {(s) =>
              row(s, () => (props.activity().runningIds.includes(s().id) ? "running" : "queued"))
            }
          </Each>
        </If>
        <If when={groups().failed.length > 0}>
          <GroupLabel label={L("task.groupFailed")} mac={mac} />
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
          <If
            when={groupByWorkspace() && hasMultipleWorkspaces()}
            else={
              <>
                <GroupLabel label={L("task.groupDone")} mac={mac} />
                <Each of={doneRows()} key={(s) => s.id}>
                  {(s) => row(s, () => (s().unread ? "unread" : null))}
                </Each>
                <If when={groups().done.length > DONE_LIMIT && !showAll()}>
                  <View
                    role="button"
                    class="h-8 px-2.5 rounded-lg hover:bg-background/40 justify-center focus-visible:ring-2 focus-visible:ring-ring"
                    onPress={() => showAll.set(true)}
                  >
                    <Text class="text-xs text-muted-foreground">
                      {L("task.showAll", { count: groups().done.length })}
                    </Text>
                  </View>
                </If>
              </>
            }
          >
            <Each of={workspaceGroups()} key={(g) => g.key}>
              {(g) => {
                const isCollapsed = () => Boolean(collapsedFolders()[g().key]);
                return (
                  <View class="flex-col">
                    <View class="px-2 pt-3 pb-1 flex-row items-center justify-between gap-1">
                      <View
                        role="button"
                        class="flex-1 min-w-0 flex-row items-center gap-1.5 rounded-md py-0.5 hover:bg-background/30"
                        onPress={() => toggleFolder(g().key)}
                      >
                        <Icon
                          name={isCollapsed() ? "chevron-right" : "chevron-down"}
                          size={11}
                          tone="muted"
                        />
                        <Icon name="folder" size={11} tone="muted" />
                        <Text
                          class="text-xs font-medium text-muted-foreground shrink min-w-0"
                          style={{ numberOfLines: 1 }}
                        >
                          {g().label}
                        </Text>
                        <Text class="text-xs text-muted-foreground/70 shrink-0">
                          {String(g().sessions.length)}
                        </Text>
                      </View>
                      <If when={Boolean(g().workspaceDir) && Boolean(props.onNewInWorkspace)}>
                        <View
                          role="button"
                          accessibilityLabel={L("desktopShell.newInWorkspace", { name: g().label })}
                          tooltip={<Tooltip>{L("desktopShell.newInWorkspace", { name: g().label })}</Tooltip>}
                          class="w-5 h-5 rounded-md hover:bg-background/45 items-center justify-center active:scale-95 shrink-0"
                          onPress={() => props.onNewInWorkspace?.(g().workspaceDir)}
                        >
                          <Icon name="plus" size={11} tone="muted" />
                        </View>
                      </If>
                    </View>
                    <If when={!isCollapsed()}>
                      <Each
                        of={
                          expandedFolders()[g().key] || showAll()
                            ? g().sessions
                            : g().sessions.slice(0, 8)
                        }
                        key={(s) => s.id}
                      >
                        {(s) => row(s, () => (s().unread ? "unread" : null))}
                      </Each>
                      <If when={g().sessions.length > 8 && !expandedFolders()[g().key] && !showAll()}>
                        <View
                          role="button"
                          class="h-7 px-2.5 rounded-lg hover:bg-background/40 justify-center focus-visible:ring-2 focus-visible:ring-ring"
                          onPress={() =>
                            expandedFolders.update((prev) => ({ ...prev, [g().key]: true }))
                          }
                        >
                          <Text class="text-xs text-muted-foreground">
                            {L("task.showAll", { count: g().sessions.length })}
                          </Text>
                        </View>
                      </If>
                    </If>
                  </View>
                );
              }}
            </Each>
          </If>
        </If>
      </Scroll>

      <View class={`mx-2.5 h-px ${mac ? "bg-foreground/10" : "bg-sidebar-border/60"}`} />
      <If
        when={props.marked() === null}
        else={
          <View class="px-2.5 py-2 flex-row items-center gap-2">
            <View
              role="button"
              class="flex-1 h-8 rounded-lg hover:bg-sidebar-accent/60 items-center justify-center focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => props.onMark(null)}
            >
              <Text class="text-xs text-sidebar-foreground/80">{L("common.cancel")}</Text>
            </View>
            <View
              role="button"
              class="flex-1 h-8 rounded-lg hover:bg-sidebar-accent/60 items-center justify-center focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => props.onMark(props.sessions().map((s) => s.id))}
            >
              <Text class="text-xs text-sidebar-foreground/80">{L("sidebar.selectAll")}</Text>
            </View>
            <View
              role="button"
              disabled={props.marked()?.length === 0}
              class={`flex-1 h-8 rounded-lg bg-destructive items-center justify-center focus-visible:ring-2 focus-visible:ring-ring ${
                props.marked()?.length === 0 ? "opacity-50" : "hover:opacity-90"
              }`}
              onPress={props.onDeleteMarked}
            >
              <Text class="text-xs font-medium text-destructive-foreground">
                {`${L("common.delete")} ${props.marked()?.length || ""}`.trim()}
              </Text>
            </View>
          </View>
        }
      >
        <View class="px-2.5 py-2 flex-col gap-0.5">
          <If when={Boolean(props.downloadProgress?.())}>
            <View
              role="button"
              accessibilityLabel={props.downloadProgress?.()?.modelId ?? ""}
              class="mb-1.5 px-2.5 py-2 rounded-lg bg-secondary/70 border border-border/70 flex-col gap-1.5 hover:bg-sidebar-accent/70"
              onPress={() => props.onOpenModels?.()}
            >
              <View class="flex-row items-center justify-between gap-2">
                <Text class="flex-1 min-w-0 text-xs font-medium text-foreground" style={{ numberOfLines: 1 }}>
                  {props.downloadProgress?.()?.detail || props.downloadProgress?.()?.modelId || ""}
                </Text>
                <Text class="shrink-0 text-xs text-accent font-medium">
                  {`${Math.round(props.downloadProgress?.()?.percent ?? 0)}%`}
                </Text>
              </View>
              <View class="h-1 w-full rounded-full bg-muted overflow-hidden">
                <View
                  class="h-full rounded-full bg-accent"
                  style={{ width: `${Math.min(100, Math.max(2, Math.round(props.downloadProgress?.()?.percent ?? 0)))}%` }}
                />
              </View>
            </View>
          </If>
          <If when={otaState() === "ready" && Boolean(otaReadyInfo()) && Boolean(props.onApplyUpdate)}>
            <View
              role="button"
              accessibilityLabel={L("ota.restartPill")}
              class="mb-1 h-8 px-2.5 rounded-lg bg-accent/15 hover:bg-accent/25 active:scale-95 flex-row items-center gap-2 transition-all focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => props.onApplyUpdate?.()}
            >
              <Icon name="download" size={14} tone="accent" />
              <Text class="flex-1 text-sm font-medium text-accent dark:text-foreground" style={{ numberOfLines: 1 }}>
                {L("ota.restartPill")}
              </Text>
              <Text class="text-xs font-medium text-accent dark:text-foreground shrink-0">
                {`#${otaReadyInfo()?.build ?? ""}`}
              </Text>
            </View>
          </If>
          <View
            role="button"
            accessibilityLabel={L("task.openScheduled")}
            class={`h-8 px-2.5 rounded-xl flex-row items-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
              props.scheduledOpen()
                ? glassActiveRowClass(platform)
                : "border border-transparent hover:bg-background/30 dark:hover:bg-white/8"
            }`}
            style={props.scheduledOpen() && mac ? GLASS_PILL_STYLE : undefined}
            onPress={props.onOpenScheduled}
          >
            <Icon name="clock" size={14} tone="muted" />
            <Text class="flex-1 text-sm text-sidebar-foreground/85">{L("task.openScheduled")}</Text>
            <If when={enabledTasks() > 0}>
              <Text class="text-xs text-muted-foreground">{String(enabledTasks())}</Text>
            </If>
          </View>
          <View
            role="button"
            accessibilityLabel={L("sidebar.settings")}
            class="h-8 px-2.5 rounded-xl border border-transparent hover:bg-background/30 dark:hover:bg-white/8 flex-row items-center gap-2 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
            onPress={props.onOpenSettings}
          >
            <Icon name="settings" size={14} tone="muted" />
            <Text class="text-sm text-sidebar-foreground/85">{L("sidebar.settings")}</Text>
          </View>
        </View>
      </If>
    </View>
  );
}
