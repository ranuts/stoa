import { shortTime } from "../short-time";
import { cleanup, colorScheme, computed, effect, Image, keyboardFrame, keymap, safeArea, Scroll, Text, View, signal } from "nsh";
import { Input } from "nsh/base";
import appIcon from "../../assets/logo-mark.png";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import { otaReadyInfo, otaState } from "../ota-updater";
import { hasFailed, taskStateOf, type TaskActivity } from "../task-state";
import { titleOf } from "../store/useAppStore";
import type { Session } from "../types";
import { Icon } from "./Icon";
import { openActionMenu, type ActionMenuItem } from "./ui/ActionMenu";

export interface SidebarProps {
  t: () => UiStrings;
  locale?: () => Locale;
  sessions: () => Session[];
  activeSessionId: () => string;
  activity: () => TaskActivity;
  remoteDeviceName?: () => string | null;
  remoteConnected?: () => boolean;
  remoteConnecting?: () => boolean;
  /** Conversations the computer has beyond those it sends. */
  hiddenThreads?: () => number;
  onOpenComputer?: () => void;
  unreadNotifications?: () => number;
  onOpenNotifications?: () => void;
  onOpenSearch: () => void;
  /** Lists the conversations of the terminal; left out where there are none to ask for. */
  onOpenTerminal?: () => void;
  hasTerminal?: () => boolean;
  onNewThread: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onRenameSession: (id: string, title: string) => void;
  onTogglePinSession: (id: string) => void;
  onExportSession: (id: string) => void;
  onOpenSettings: () => void;
  onApplyUpdate?: () => void;
  /** The threads live on another device and are changed there. */
  readOnly?: () => boolean;
}

interface SessionGroup {
  label: string;
  items: Session[];
}

function groupSessionsByDate(
  sessions: Session[],
  t: UiStrings,
  opts: { activity: TaskActivity; activeId: string; attentionLabel: string },
): SessionGroup[] {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOfWeek = startOfToday - 7 * 86_400_000;

  const attention: Session[] = [];
  const pinned: Session[] = [];
  const today: Session[] = [];
  const yesterday: Session[] = [];
  const week: Session[] = [];
  const earlier: Session[] = [];

  for (const s of sessions) {
    const state = taskStateOf(s.id, opts.activity);
    const isRunningBg = state === "running" && s.id !== opts.activeId;
    const needsApproval = state === "waiting";
    if (needsApproval || isRunningBg || s.unread) {
      attention.push(s);
      continue;
    }
    if (s.pinned) {
      pinned.push(s);
      continue;
    }
    const ts = s.updatedAt ?? Date.now();
    if (ts >= startOfToday) today.push(s);
    else if (ts >= startOfYesterday) yesterday.push(s);
    else if (ts >= startOfWeek) week.push(s);
    else earlier.push(s);
  }

  const groups: SessionGroup[] = [];
  if (attention.length > 0) {
    groups.push({ label: opts.attentionLabel ?? "Needs Attention", items: attention });
  }
  if (pinned.length > 0) groups.push({ label: t.groupPinned, items: pinned });
  if (today.length > 0) groups.push({ label: t.groupToday, items: today });
  if (yesterday.length > 0) groups.push({ label: t.groupYesterday, items: yesterday });
  if (week.length > 0) groups.push({ label: t.groupWeek, items: week });
  if (earlier.length > 0) groups.push({ label: t.groupEarlier, items: earlier });
  return groups;
}

