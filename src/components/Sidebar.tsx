import { cleanup, colorScheme, computed, effect, Image, keymap, safeArea, Scroll, Text, View, signal } from "nsh";
import { Input } from "nsh/base";
import appIcon from "../../assets/logo-mark.png";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import { otaReadyInfo, otaState } from "../ota-updater";
import { isMobilePlatform, isWebPlatform, openDownloadPage } from "../platform";
import { hasFailed } from "../task-state";
import { titleOf } from "../store/useAppStore";
import type { Session } from "../types";
import { Icon } from "./Icon";

export interface SidebarProps {
  t: () => UiStrings;
  locale?: () => Locale;
  sessions: () => Session[];
  activeSessionId: () => string;
  generatingSessionId?: () => string | null;
  pendingApproval?: () => boolean;
  remoteDeviceName?: () => string | null;
  remoteConnected?: () => boolean;
  onOpenComputer?: () => void;
  unreadNotifications?: () => number;
  onOpenNotifications?: () => void;
  onOpenSearch: () => void;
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
  const isWeb = isWebPlatform();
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
      generatingId: props.generatingSessionId?.(),
      pendingApproval: props.pendingApproval?.(),
      activeId: props.activeSessionId(),
      attentionLabel: L("sidebar.groupAttention"),
    }),
  );

  const mobileActionSession = signal<Session | null>(null);

  const formatSessionMeta = (s: Session): string => {
    const parts: string[] = [];
    if (props.generatingSessionId?.() === s.id) {
      parts.push(
        props.pendingApproval?.()
          ? L("mobileHub.sidebarNeedsApproval")
          : L("mobileHub.sidebarGenerating"),
      );
    } else if (typeof s.updatedAt === "number" && s.updatedAt > 0) {
      const diffMs = Math.max(0, Date.now() - s.updatedAt);
      const mins = Math.floor(diffMs / 60000);
      if (mins < 1) parts.push(L("mobileHub.timeJustNow"));
      else if (mins < 60) parts.push(L("mobileHub.timeMinsAgo", { count: mins }));
      else if (mins < 1440) parts.push(L("mobileHub.timeHoursAgo", { count: Math.floor(mins / 60) }));
      else {
        const d = new Date(s.updatedAt);
        parts.push(`${d.getMonth() + 1}/${d.getDate()}`);
      }
    }
    const msgCount = s.messages.length;
    if (msgCount > 0) {
      parts.push(L("mobileHub.msgCount", { count: msgCount }));
    }
    return parts.join(" · ");
  };

  const openThreadMenu = (s: Session) => {
    if (props.readOnly?.()) return;
    mobileActionSession.set(s);
  };

  return (
    <View
      class={`${isWeb ? "w-60" : "w-80"} shrink-0 bg-sidebar border-r border-sidebar-border flex-col relative`}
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
          class="px-2.5 py-2.5 rounded-lg hover:bg-sidebar-accent/80 active:scale-95 flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onNewThread}
        >
          <View class="flex-row items-center gap-2.5">
            <Icon name="pen-line" size={14} tone="foreground" />
            <Text class="text-sm font-medium text-sidebar-foreground">{props.t().newThread}</Text>
          </View>
        </View>

        <View
          role="button"
          class="px-2.5 py-2.5 rounded-lg hover:bg-sidebar-accent/80 active:scale-95 flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onOpenSearch}
        >
          <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
            <Icon name="search" size={14} tone="muted" />
            <Text class="text-sm text-sidebar-foreground/85" style={{ numberOfLines: 1 }}>
              {props.t().searchThreads}
            </Text>
          </View>
        </View>

      </View>

      {/* Grouped Thread List with Soft Edge Fade Overlays (GPUI-native linear gradient) */}
      <View class="flex-1 relative">
        <Scroll class="flex-1" contentClass="px-2.5 pt-4 pb-4">
          <Each of={groups()} key={(g) => g.label}>
            {(group) => (
              <View class="mb-3.5">
                <Text class="px-2.5 pt-1.5 pb-1 text-xs leading-4 font-medium tracking-wide text-muted-foreground/65">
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
                          onContextMenu={() => openThreadMenu(s())}
                        >
                          <If
                              when={
                                props.generatingSessionId?.() === s().id ||
                                Boolean(s().unread) ||
                                hasFailed(s())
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
                                      : hasFailed(s())
                                        ? "#dc2626"
                                        : "#3b82f6",
                                }}
                              />
                            </If>
                            <If when={Boolean(s().workspaceDir)}>
                              <Icon name="folder" size={11} tone="muted" />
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
                            <If when={Boolean(formatSessionMeta(s()))}>
                              <Text
                                class={`text-xs mt-0.5 ${
                                  props.generatingSessionId?.() === s().id
                                    ? props.pendingApproval?.()
                                      ? "text-amber-500"
                                      : "text-emerald-500"
                                    : "text-muted-foreground/70"
                                }`}
                                style={{ numberOfLines: 1 }}
                              >
                                {formatSessionMeta(s())}
                              </Text>
                            </If>
                          </View>
                          <If when={!props.readOnly?.()}>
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
                          class="px-2 h-8 mb-0.5 rounded-lg bg-background border border-accent flex-row items-center gap-1"
                          onKeyDown={(e) => {
                            if (e.key === "Escape") renamingId.set(null);
                          }}
                        >
                          <Input
                            autoFocus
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
                            class="px-1.5 py-0.5"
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

      {/* Mobile Thread Action Sheet */}
      <If when={Boolean(mobileActionSession())}>
        <View
          class="absolute inset-0 z-40 bg-black/40 justify-end"
          role="button"
          onPress={() => mobileActionSession.set(null)}
        >
          <View
            class="bg-card border-t border-border rounded-t-2xl p-3 flex-col gap-1.5"
            style={{ paddingBottom: Math.max(safeArea().bottom, 16) }}
            onPress={() => {}}
          >
            <View class="w-8 h-1 rounded-full bg-muted-foreground/30 self-center mb-1" />
            <Text class="px-2 pb-1 text-xs font-medium text-muted-foreground" style={{ numberOfLines: 1 }}>
              {titleOf(mobileActionSession(), props.t())}
            </Text>
            <View
              role="button"
              class="px-3 py-2.5 rounded-xl bg-secondary active:scale-95"
              onPress={() => {
                const s = mobileActionSession();
                mobileActionSession.set(null);
                if (s) {
                  renamingId.set(s.id);
                  renameDraft.set(s.title);
                }
              }}
            >
              <Text class="text-sm text-foreground">{props.t().renameThread}</Text>
            </View>
            <View
              role="button"
              class="px-3 py-2.5 rounded-xl bg-secondary active:scale-95"
              onPress={() => {
                const s = mobileActionSession();
                mobileActionSession.set(null);
                if (s) props.onTogglePinSession(s.id);
              }}
            >
              <Text class="text-sm text-foreground">
                {mobileActionSession()?.pinned ? props.t().unpinThread : props.t().pinThread}
              </Text>
            </View>
            <View
              role="button"
              class="px-3 py-2.5 rounded-xl bg-secondary active:scale-95"
              onPress={() => {
                const s = mobileActionSession();
                mobileActionSession.set(null);
                if (s) props.onExportSession(s.id);
              }}
            >
              <Text class="text-sm text-foreground">{props.t().exportMd}</Text>
            </View>
            <If when={props.sessions().length > 1}>
              <View
                role="button"
                class="px-3 py-2.5 rounded-xl bg-destructive/15 active:scale-95"
                onPress={() => {
                  const s = mobileActionSession();
                  mobileActionSession.set(null);
                  if (s) props.onDeleteSession(s.id);
                }}
              >
                <Text class="text-sm font-medium text-destructive">{props.t().deleteThread}</Text>
              </View>
            </If>
          </View>
        </View>
      </If>

      {/* Bottom Footer: Web Native-App Download Card + Settings */}
      <View
        class="p-2.5 border-t border-sidebar-border flex-col gap-2"
        style={!isWeb ? { paddingBottom: Math.max(safeArea().bottom, 12) } : undefined}
      >
        <If when={isWeb}>
          <View
            role="button"
            accessibilityLabel={L("web.nativeCardTitle")}
            class="px-3 py-2.5 rounded-xl bg-card border border-border/80 hover:border-foreground/25 active:scale-95 flex-col gap-1 transition-all duration-150"
            onPress={openDownloadPage}
          >
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-row items-center gap-1.5">
                <Icon name="download" size={12} tone="foreground" />
                <Text class="text-xs font-medium text-foreground">
                  {L("web.nativeCardTitle")}
                </Text>
              </View>
              <Icon name="chevron-right" size={11} tone="muted" />
            </View>
            <Text class="text-xs text-muted-foreground leading-4">
              {L("web.nativeCardDesc")}
            </Text>
          </View>
        </If>
        <If when={!isWeb && isMobilePlatform() && otaState() === "ready" && Boolean(otaReadyInfo())}>
          <View
            role="button"
            accessibilityLabel={L("ota.readyPill")}
            class="px-3 py-2 rounded-xl bg-accent/15 active:bg-accent/25 flex-row items-center gap-2 transition-colors"
            onPress={() => props.onApplyUpdate?.()}
          >
            <Icon name="download" size={14} tone="accent" />
            <Text class="flex-1 text-xs font-medium text-accent" style={{ numberOfLines: 1 }}>
              {L("ota.readyPill")}
            </Text>
            <Text class="text-xs font-medium text-accent/80 shrink-0">
              {`#${otaReadyInfo()?.build ?? ""}`}
            </Text>
          </View>
        </If>
            <If
              when={!isMobilePlatform()}
              else={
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
                          {L(props.remoteConnected?.() ? "remote.online" : "remote.offline")}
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
              }
            >
              <View
                role="button"
                accessibilityLabel={L("a11y.settings")}
                class="px-2.5 py-2.5 rounded-lg hover:bg-muted/70 active:scale-95 flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
                onPress={props.onOpenSettings}
              >
                <View class="flex-row items-center gap-2.5">
                  <Icon name="settings" size={14} tone="muted" />
                  <Text class="text-sm text-muted-foreground">{props.t().settingsLabel}</Text>
                </View>
              </View>
            </If>
      </View>
    </View>
  );
}
