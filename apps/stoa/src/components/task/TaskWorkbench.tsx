import { batch, computed, effect, Scroll, signal, Text, View, windowSize, type JSX, type PressEvent } from "nsh";
import { Tooltip } from "nsh/base";
import { isCloudConfigReady } from "../../inference/cloud-presets";
import { tr, type I18nKey } from "../../i18n";
import { applyDownloadedOta, otaReadyInfo, otaState } from "../../ota-updater";
import { detectPlatform } from "../../platform";
import { addTask } from "../../controllers/scheduler";
import { formatMoment, formatSchedule, nextRunAt, parseSchedule } from "../../schedule";
import { titleOf as threadTitle, type AppStore } from "../../store/useAppStore";
import { taskHeading, taskStateOf, type TaskActivity } from "../../task-state";
import { friendlyModelName } from "../../inference/model-names";
import type { Session } from "../../types";
import { Icon } from "../Icon";
import { isActionMenuOpen, openActionMenu } from "../ui/ActionMenu";
import { Enter, LiveDot } from "../ui/Enter";
import {
  GLASS_CHROME_STYLE,
  GLASS_PILL_STYLE,
  glassActiveRowClass,
  glassCanvasCardClass,
  glassClusterClass,
  titleBarInsets,
} from "../ui/glass";
import { greetingKey, HomeIntro } from "./HomeIntro";
import { TaskControls } from "./TaskControls";
import { TaskPage } from "./TaskPage";
import { TaskSidebar } from "./TaskSidebar";
import { TaskTitle } from "./TaskTitle";
import { WorkCopyBar } from "./WorkCopyBar";
import { isInlineEditing, type TurnActions } from "./TurnView";

/** Below this width the list and the files panel leave too little room for the conversation together. */
const BOTH_SIDES_MIN_WIDTH = 1080;

/** What the shared composer is given while an item is on screen. */
export interface TaskComposerOptions {
  placeholder: string;
  hideWorkspace: () => boolean;
  controls: () => JSX.Element;
  onSend: () => void;
}

export interface TaskWorkbenchProps {
  store: AppStore;
  turnActions: TurnActions;
  speakingMsgId: () => string | null;
  notificationsOpen: () => boolean;
  terminalListOpen?: () => boolean;
  unreadNotifications: () => number;
  onToggleNotifications: () => void;
  renderComposer: (placement: "up" | "down", task: TaskComposerOptions) => JSX.Element;
  scheduledPage: () => JSX.Element;
  onNew: () => void;
  onNewInWorkspace?: (dir: string) => void;
  onSelect: (id: string) => void;
  openTabIds?: () => string[];
  onCloseTab?: (id: string) => void;
  sidebarWidth?: () => number;
  onStartResizeSidebar?: (e: PressEvent) => void;
  onResetSidebarWidth?: () => void;
  /** True when no right dock/sources drawer is open, so this header touches the window's right edge (Windows/Linux caption buttons). */
  touchesWindowRight?: () => boolean;
  onSend: () => void;
  onDelete: (ids: string[]) => void;
  onExport: (id: string) => void;
  onUpdateSession: (id: string, fn: (s: Session) => Session) => void;
  onSetPermissionMode: (mode: "ask" | "readonly" | "auto") => void;
  onOpenModels: () => void;
  /** A subscription found on this computer that can answer right away. */
  subscription?: () => { name: string; use: () => void } | null;
  /** It is still being checked which subscriptions this computer is signed in to. */
  lookingForModel?: () => boolean;
  onFocusComposer?: () => void;
  /** Whether there may be conversations held in the terminal to go on with. */
  hasTerminal?: () => boolean;
  onOpenTerminal?: () => void;
  onOpenSettings: () => void;
  /** What a conversation changed in its own copy of the folder. */
  onMergeCopy: (id: string) => void;
  onDiscardCopy: (id: string) => void;
  onResolveConflicts: (s: Session) => void;
  onToggleFiles: () => void;
  onNotice: (msg: string) => void;
}