export function Sidebar(props: SidebarProps) {
  const renamingId = signal<string | null>(null);
  const renameDraft = signal("");
  let lastClick = { id: "", ts: 0 };
  const L = (k: I18nKey, p?: Record<string, string | number>) =>
    tr(props.locale?.() ?? "en", k, p);

  // Esc only gives up the rename
  effect(() => {
    if (!renamingId()) return;
    const offEsc = keymap.bind(
      "escape",
      () => {
        renamingId.set(null);
      },
      { when: "always", overFocused: true },
    );
    cleanup(offEsc);
  });

  const groups = computed(() =>
    groupSessionsByDate(props.sessions(), props.t(), {
      activity: props.activity(),
      activeId: props.activeSessionId(),
      attentionLabel: L("sidebar.groupAttention"),
    }),
  );

  /** Null when it is not being answered. */
  const runState = (id: string) => {
    const state = taskStateOf(id, props.activity());
    return state === "waiting" || state === "running" ? state : null;
  };

  /** What its dot stands for, in words. */
  const stateLabel = (s: Session): string => {
    const state = runState(s.id);
    if (state === "waiting") return L("mobileHub.sidebarNeedsApproval");
    if (state === "running") return L("mobileHub.sidebarGenerating");
    if (hasFailed(s)) return L("home.failed");
    return s.unread ? L("home.unread") : "";
  };

  const openThreadMenu = (s: Session) => {
    if (props.readOnly?.()) return;
    const items: ActionMenuItem[] = [
      {
        id: "rename",
        icon: "pen-line",
        label: props.t().renameThread,
        onSelect: () => {
          renamingId.set(s.id);
          renameDraft.set(s.title);
        },
      },
      {
        id: "pin",
        icon: "pin",
        label: s.pinned ? props.t().unpinThread : props.t().pinThread,
        onSelect: () => props.onTogglePinSession(s.id),
      },
      {
        id: "export",
        icon: "download",
        label: props.t().exportMd,
        onSelect: () => props.onExportSession(s.id),
      },
      ...(props.sessions().length > 1
        ? [
            { type: "separator" as const, id: "sep-del" },
            {
              id: "delete",
              label: props.t().deleteThread,
              destructive: true,
              onSelect: () => props.onDeleteSession(s.id),
            },
          ]
        : []),
    ];
    openActionMenu({ title: titleOf(s, props.t()), items });
  };

  return (
    <View
      class="w-80 shrink-0 bg-sidebar border-r border-sidebar-border flex-col relative"
      style={{ paddingLeft: safeArea().left }}
    >
      {/* Safe area + brand mark */}
      <View
        class="px-5 pb-2"
        style={{ paddingTop: Math.max(safeArea().top, 12) }}
      >
        <View class="h-9 flex-row items-center gap-2">
          <Image src={appIcon} class="w-5 h-5 rounded-md" />
          <View class="flex-1 min-w-0">
            <Text class="text-sm font-medium text-sidebar-foreground tracking-tight">Stoa</Text>
          </View>
        </View>
      </View>

      {/* Primary Action Stack (New Chat -> Search): borderless ghost rows */}
      <View class="px-2.5 pb-2.5 flex-col gap-0.5">
        <View
          role="button"
          class="min-h-11 px-2.5 py-2.5 rounded-lg hover:bg-sidebar-accent/80 active:scale-95 flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onNewThread}
        >
          <View class="flex-row items-center gap-2.5">
            <Icon name="pen-line" size={14} tone="foreground" />
            <Text class="text-sm font-medium text-sidebar-foreground">{props.t().newThread}</Text>
          </View>
        </View>

        <View
          role="button"
          class="min-h-11 px-2.5 py-2.5 rounded-lg hover:bg-sidebar-accent/80 active:scale-95 flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onOpenSearch}
        >
          <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
            <Icon name="search" size={14} tone="muted" />
            <Text class="text-sm text-sidebar-foreground/85" style={{ numberOfLines: 1 }}>
              {props.t().searchThreads}
            </Text>
          </View>
        </View>

        <If when={Boolean(props.onOpenTerminal) && Boolean(props.hasTerminal?.())}>
          <View
            role="button"
            class="min-h-11 px-2.5 py-2.5 rounded-lg hover:bg-sidebar-accent/80 active:scale-95 flex-row items-center gap-2.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.onOpenTerminal?.()}
          >
            <Icon name="terminal" size={14} tone="muted" />
            <Text class="flex-1 min-w-0 text-sm text-sidebar-foreground/85" style={{ numberOfLines: 2 }}>
              {tr(props.locale?.() ?? "en", "terminal.title")}
            </Text>
          </View>
        </If>
      </View>

      {/* Grouped Thread List with Soft Edge Fade Overlays (GPUI-native linear gradient) */}
      <View class="flex-1 relative">
        <Scroll keyboardShouldPersistTaps="handled" class="flex-1" contentClass="px-2.5 pt-4 pb-4">
          <Each of={groups()} key={(g) => g.label}>
            {(group) => (
              <View class="mb-3.5">
                <Text class="px-2.5 pt-1.5 pb-1 text-xs leading-4 font-medium tracking-wide text-muted-foreground">
                  {group().label}
                </Text>
              <Each of={group().items} key={(s) => s.id}>
                {(s) => {
                  const active = () =>
                    props.activeSessionId() === s().id;
                  const isRenaming = () => renamingId() === s().id;

                  return (
                    <If
                      when={isRenaming()}
                      else={
                        <View
                          role="button"
                          class={`group px-2.5 min-h-12 py-1.5 mb-0.5 rounded-lg border flex-row items-center justify-between gap-1.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
                            active()
                              ? "bg-sidebar-accent border-border/65 shadow-xs"
                              : "border-transparent hover:bg-sidebar-accent/70"
                          }`}
                          onPress={() => {
                            const now = Date.now();
                            if (!props.readOnly?.() && lastClick.id === s().id && now - lastClick.ts < 340) {
                              lastClick = { id: "", ts: 0 };
                              renamingId.set(s().id);
                              renameDraft.set(s().title);
                              return;
                            }
                            lastClick = { id: s().id, ts: now };
                            props.onSelectSession(s().id);
                          }}
                          onLongPress={() => openThreadMenu(s())}
                          onContextMenu={() => openThreadMenu(s())}
                        >
                          <If
                              when={
                                runState(s().id) !== null ||
                                Boolean(s().unread) ||
                                hasFailed(s())
                              }
                            >
                              <View
                                class="w-1.5 h-1.5 rounded-full"
                                style={{
                                  backgroundColor:
                                    runState(s().id) !== null
                                      ? runState(s().id) === "waiting"
                                        ? "#d97706"
                                        : "#3b82f6"
                                      : hasFailed(s())
                                        ? "#dc2626"
                                        : "#3b82f6",
                                }}
                              />
                            </If>
                          <View class="flex-1 min-w-0 flex-col">
                            <Text
                              class={`text-base ${
                                active()
                                  ? "font-medium text-sidebar-foreground"
                                  : "text-sidebar-foreground/75"
                              }`}
                              style={{ numberOfLines: 1 }}
                            >
                              {titleOf(s(), props.t())}
                            </Text>
                            <If when={Boolean(stateLabel(s()))}>
                              <Text
                                class={`text-xs mt-0.5 ${
                                  runState(s().id) === "waiting"
                                    ? "text-amber-700 dark:text-amber-400"
                                    : "text-muted-foreground"
                                }`}
                                style={{ numberOfLines: 1 }}
                              >
                                {stateLabel(s())}
                              </Text>
                            </If>
                          </View>
                          <If when={!(active() && !props.readOnly?.()) && runState(s().id) === null && Boolean(s().updatedAt)}>
                            <Text class="shrink-0 text-xs text-muted-foreground">
                              {shortTime(s().updatedAt ?? 0, props.locale?.() ?? "en")}
                            </Text>
                          </If>
                          {/* A long press opens the same menu on every row */}
                          <If when={active() && !props.readOnly?.()}>
                            <View
                              role="button"
                              accessibilityLabel={L("a11y.threadActions")}
                              class="w-11 h-11 -my-2 -mr-1.5 shrink-0 rounded-md items-center justify-center transition-opacity duration-150 opacity-75 hover:opacity-100 hover:bg-muted/80"
                              onPress={() => openThreadMenu(s())}
                            >
                              <Text class="text-xs font-medium text-muted-foreground">···</Text>
                            </View>
                          </If>
                        </View>
                      }
                    >
                        <View
                          class="pl-2 h-11 mb-0.5 rounded-lg bg-background border border-accent flex-row items-center gap-1"
                          onKeyDown={(e) => {
                            if (e.key === "Escape") renamingId.set(null);
                          }}
                        >
                          <Input
                            autoFocus
                            accessibilityLabel={props.t().renameThread}
                            class="flex-1 text-sm text-foreground bg-transparent border-0 placeholder:text-muted-foreground"
                            value={renameDraft()}
                            onChange={(e) => renameDraft.set(e.value)}
                            onBlur={() => {
                              if (renamingId() !== s().id) return;
                              const next = renameDraft().trim();
                              renamingId.set(null);
                              if (next && next !== s().title) props.onRenameSession(s().id, next);
                            }}
                            onSubmit={() => {
                              const next = renameDraft().trim();
                              renamingId.set(null);
                              if (next && next !== s().title) props.onRenameSession(s().id, next);
                            }}
                          />
                          <View
                            role="button"
                            accessibilityLabel={L("settings.relaySave")}
                            class="w-11 h-11 items-center justify-center"
                            onPress={() => {
                              const next = renameDraft().trim();
                              renamingId.set(null);
                              if (next && next !== s().title) props.onRenameSession(s().id, next);
                            }}
                          >
                            <Text class="text-xs font-medium text-accent">✓</Text>
                          </View>
                        </View>
                    </If>
                  );
                }}
              </Each>
            </View>
          )}
        </Each>
        <If when={(props.hiddenThreads?.() ?? 0) > 0}>
          <Text class="px-2.5 pb-3 text-xs leading-5 text-muted-foreground">
            {L("sidebar.moreOnComputer", { count: props.hiddenThreads?.() ?? 0 })}
          </Text>
        </If>
        </Scroll>
        <View
          class="absolute top-0 left-0 right-0 h-3 z-10"
          style={{
            pointerEvents: "none",
            backgroundImage:
              colorScheme() === "dark"
                ? "linear-gradient(to bottom, #1b1b1c 0%, rgba(27, 27, 28, 0.72) 45%, rgba(27, 27, 28, 0) 100%)"
                : "linear-gradient(to bottom, #f9fafb 0%, rgba(249, 250, 251, 0.75) 45%, rgba(249, 250, 251, 0) 100%)",
          }}
        />
        <View
          class="absolute bottom-0 left-0 right-0 h-5 z-10"
          style={{
            pointerEvents: "none",
            backgroundImage:
              colorScheme() === "dark"
                ? "linear-gradient(to top, #1b1b1c 0%, rgba(27, 27, 28, 0.72) 45%, rgba(27, 27, 28, 0) 100%)"
                : "linear-gradient(to top, #f9fafb 0%, rgba(249, 250, 251, 0.75) 45%, rgba(249, 250, 251, 0) 100%)",
          }}
        />
      </View>

      {/* Paired computer, notifications and settings */}
      <View
        class="p-2.5 border-t border-sidebar-border flex-col gap-2"
        style={{ paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom, 12) }}
      >
        <If when={otaState() === "ready" && Boolean(otaReadyInfo())}>
          <View
            role="button"
            accessibilityLabel={L("ota.restartPill")}
            class="mb-1 px-3 min-h-11 rounded-xl bg-accent/15 active:bg-accent/25 flex-row items-center gap-2 transition-colors"
            onPress={() => props.onApplyUpdate?.()}
          >
            <Icon name="download" size={14} tone="accent" />
            <Text class="flex-1 text-xs font-medium text-accent dark:text-foreground" style={{ numberOfLines: 1 }}>
              {L("ota.restartPill")}
            </Text>
            <Text class="text-xs font-medium text-accent dark:text-foreground shrink-0">{`#${otaReadyInfo()?.build ?? ""}`}</Text>
          </View>
        </If>
        <View class="flex-row items-center gap-1">
          <View
            role="button"
            class="flex-1 min-w-0 min-h-12 px-2.5 rounded-xl active:bg-sidebar-accent flex-row items-center gap-3 transition-colors"
            onPress={() => props.onOpenComputer?.()}
          >
            <Icon name="monitor" size={18} tone="foreground" />
            <View class="flex-1 min-w-0">
              <Text class="text-sm text-sidebar-foreground" style={{ numberOfLines: 1 }}>
                {props.remoteDeviceName?.() ?? L("mobileHub.connectComputer")}
              </Text>
              <If when={Boolean(props.remoteDeviceName?.())}>
                <Text class="text-xs text-muted-foreground">
                  {L(
                    props.remoteConnected?.()
                      ? "remote.online"
                      : props.remoteConnecting?.()
                        ? "remote.connecting"
                        : "remote.offline",
                  )}
                </Text>
              </If>
            </View>
          </View>
          <View
            role="button"
            accessibilityLabel={props.t().notificationsLabel}
            class="relative w-11 h-11 rounded-full active:bg-sidebar-accent items-center justify-center transition-colors"
            onPress={() => props.onOpenNotifications?.()}
          >
            <Icon name="bell" size={18} tone="foreground" />
            <If when={(props.unreadNotifications?.() ?? 0) > 0}>
              <View class="absolute top-2 right-2 w-2 h-2 rounded-full bg-accent" />
            </If>
          </View>
          <View
            role="button"
            accessibilityLabel={L("a11y.settings")}
            class="w-11 h-11 rounded-full active:bg-sidebar-accent items-center justify-center transition-colors"
            onPress={props.onOpenSettings}
          >
            <Icon name="settings" size={18} tone="foreground" />
          </View>
        </View>
      </View>
    </View>
  );
}
