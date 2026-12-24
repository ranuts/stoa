import { Image, Scroll, Text, View, signal } from "nsh";
import { Input } from "nsh/base";
import { Menu, isAvailable as isDesktop } from "nsh/desktop";
import appIcon from "../../assets/icon.png";
import type { UiStrings } from "../i18n";
import type { Session } from "../types";
import { Icon } from "./Icon";

export interface SidebarProps {
  t: () => UiStrings;
  sessions: () => Session[];
  activeSessionId: () => string;
  onOpenSearch: () => void;
  onNewThread: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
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

function groupSessionsByDate(sessions: Session[], t: UiStrings): SessionGroup[] {
  const now = new Date();
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startOfYesterday = startOfToday - 86_400_000;
  const startOfWeek = startOfToday - 7 * 86_400_000;

  const pinned: Session[] = [];
  const today: Session[] = [];
  const yesterday: Session[] = [];
  const week: Session[] = [];
  const earlier: Session[] = [];

  for (const s of sessions) {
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
  const confirmDeleteId = signal<string | null>(null);

  const requestDelete = (id: string) => {
    if (confirmDeleteId() === id) {
      confirmDeleteId.set(null);
      props.onDeleteSession(id);
    } else {
      confirmDeleteId.set(id);
      setTimeout(() => {
        if (confirmDeleteId() === id) confirmDeleteId.set(null);
      }, 3000);
    }
  };

  const groups = () => groupSessionsByDate(props.sessions(), props.t());

  const openThreadMenu = (s: Session, e: { pagePosition?: { x: number; y: number } }) => {
    if (!isDesktop) return;
    const t = props.t();
    void Menu.popup(
      [
        {
          label: s.pinned ? t.unpinThread : t.pinThread,
          onSelect: () => props.onTogglePinSession(s.id),
        },
        {
          label: t.renameThread,
          onSelect: () => {
            renamingId.set(s.id);
            renameDraft.set(s.title);
          },
        },
        {
          label: t.exportMd,
          onSelect: () => props.onExportSession(s.id),
        },
        props.sessions().length > 1 ? { type: "separator" as const } : false,
        props.sessions().length > 1
          ? {
              label: t.deleteThread,
              onSelect: () => props.onDeleteSession(s.id),
            }
          : false,
      ],
      e.pagePosition,
    );
  };

  return (
    <View class="w-[228px] bg-secondary/55 border-r border-border/60 flex-col">
      {/* macOS Traffic-Light Clearance + Brand Mark */}
      <View class="px-3.5 pt-10 pb-2.5 flex-row items-center gap-2">
        <Image src={appIcon} class="w-[18px] h-[18px] rounded-[5px]" />
        <Text class="text-[13.5px] font-semibold text-foreground tracking-tight">Stoa</Text>
      </View>

      {/* Primary Action Stack (New Chat -> Search -> Scheduled): borderless ghost rows */}
      <View class="px-2.5 pb-2.5 flex-col gap-0.5">
        <View
          role="button"
          class="px-2.5 py-2 rounded-[9px] hover:bg-card/70 active:scale-[0.98] flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onNewThread}
        >
          <View class="flex-row items-center gap-2.5">
            <Icon name="pen-line" size={14} tone="foreground" />
            <Text class="text-[13px] font-medium text-foreground">{props.t().newThread}</Text>
          </View>
          <Text class="text-[11px] text-muted-foreground/60">⌘N</Text>
        </View>

        <View
          role="button"
          class="px-2.5 py-2 rounded-[9px] hover:bg-card/70 active:scale-[0.98] flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onOpenSearch}
        >
          <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
            <Icon name="search" size={14} tone="muted" />
            <Text class="text-[13px] text-foreground/85" style={{ numberOfLines: 1 }}>
              {props.t().searchThreads}
            </Text>
          </View>
          <Text class="text-[11px] text-muted-foreground/60">⌘K</Text>
        </View>

        <View
          role="button"
          class={`px-2.5 py-2 rounded-[9px] active:scale-[0.98] flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
            props.mainView() === "scheduled" ? "bg-card shadow-xs" : "hover:bg-card/70"
          }`}
          onPress={props.onOpenScheduled}
        >
          <View class="flex-row items-center gap-2.5">
            <Icon
              name="sliders"
              size={14}
              tone={props.mainView() === "scheduled" ? "foreground" : "muted"}
            />
            <Text
              class={`text-[13px] ${
                props.mainView() === "scheduled"
                  ? "font-medium text-foreground"
                  : "text-foreground/85"
              }`}
            >
              {props.t().newThread === "新对话" ? "定时任务" : "Scheduled"}
            </Text>
          </View>
          <If when={props.scheduledCount() > 0}>
            <Text class="text-[11px] font-medium text-accent">{props.scheduledCount()}</Text>
          </If>
        </View>
      </View>

      <View class="mx-3 h-[1px] bg-border/60 mb-1.5" />

      {/* Grouped Thread List with Right-Click Context Menu */}
      <Scroll class="flex-1 px-2.5 py-1">
        <Each of={groups()}>
          {(group) => (
            <View class="mb-3">
              <Text class="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground/75">
                {group().label}
              </Text>
              <Each of={group().items}>
                {(s) => {
                  const active = () => props.activeSessionId() === s().id;
                  const isRenaming = () => renamingId() === s().id;

                  return (
                    <If
                      when={isRenaming()}
                      else={
                        <View
                          role="button"
                          class={`px-2.5 py-1.5 mb-0.5 rounded-[9px] flex-row items-center justify-between transition-all duration-150 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ring ${
                            active() ? "bg-card shadow-xs" : "hover:bg-card/60"
                          }`}
                          onPress={() => props.onSelectSession(s().id)}
                          onContextMenu={(e) => openThreadMenu(s(), e)}
                        >
                          <Text
                            class={`flex-1 text-[13px] ${
                              active() ? "font-medium text-foreground" : "text-muted-foreground"
                            }`}
                            style={{ numberOfLines: 1 }}
                          >
                            {s().title}
                          </Text>
                          <If when={props.sessions().length > 1 && (active() || confirmDeleteId() === s().id)}>
                            <View
                              role="button"
                              accessibilityLabel={
                                confirmDeleteId() === s().id
                                  ? props.t().deleteThread
                                  : `Confirm ${props.t().deleteThread}`
                              }
                              class={`px-1.5 py-0.5 rounded-md transition-all ${
                                confirmDeleteId() === s().id
                                  ? "bg-destructive/15 opacity-100"
                                  : "opacity-40 hover:opacity-100"
                              }`}
                              onPress={() => requestDelete(s().id)}
                            >
                              <Text
                                class={`text-[11px] font-medium ${
                                  confirmDeleteId() === s().id
                                    ? "text-destructive"
                                    : "text-muted-foreground"
                                }`}
                              >
                                {confirmDeleteId() === s().id
                                  ? props.t().newThread === "新对话"
                                    ? "删除?"
                                    : "Del?"
                                  : "×"}
                              </Text>
                            </View>
                          </If>
                        </View>
                      }
                    >
                      <View class="px-2 py-1 mb-0.5 rounded-[10px] bg-background border border-accent flex-row items-center gap-1">
                        <Input
                          class="flex-1 text-[13px] text-foreground bg-transparent border-0"
                          value={renameDraft()}
                          onChange={(e) => renameDraft.set(e.value)}
                          onSubmit={() => {
                            const next = renameDraft().trim();
                            renamingId.set(null);
                            if (next) props.onRenameSession(s().id, next);
                          }}
                        />
                        <View
                          role="button"
                          class="px-1.5 py-0.5"
                          onPress={() => {
                            const next = renameDraft().trim();
                            renamingId.set(null);
                            if (next) props.onRenameSession(s().id, next);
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

      {/* Ultra-Clean Bottom Footer: Settings Only */}
      <View class="p-2.5 border-t border-border/60">
        <View
          role="button"
          accessibilityLabel="Settings"
          class="px-2.5 py-2 rounded-[9px] hover:bg-muted/70 active:scale-[0.98] flex-row items-center justify-between transition-all duration-150"
          onPress={props.onOpenSettings}
        >
          <View class="flex-row items-center gap-2.5">
            <Icon name="settings" size={14} tone="muted" />
            <Text class="text-[13px] text-muted-foreground">{props.t().settingsLabel}</Text>
          </View>
          <Text class="text-[11px] text-muted-foreground/70">⌘,</Text>
        </View>
      </View>
    </View>
  );
}
