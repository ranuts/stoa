import { cleanup, colorScheme, computed, effect, Image, keymap, Scroll, Text, View, signal } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { Menu, isAvailable as isDesktop } from "nsh/desktop";
import appIcon from "../../assets/logo-mark.png";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import type { Session } from "../types";
import { Icon } from "./Icon";

export interface SidebarProps {
  t: () => UiStrings;
  locale?: () => Locale;
  sessions: () => Session[];
  activeSessionId: () => string;
  generatingSessionId?: () => string | null;
  pendingApproval?: () => boolean;
  onOpenSearch: () => void;
  onNewThread: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  onBatchDeleteSessions?: (ids: string[]) => void;
  onRenameSession: (id: string, title: string) => void;
  onTogglePinSession: (id: string) => void;
  onExportSession: (id: string) => void;
  mainView: () => "chat" | "scheduled";
  scheduledCount: () => number;
  onOpenScheduled: () => void;
  onOpenSettings: () => void;
}

interface SessionGroup {
  label: string;
  items: Session[];
}

function groupSessionsByDate(
  sessions: Session[],
  t: UiStrings,
  opts?: { generatingId?: string | null; pendingApproval?: boolean; activeId?: string; attentionLabel?: string },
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
    const isRunningBg = Boolean(opts?.generatingId && s.id === opts.generatingId && s.id !== opts.activeId);
    const needsApproval = Boolean(opts?.generatingId && s.id === opts.generatingId && opts.pendingApproval);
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
    groups.push({ label: opts?.attentionLabel ?? "Needs Attention", items: attention });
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
  const hoveredId = signal<string | null>(null);
  const multiSelect = signal<boolean>(false);
  const selectedIds = signal<Record<string, boolean>>({});
  let lastClick = { id: "", ts: 0 };
  const L = (k: I18nKey, p?: Record<string, string | number>) =>
    tr(props.locale?.() ?? "en", k, p);

  // Cancel inline rename on first Escape press even while <Input> has focus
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

  const selectedCount = () =>
    Object.values(selectedIds()).filter(Boolean).length;

  const toggleSelectId = (id: string) => {
    selectedIds.update((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const exitMultiSelect = () => {
    multiSelect.set(false);
    selectedIds.set({});
  };

  const groups = computed(() =>
    groupSessionsByDate(props.sessions(), props.t(), {
      generatingId: props.generatingSessionId?.(),
      pendingApproval: props.pendingApproval?.(),
      activeId: props.activeSessionId(),
      attentionLabel: L("sidebar.groupAttention"),
    }),
  );

  const openThreadMenu = (s: Session, pos?: { x: number; y: number }) => {
    if (!isDesktop) return;
    const t = props.t();
    void Menu.popup(
      [
        {
          label: t.renameThread,
          onSelect: () => {
            renamingId.set(s.id);
            renameDraft.set(s.title);
          },
        },
        {
          label: s.pinned ? t.unpinThread : t.pinThread,
          onSelect: () => props.onTogglePinSession(s.id),
        },
        {
          label: t.exportMd,
          onSelect: () => props.onExportSession(s.id),
        },
        props.sessions().length > 1
          ? {
              label: L("sidebar.multiSelect"),
              onSelect: () => {
                multiSelect.set(true);
                selectedIds.set({ [s.id]: true });
              },
            }
          : false,
        props.sessions().length > 1 ? { type: "separator" as const } : false,
        props.sessions().length > 1
          ? {
              label: t.deleteThread,
              onSelect: () => props.onDeleteSession(s.id),
            }
          : false,
      ],
      pos,
    );
  };

  return (
    <View class="w-60 shrink-0 bg-sidebar border-r border-sidebar-border flex-col">
      {/* macOS Traffic-Light Clearance + Brand Mark (locked to shared pt-10 + h-9 baseline & 20px left rail) */}
      <View class="px-5 pt-10 pb-2">
        <View class="h-9 flex-row items-center gap-2">
          <Image src={appIcon} class="w-5 h-5 rounded-md" />
          <Text class="text-sm font-medium text-sidebar-foreground tracking-tight">Stoa</Text>
        </View>
      </View>

      {/* Primary Action Stack (New Chat -> Search -> Scheduled): borderless ghost rows */}
      <View class="px-2.5 pb-2.5 flex-col gap-0.5">
        <View
          role="button"
          class="px-2.5 py-2 rounded-lg hover:bg-sidebar-accent/80 active:scale-95 flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onNewThread}
        >
          <View class="flex-row items-center gap-2.5">
            <Icon name="pen-line" size={14} tone="foreground" />
            <Text class="text-sm font-medium text-sidebar-foreground">{props.t().newThread}</Text>
          </View>
          <Text class="text-xs text-muted-foreground/60">⌘N</Text>
        </View>

        <View
          role="button"
          class="px-2.5 py-2 rounded-lg hover:bg-sidebar-accent/80 active:scale-95 flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onOpenSearch}
        >
          <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
            <Icon name="search" size={14} tone="muted" />
            <Text class="text-sm text-sidebar-foreground/85" style={{ numberOfLines: 1 }}>
              {props.t().searchThreads}
            </Text>
          </View>
          <Text class="text-xs text-muted-foreground/60">⌘K</Text>
        </View>

        <View
          role="button"
          class={`px-2.5 py-2 rounded-lg active:scale-95 flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
            props.mainView() === "scheduled" ? "bg-sidebar-accent shadow-xs" : "hover:bg-sidebar-accent/80"
          }`}
          onPress={props.onOpenScheduled}
        >
          <View class="flex-row items-center gap-2.5">
            <Icon
              name="clock"
              size={14}
              tone={props.mainView() === "scheduled" ? "foreground" : "muted"}
            />
            <Text
              class={`text-sm ${
                props.mainView() === "scheduled"
                  ? "font-medium text-sidebar-foreground"
                  : "text-sidebar-foreground/85"
              }`}
            >
              {L("scheduled.title")}
            </Text>
          </View>
          <If when={props.scheduledCount() > 0}>
            <Text class="text-xs font-medium text-accent">{props.scheduledCount()}</Text>
          </If>
        </View>
      </View>

      {/* Grouped Thread List with Soft Edge Fade Overlays (GPUI-native linear gradient) */}
      <View class="flex-1 relative">
        <Scroll class="flex-1" contentClass="px-2.5 pt-3 pb-4">
          <Each of={groups()} key={(g) => g.label}>
            {(group) => (
              <View class="mb-3">
                <Text class="px-2.5 py-1 text-xs leading-4 font-medium text-muted-foreground/70">
                  {group().label}
                </Text>
              <Each of={group().items} key={(s) => s.id}>
                {(s) => {
                  const active = () => props.activeSessionId() === s().id;
                  const isRenaming = () => renamingId() === s().id;

                  return (
                    <If
                      when={isRenaming()}
                      else={
                        <View
                          role="button"
                          tooltip={<Tooltip>{s().title}</Tooltip>}
                          class={`px-2.5 h-8 mb-0.5 rounded-lg flex-row items-center justify-between gap-1.5 transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
                            multiSelect() && selectedIds()[s().id]
                              ? "bg-accent/15"
                              : active()
                                ? "bg-sidebar-accent"
                                : "hover:bg-sidebar-accent/60"
                          }`}
                          onMouseEnter={() => hoveredId.set(s().id)}
                          onMouseLeave={() => {
                            if (hoveredId() === s().id) hoveredId.set(null);
                          }}
                          onPress={() => {
                            if (multiSelect()) {
                              toggleSelectId(s().id);
                              return;
                            }
                            const now = Date.now();
                            if (lastClick.id === s().id && now - lastClick.ts < 340) {
                              lastClick = { id: "", ts: 0 };
                              renamingId.set(s().id);
                              renameDraft.set(s().title);
                              return;
                            }
                            lastClick = { id: s().id, ts: now };
                            props.onSelectSession(s().id);
                          }}
                          onContextMenu={(e) => openThreadMenu(s(), e.pagePosition)}
                        >
                          <If when={multiSelect()}>
                            <View
                              class={`w-3.5 h-3.5 rounded-[4px] border items-center justify-center ${
                                selectedIds()[s().id]
                                  ? "bg-primary border-primary"
                                  : "border-muted-foreground/50 bg-background"
                              }`}
                            >
                              <If when={Boolean(selectedIds()[s().id])}>
                                <Text class="text-[9px] font-bold text-primary-foreground">✓</Text>
                              </If>
                            </View>
                          </If>
                          <If when={!multiSelect()}>
                            <If
                              when={
                                props.generatingSessionId?.() === s().id || Boolean(s().unread)
                              }
                            >
                              <View
                                class="w-1.5 h-1.5 rounded-full"
                                style={{
                                  backgroundColor:
                                    props.generatingSessionId?.() === s().id
                                      ? props.pendingApproval?.()
                                        ? "#d97706"
                                        : "#28a948"
                                      : "#3b82f6",
                                }}
                              />
                            </If>
                            <If when={Boolean(s().workspaceDir)}>
                              <Icon name="folder" size={11} tone="muted" />
                            </If>
                          </If>
                          <Text
                            class={`flex-1 min-w-0 text-xs ${
                              active()
                                ? "font-medium text-sidebar-foreground"
                                : "text-sidebar-foreground/75"
                            }`}
                            style={{ numberOfLines: 1 }}
                          >
                            {s().title}
                          </Text>
                          <If when={!multiSelect()}>
                            <View
                              role="button"
                              accessibilityLabel="Thread actions"
                              class={`w-6 h-6 shrink-0 rounded-md items-center justify-center transition-opacity duration-150 ${
                                active() || hoveredId() === s().id
                                  ? "opacity-70 hover:opacity-100 hover:bg-muted/80"
                                  : "opacity-0"
                              }`}
                              style={{
                                pointerEvents:
                                  active() || hoveredId() === s().id ? "auto" : "none",
                              }}
                              onPress={(e) => {
                                openThreadMenu(
                                  s(),
                                  (e as unknown as { pagePosition?: { x: number; y: number } })
                                    ?.pagePosition,
                                );
                              }}
                            >
                              <Text class="text-[12px] font-medium text-muted-foreground">···</Text>
                            </View>
                          </If>
                        </View>
                      }
                    >
                        <View
                          class="px-2 h-9 mb-0.5 rounded-lg bg-background border border-accent flex-row items-center gap-1"
                          onKeyDown={(e) => {
                            if (e.key === "Escape") renamingId.set(null);
                          }}
                        >
                          <Input
                            autoFocus
                            class="flex-1 text-[13px] text-foreground bg-transparent border-0"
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
                            class="px-1.5 py-0.5"
                            onPress={() => {
                              const next = renameDraft().trim();
                              renamingId.set(null);
                              if (next && next !== s().title) props.onRenameSession(s().id, next);
                            }}
                          >
                            <Text class="text-[11px] font-medium text-accent">✓</Text>
                          </View>
                        </View>
                    </If>
                  );
                }}
              </Each>
            </View>
          )}
        </Each>
        </Scroll>
        <View
          class="absolute top-0 left-0 right-0 h-6 z-10"
          style={{
            pointerEvents: "none",
            backgroundImage:
              colorScheme() === "dark"
                ? "linear-gradient(to bottom, #1b1b1c 0%, rgba(27, 27, 28, 0.72) 45%, rgba(27, 27, 28, 0) 100%)"
                : "linear-gradient(to bottom, #f9fafb 0%, rgba(249, 250, 251, 0.75) 45%, rgba(249, 250, 251, 0) 100%)",
          }}
        />
        <View
          class="absolute bottom-0 left-0 right-0 h-6 z-10"
          style={{
            pointerEvents: "none",
            backgroundImage:
              colorScheme() === "dark"
                ? "linear-gradient(to top, #1b1b1c 0%, rgba(27, 27, 28, 0.72) 45%, rgba(27, 27, 28, 0) 100%)"
                : "linear-gradient(to top, #f9fafb 0%, rgba(249, 250, 251, 0.75) 45%, rgba(249, 250, 251, 0) 100%)",
          }}
        />
      </View>

      {/* Bottom Footer: Multi-Select Action Bar OR Settings */}
      <View class="p-2.5 border-t border-border/60">
        <If
          when={multiSelect()}
          else={
            <View
              role="button"
              accessibilityLabel="Settings"
              class="px-2.5 py-2 rounded-[9px] hover:bg-muted/70 active:scale-[0.98] flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
              onPress={props.onOpenSettings}
            >
              <View class="flex-row items-center gap-2.5">
                <Icon name="settings" size={14} tone="muted" />
                <Text class="text-[13px] text-muted-foreground">{props.t().settingsLabel}</Text>
              </View>
              <Text class="text-[11px] text-muted-foreground/70">⌘,</Text>
            </View>
          }
        >
          <View class="flex-col gap-1.5">
            <View class="flex-row items-center justify-between gap-1.5">
              <View
                role="button"
                class="flex-1 py-1.5 rounded-[8px] bg-card border border-border/80 hover:bg-muted/70 items-center"
                onPress={() => {
                  const all: Record<string, boolean> = {};
                  for (const item of props.sessions()) all[item.id] = true;
                  selectedIds.set(all);
                }}
              >
                <Text class="text-[11.5px] font-medium text-foreground">
                  {L("sidebar.selectAll")}
                </Text>
              </View>
              <View
                role="button"
                class="flex-1 py-1.5 rounded-[8px] bg-card border border-border/80 hover:bg-muted/70 items-center"
                onPress={exitMultiSelect}
              >
                <Text class="text-[11.5px] text-muted-foreground">{props.t().cancel}</Text>
              </View>
            </View>
            <View
              role="button"
              class={`w-full py-1.5 rounded-[8px] items-center active:scale-[0.97] transition-all ${
                selectedCount() > 0 ? "bg-destructive" : "bg-muted"
              }`}
              onPress={() => {
                const ids = Object.entries(selectedIds())
                  .filter(([, v]) => v)
                  .map(([k]) => k);
                if (ids.length === 0) return;
                props.onBatchDeleteSessions?.(ids);
                exitMultiSelect();
              }}
            >
              <Text
                class={`text-[12px] font-medium ${
                  selectedCount() > 0 ? "text-destructive-foreground" : "text-muted-foreground"
                }`}
              >
                {L("sidebar.deleteSelected", { count: selectedCount() })}
              </Text>
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}