/** The desktop interface: conversations by state, and one of them at a time. */
export function TaskWorkbench(props: TaskWorkbenchProps) {
  const { store } = props;
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(store.locale(), k, p);
  const renamingId = signal<string | null>(null);
  /** Conversations ticked for deletion, or null outside that mode. */
  const selectedIds = signal<string[] | null>(null);
  const scheduleOff = signal(false);
  const platform = detectPlatform();
  const mac = platform === "macos";

  const activity = store.taskActivity;
  const queuedTextsOf = (id: string) =>
    store.queued().filter((q) => q.sessionId === id).map((q) => q.text);
  const titleOf = (s: Session) =>
    s.title || (queuedTextsOf(s.id)[0] ?? threadTitle(s, store.t()));

  const session = store.activeSession;
  const lastPart = (path: string | undefined) => path?.split(/[/\\]/).filter(Boolean).pop() ?? "";
  const heading = () =>
    session().messages.length > 0 ? taskHeading(session()).replace(/\s+/g, " ") : titleOf(session());
  const meta = () => {
    const model = session().messages.findLast((m) => m.role === "assistant")?.modelName ?? "";
    return [lastPart(session().workspaceDir), friendlyModelName(model)].filter(Boolean).join(" · ");
  };
  const rename = (title: string | null) => {
    if (renamingId() !== session().id) return;
    renamingId.set(null);
    const next = title?.trim();
    if (next) props.onUpdateSession(session().id, (s) => ({ ...s, title: next }));
  };
  const greeting = greetingKey(new Date().getHours());
  /** Where a request goes and who answers it. */
  const homeLine = () => {
    const project = lastPart(store.workspaceDir());
    const model = store.autoRoute() ? "" : friendlyModelName(store.currentModelDisplay());
    if (project) return model ? L("home.projectModel", { project, model }) : L("home.project", { project });
    return model ? L("home.model", { model }) : L("home.plain");
  };
  const state = () => taskStateOf(session().id, activity());
  const isScheduledPage = () => store.mainView() === "scheduled";
  const isBlank = () =>
    store.isEmptyThread() && state() === "done" && !store.startingIds().includes(session().id);
  const hasDraft = computed(() => Boolean(store.draft().trim()));
  const ofThis = <T extends { sessionId: string }>(ask: T | null) => (ask?.sessionId === session().id ? ask : null);
  const isCovered = () =>
    store.drawerOpen() ||
    store.searchOpen() ||
    store.shortcutsOpen() ||
    store.quickAskOpen() ||
    store.compareModalPrompt() !== null ||
    props.notificationsOpen() ||
    (props.terminalListOpen?.() ?? false) ||
    isActionMenuOpen() ||
    store.pendingWebSetup() !== null ||
    store.activePopover() !== null ||
    isInlineEditing();
  const waitingElsewhere = () => {
    const id = activity().needsUserIds.find((other) => other !== session().id || isScheduledPage());
    return store.sessions().find((s) => s.id === id) ?? null;
  };

  const schedule = computed(() => {
    // A task keeps only its words, so what is attached would be lost
    if (!isBlank() || store.pendingImages().length > 0 || store.attachedDocs().length > 0) return null;
    const text = store.draft().trim();
    return text && !scheduleOff() ? parseSchedule(text) : null;
  });
  effect(() => {
    if (!store.draft().trim()) scheduleOff.set(false);
  });
  const isModelReady = () =>
    store.routeTarget() === "local"
      ? store.status().state === "online" ||
        store.allModels().some((m) => Boolean(store.cachedModels()[m.id]))
      : isCloudConfigReady(store.cloudConfig(), store.cloudProviderUrls());

  const showsExamples = () =>
    !store.draft() && store.pendingImages().length === 0 && store.attachedDocs().length === 0;
  const subscription = () => props.subscription?.() ?? null;

  // In a narrow window the side opened last stays
  let hadFiles = store.workspacePanelOpen();
  effect(() => {
    const files = store.workspacePanelOpen();
    const crowded = files && store.sidebarOpen() && windowSize().width < BOTH_SIDES_MIN_WIDTH;
    const openedLast = files && !hadFiles ? "files" : "list";
    hadFiles = files;
    if (!crowded) return;
    if (openedLast === "files") store.sidebarOpen.set(false);
    else store.workspacePanelOpen.set(false);
  });

  const send = () => {
    const plan = store.openQuestion() ? null : schedule();
    if (!plan) {
      props.onSend();
      return;
    }
    const { prompt, ...timing } = plan;
    const now = Date.now();
    const task = addTask(
      store,
      {
        ...timing,
        title: prompt.length > 40 ? `${prompt.slice(0, 40)}…` : prompt,
        prompt,
        workspaceDir: store.workspaceDir() || undefined,
      },
      now,
    );
    store.draft.set("");
    props.onNotice(
      L("task.scheduled", {
        when: formatSchedule(timing, store.locale()),
        first: formatMoment(nextRunAt(task, now), now, store.locale()),
      }),
    );
  };

  const openItemMenu = (s: Session, at?: { x: number; y: number }) => {
    openActionMenu({
      anchor: at,
      items: [
        {
          id: "rename",
          icon: "pen-line",
          label: L("sidebar.renameThread"),
          onSelect: () => {
            props.onSelect(s.id);
            renamingId.set(s.id);
          },
        },
        {
          id: "pin",
          icon: "pin",
          label: L(s.pinned ? "sidebar.unpinThread" : "sidebar.pinThread"),
          onSelect: () => props.onUpdateSession(s.id, (cur) => ({ ...cur, pinned: !cur.pinned })),
        },
        {
          id: "export",
          icon: "download",
          label: L("common.exportMd"),
          onSelect: () => props.onExport(s.id),
        },
        {
          id: "select-many",
          icon: "sliders",
          label: L("task.selectMany"),
          onSelect: () =>
            batch(() => {
              store.sidebarOpen.set(true);
              selectedIds.set([s.id]);
            }),
        },
        { type: "separator", id: "sep-del" },
        {
          id: "delete",
          label: L("common.delete"),
          destructive: true,
          onSelect: () => props.onDelete([s.id]),
        },
      ],
    });
  };

  const composerOptions: TaskComposerOptions = {
    get placeholder() {
      if (isBlank()) return L("task.newPlaceholder");
      if (store.openQuestion()) return L("task.answerHere");
      return state() === "done" ? L("task.followupDone") : L("task.followupRunning");
    },
    hideWorkspace: () => !isBlank(),
    controls: () => (
      <TaskControls
        locale={store.locale}
        autoRoute={store.autoRoute}
        modelLabel={store.currentModelDisplay}
        permissionMode={store.permissionMode}
        cliPermission={store.cliPermission}
        webSearchEnabled={store.webSearchEnabled}
        enableThinking={store.enableThinking}
        reasoningEffort={store.reasoningEffort}
        menuOpen={() => store.activePopover() === "controls"}
        onToggleMenu={() => store.togglePopover("controls")}
      />
    ),
    onSend: send,
  };

  const headerButton = "w-7 h-7 rounded-lg hover:bg-background/45 dark:hover:bg-white/10 items-center justify-center active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring";
  const openTabs = computed(() => {
    const ids = props.openTabIds?.() ?? [];
    const byId = new Map(store.sessions().map((s) => [s.id, s]));
    return ids.map((id) => byId.get(id)).filter((s): s is Session => Boolean(s));
  });

  return (
    <View class="flex-1 flex-row min-w-0">
      <If when={store.sidebarOpen()}>
        <TaskSidebar
          locale={store.locale}
          sessions={store.sessions}
          selectedId={() => (isScheduledPage() || isBlank() ? null : session().id)}
          activity={activity}
          titleOf={titleOf}
          scheduledTasks={store.scheduledTasks}
          scheduledOpen={isScheduledPage}
          width={props.sidebarWidth}
          onSearch={() => store.searchOpen.set(true)}
          onNew={props.onNew}
          onNewInWorkspace={props.onNewInWorkspace}
          onToggleSidebar={() => store.sidebarOpen.update((v) => !v)}
          onSelect={props.onSelect}
          onMenu={openItemMenu}
          onOpenScheduled={() => store.mainView.set("scheduled")}
          onOpenSettings={props.onOpenSettings}
          onOpenModels={props.onOpenModels}
          downloadProgress={store.downloadProgress}
          onApplyUpdate={() => void applyDownloadedOta(store.locale(), true, props.onNotice, store.isGenerating)}
          marked={selectedIds}
          onMark={(ids) => selectedIds.set(ids)}
          onDeleteMarked={() => {
            props.onDelete(selectedIds() ?? []);
            selectedIds.set(null);
          }}
        />
        <If when={Boolean(props.onStartResizeSidebar)}>
          <View
            accessibilityLabel={L("desktopShell.resetPaneWidth")}
            tooltip={<Tooltip>{L("desktopShell.resetPaneWidth")}</Tooltip>}
            class={`w-1.5 h-full items-center justify-center group ${mac ? "" : "-ml-1"}`}
            style={{ cursor: "col-resize" }}
            onPressDown={(e) => {
              if (e.clickCount >= 2) props.onResetSidebarWidth?.();
              else props.onStartResizeSidebar?.(e);
            }}
          >
            <View class="w-0.5 h-16 rounded-full bg-transparent group-hover:bg-foreground/20 transition-colors" />
          </View>
        </If>
      </If>

      {/* Center Column: macOS translucent Liquid Glass chrome framing elevated Ranui Graphite canvas */}
      <View
        class={`flex-1 min-w-0 flex-col ${
          mac ? `bg-transparent pr-2 pb-1 ${store.sidebarOpen() ? "" : "pl-2"}` : "bg-sidebar"
        }`}
      >
        <View
          desktop={{ windowDrag: true }}
          class="h-11 flex-row items-center justify-between gap-2"
          style={{
            paddingLeft: store.sidebarOpen() ? (mac ? 4 : 12) : Math.max(mac ? 4 : 12, titleBarInsets().left),
            paddingRight:
              props.touchesWindowRight?.() === false ? (mac ? 2 : 8) : Math.max(mac ? 4 : 12, titleBarInsets().right),
          }}
        >
          <If when={!store.sidebarOpen()}>
            <View
              class={`h-8 px-0.5 rounded-xl flex-row items-center gap-0.5 shrink-0 ${glassClusterClass(platform)}`}
              style={mac ? GLASS_PILL_STYLE : undefined}
            >
              <View
                role="button"
                accessibilityLabel={L("a11y.toggleSidebar")}
                tooltip={<Tooltip>{L("a11y.toggleSidebar")}</Tooltip>}
                class={headerButton}
                onPress={() => store.sidebarOpen.update((v) => !v)}
              >
                <Icon name="panel-left" size={14} tone="muted" />
              </View>
              <View
                role="button"
                accessibilityLabel={L("task.newItem")}
                tooltip={<Tooltip>{`${L("task.newItem")} ${mac ? "⌘N" : "Ctrl+N"}`}</Tooltip>}
                class={headerButton}
                onPress={props.onNew}
              >
                <Icon name="plus" size={14} tone="muted" />
              </View>
              <View
                role="button"
                accessibilityLabel={L("sidebar.settings")}
                tooltip={<Tooltip>{L("sidebar.settings")}</Tooltip>}
                class={headerButton}
                onPress={props.onOpenSettings}
              >
                <Icon name="settings" size={14} tone="muted" />
              </View>
            </View>
          </If>

          {/* Multi-Session Liquid Glass Tab Bar (falls back to single TaskTitle when <= 1 tab or renaming) */}
          <If
            when={!isScheduledPage() && openTabs().length > 1 && renamingId() === null}
            else={
              <If when={!isBlank() && !isScheduledPage()} else={<View class="flex-1" />}>
                <TaskTitle
                  locale={store.locale}
                  title={heading}
                  meta={meta}
                  renaming={() => renamingId() === session().id}
                  onStartRename={() => renamingId.set(session().id)}
                  onRename={rename}
                />
              </If>
            }
          >
            <View class="flex-1 min-w-0 flex-row items-center gap-1">
              <Scroll horizontal class="shrink min-w-0">
                <View class="flex-row items-center gap-1 py-0.5">
                  <Each of={openTabs()} key={(tab) => tab.id}>
                    {(tab) => {
                      const active = () => tab().id === session().id && !isScheduledPage();
                      const tabState = () => taskStateOf(tab().id, activity());
                      return (
                        <View
                          role="tab"
                          accessibilityState={{ selected: active() }}
                          class={`h-7 pl-2.5 pr-1.5 rounded-xl flex-row items-center gap-1.5 max-w-44 transition-colors ${
                            active()
                              ? glassActiveRowClass(platform)
                              : "bg-transparent border border-transparent hover:bg-background/30 dark:hover:bg-white/8"
                          }`}
                          style={active() && mac ? GLASS_CHROME_STYLE : undefined}
                          onPress={(e) => {
                            if (active() && e.clickCount >= 2) {
                              renamingId.set(tab().id);
                            } else {
                              props.onSelect(tab().id);
                            }
                          }}
                        >
                          <If when={tabState() === "running"}>
                            <LiveDot small />
                          </If>
                          <If when={tabState() === "waiting"}>
                            <View class="w-1.5 h-1.5 rounded-full shrink-0 bg-amber-500" />
                          </If>
                          <Text
                            class={`text-xs shrink min-w-0 ${
                              active()
                                ? "font-semibold text-foreground"
                                : mac
                                  ? "text-foreground/70"
                                  : "text-muted-foreground"
                            }`}
                            style={{ numberOfLines: 1 }}
                          >
                            {titleOf(tab())}
                          </Text>
                          <If when={Boolean(props.onCloseTab)}>
                            <View
                              role="button"
                              accessibilityLabel={L("desktopShell.closeTab")}
                              class="w-4 h-4 rounded-md hover:bg-foreground/10 items-center justify-center shrink-0"
                              onPress={() => props.onCloseTab?.(tab().id)}
                            >
                              <Text class="text-xs text-muted-foreground">×</Text>
                            </View>
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </Scroll>
              <View
                role="button"
                accessibilityLabel={L("task.newItem")}
                tooltip={<Tooltip>{`${L("task.newItem")} ${mac ? "⌘N" : "Ctrl+N"}`}</Tooltip>}
                class={`w-7 h-7 rounded-lg items-center justify-center active:scale-95 transition-colors shrink-0 ${
                  mac ? "hover:bg-background/40 dark:hover:bg-white/10" : "hover:bg-muted"
                }`}
                onPress={props.onNew}
              >
                <Icon name="plus" size={13} tone="muted" />
              </View>
            </View>
          </If>

          <View class="flex-row items-center gap-1.5 shrink-0">
            <If when={!store.sidebarOpen() && otaState() === "ready" && Boolean(otaReadyInfo())}>
              <View
                role="button"
                accessibilityLabel={L("ota.restartPill")}
                tooltip={<Tooltip>{`${L("ota.restartPill")} (#${otaReadyInfo()?.build ?? ""})`}</Tooltip>}
                class="h-7 px-2.5 rounded-xl bg-accent/18 border border-accent/35 hover:bg-accent/25 active:scale-95 flex-row items-center gap-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
                style={mac ? GLASS_PILL_STYLE : undefined}
                onPress={() => void applyDownloadedOta(store.locale(), true, props.onNotice, store.isGenerating)}
              >
                <Icon name="download" size={13} tone="accent" />
                <Text class="text-xs font-medium text-accent dark:text-foreground">{L("ota.restartPill")}</Text>
              </View>
            </If>
            <View
              class={`h-8 px-0.5 rounded-xl flex-row items-center gap-0.5 ${glassClusterClass(platform)}`}
              style={mac ? GLASS_PILL_STYLE : undefined}
            >
              <View
                role="button"
                accessibilityLabel={L("notifications.title")}
                tooltip={<Tooltip>{L("notifications.title")}</Tooltip>}
                class={`relative ${headerButton} ${props.notificationsOpen() ? "bg-background/60 dark:bg-white/15" : ""}`}
                onPress={props.onToggleNotifications}
              >
                <Icon name="bell" size={14} tone={props.notificationsOpen() ? "foreground" : "muted"} />
                <If when={props.unreadNotifications() > 0}>
                  <View class="absolute top-1.5 right-1.5 w-1.5 h-1.5 rounded-full bg-accent" />
                </If>
              </View>
              <If when={!isScheduledPage()}>
                <View
                  role="button"
                  accessibilityLabel={L("a11y.toggleWorkspaceDock")}
                  tooltip={<Tooltip>{L("a11y.toggleWorkspaceDock")}</Tooltip>}
                  class={`${headerButton} ${store.workspacePanelOpen() ? "bg-background/60 dark:bg-white/15" : ""}`}
                  onPress={props.onToggleFiles}
                >
                  <Icon name="folder" size={14} tone={store.workspacePanelOpen() ? "foreground" : "muted"} />
                </View>
                <If when={!isBlank()}>
                  <View
                    role="button"
                    accessibilityLabel={L("task.more")}
                    class={headerButton}
                    onPress={(e) => openItemMenu(session(), e.pagePosition)}
                  >
                    <Text class="text-xs font-medium text-muted-foreground">···</Text>
                  </View>
                </If>
              </If>
            </View>
          </View>
        </View>

        {/* Seamless Hairline Pro Main Canvas (top border-t, flush above StatusStrip) */}
        <View class={`flex-1 min-h-0 flex-col ${glassCanvasCardClass(platform)}`}>
        <If when={waitingElsewhere() !== null}>
          <View class="px-6 pt-3 pb-1">
            <View class="w-full max-w-2xl mx-auto pl-3.5 pr-1.5 h-10 rounded-r-xl bg-secondary border-l-2 border-amber-500 flex-row items-center gap-3">
              <Text class="flex-1 min-w-0 text-sm text-foreground" style={{ numberOfLines: 1 }}>
                {L("task.waitingElsewhere", {
                  title: ((s) => (s ? titleOf(s) : ""))(waitingElsewhere()),
                })}
              </Text>
              <View
                role="button"
                class="h-7 px-2.5 rounded-lg bg-primary hover:opacity-90 items-center justify-center active:scale-95 focus-visible:ring-2 focus-visible:ring-ring"
                onPress={() => props.onSelect(waitingElsewhere()?.id ?? session().id)}
              >
                <Text class="text-xs font-medium text-primary-foreground">{L("task.look")}</Text>
              </View>
            </View>
          </View>
        </If>

        <If
          when={isScheduledPage()}
          else={
            <If
              when={isBlank()}
              else={
                <View class="flex-1 flex-col">
                  <If
                    when={session().messagesLoaded !== false}
                    else={
                      <View class="flex-1 px-8 pt-2">
                        <View class="w-full max-w-2xl mx-auto flex-col gap-3">
                          <If
                            when={Boolean(session().loadError)}
                            else={
                              <View class="flex-col gap-3 opacity-60">
                                <View class="h-4 w-48 rounded-md bg-muted self-end" />
                                <View class="h-4 w-full rounded-md bg-muted" />
                                <View class="h-4 w-3/4 rounded-md bg-muted" />
                              </View>
                            }
                          >
                            <Text class="text-sm text-muted-foreground">{L("task.noLoad")}</Text>
                            <View
                              role="button"
                              class="h-8 px-3 self-start rounded-lg bg-secondary border border-border items-center justify-center hover:bg-muted active:scale-95 focus-visible:ring-2 focus-visible:ring-ring"
                              onPress={() => props.onUpdateSession(session().id, (s) => ({ ...s, loadError: undefined }))}
                            >
                              <Text class="text-sm font-medium text-foreground">{L("task.retry")}</Text>
                            </View>
                          </If>
                        </View>
                      </View>
                    }
                  >
                    <Each of={[session().id]} key={(id) => id}>
                      {() => (
                        <TaskPage
                          t={store.t}
                          locale={store.locale}
                          session={session}
                          state={state}
                          queuedTexts={() => queuedTextsOf(session().id)}
                          overlay={store.streamingOverlay}
                          busy={store.isOpenRunning}
                          pendingApproval={() =>
                            ofThis(store.pendingApproval())
                          }
                          pendingQuestion={() =>
                            ofThis(store.pendingAskUser())
                          }
                          // With a draft in the box, the same keys are about the draft
                          covered={() => isCovered() || hasDraft()}
                          speakingMsgId={props.speakingMsgId}
                          processView={store.processView}
                          jumpTo={() => store.jumpTargetIn(session().id)}
                          onJumped={() => store.jumpToMessage.set(null)}
                          starting={() => store.startingIds().includes(session().id)}
                          engineLog={store.engineLog}
                          actions={props.turnActions}
                        />
                      )}
                    </Each>
                  </If>
                  <View class="px-6 pb-4 pt-2">
                    <WorkCopyBar
                      locale={store.locale}
                      sessionId={() => session().id}
                      copy={() => session().workCopy ?? null}
                      busy={() => state() !== "done"}
                      onMerge={() => props.onMergeCopy(session().id)}
                      onResolve={() => props.onResolveConflicts(session())}
                      onDiscard={() => props.onDiscardCopy(session().id)}
                    />
                    {props.renderComposer("up", composerOptions)}
                  </View>
                </View>
              }
            >
              <View class="flex-1 px-8 flex-col">
                <View class="h-1/6 max-h-36" />
                <View class="w-full max-w-2xl mx-auto flex-col gap-4">
                  <Enter class="px-1 pb-1 flex-col gap-2">
                    <View class="self-start h-6 px-2.5 rounded-full bg-secondary border border-border flex-row items-center gap-1.5">
                      <View class={`w-1.5 h-1.5 rounded-full ${isModelReady() ? "bg-emerald-500" : "bg-amber-500"}`} />
                      <Text class="text-xs font-medium text-muted-foreground" style={{ numberOfLines: 1 }}>
                        {homeLine()}
                      </Text>
                    </View>
                    <Text class="text-3xl leading-10 font-semibold tracking-tight text-foreground">{L(greeting)}</Text>
                  </Enter>
                  {props.renderComposer("down", composerOptions)}
                  <If when={schedule() !== null}>
                    <View class="px-1 flex-row items-center gap-3">
                      <View class="h-7 pl-2.5 pr-1 rounded-lg bg-accent/10 flex-row items-center gap-1.5">
                        <Icon name="clock" size={12} tone="accent" />
                        <Text class="text-xs font-medium text-accent dark:text-foreground">
                          {((s) => (s ? formatSchedule(s, store.locale()) : ""))(schedule())}
                        </Text>
                        <View
                          role="button"
                          accessibilityLabel={L("task.scheduleDismiss")}
                          tooltip={<Tooltip>{L("task.scheduleDismiss")}</Tooltip>}
                          class="w-5 h-5 rounded items-center justify-center hover:bg-accent/15 focus-visible:ring-2 focus-visible:ring-ring"
                          onPress={() => scheduleOff.set(true)}
                        >
                          <Text class="text-xs text-accent dark:text-foreground">×</Text>
                        </View>
                      </View>
                      <Text class="flex-1 text-xs text-muted-foreground">{L("task.scheduleHint")}</Text>
                    </View>
                  </If>
                  <If when={!isModelReady() && !store.isLaunching()}>
                    <View class="px-1 flex-row items-center gap-1.5">
                      <If when={!props.lookingForModel?.()} else={
                        <>
                          <LiveDot small />
                          <Text class="text-sm text-muted-foreground">{L("home.looking")}</Text>
                        </>
                      }>
                      <Text class="text-sm text-muted-foreground">{L("task.needsModel")}</Text>
                      <View
                        role="button"
                        class="rounded focus-visible:ring-2 focus-visible:ring-ring"
                        onPress={() => (subscription() ?? { use: props.onOpenModels }).use()}
                      >
                        <Text class="text-sm font-medium text-accent">
                          {((s) => (s ? L("notices.useSubscription", { name: s.name }) : L("task.chooseModel")))(
                            subscription(),
                          )}
                        </Text>
                      </View>
                      </If>
                    </View>
                  </If>
                  <If when={showsExamples()}>
                    <HomeIntro
                      locale={store.locale}
                      sessions={store.sessions}
                      activity={activity}
                      titleOf={titleOf}
                      project={() => lastPart(store.workspaceDir())}
                      starters={() => store.t().starterChips}
                      hasTerminal={props.hasTerminal}
                      onOpenTerminal={props.onOpenTerminal}
                      onSelect={props.onSelect}
                      onSuggest={(prompt) => {
                        store.draft.set(prompt);
                        props.onFocusComposer?.();
                      }}
                    />
                  </If>
                </View>
              </View>
            </If>
          }
        >
          {props.scheduledPage()}
        </If>
        </View>
      </View>
    </View>
  );
}
