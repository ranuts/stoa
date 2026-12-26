import { batch, computed, effect, signal, Text, View, type JSX } from "nsh";
import { Tooltip } from "nsh/base";
import { Menu } from "nsh/desktop";
import { isCloudConfigReady } from "../../cloud-presets";
import { tr, type I18nKey } from "../../i18n";
import { detectPlatform } from "../../platform";
import { formatSchedule, parseSchedule } from "../../schedule";
import { nextId, type AppStore } from "../../store/useAppStore";
import { taskStateOf, type TaskActivity } from "../../task-state";
import type { Session } from "../../types";
import { Icon } from "../Icon";
import { TaskControls } from "./TaskControls";
import { TaskPage } from "./TaskPage";
import { TaskSidebar } from "./TaskSidebar";
import type { TurnActions } from "./TurnView";

/** What the shared composer is given while an item is on screen. */
export interface TaskComposerOptions {
  placeholder: string;
  hideWorkspace: () => boolean;
  controls: () => JSX.Element;
  queuedPrompts: () => string[];
  onSend: () => void;
}

export interface TaskWorkbenchProps {
  store: AppStore;
  turnActions: TurnActions;
  speakingMsgId: () => string | null;
  notificationsOpen: () => boolean;
  renderComposer: (placement: "up" | "down", task: TaskComposerOptions) => JSX.Element;
  scheduledPage: () => JSX.Element;
  onNew: () => void;
  onSelect: (id: string) => void;
  onSend: () => void;
  onDelete: (id: string) => void;
  onExport: (id: string) => void;
  onUpdateSession: (id: string, fn: (s: Session) => Session) => void;
  onSetPermissionMode: (mode: "ask" | "readonly" | "auto") => void;
  onOpenModels: () => void;
  onOpenSettings: () => void;
  onToggleFiles: () => void;
  onNotice: (msg: string) => void;
}

/** The trial desktop interface: a list of items by state, and one item at a time. */
export function TaskWorkbench(props: TaskWorkbenchProps) {
  const { store } = props;
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(store.locale(), k, p);
  const renamingId = signal<string | null>(null);
  const scheduleOff = signal(false);
  const mac = detectPlatform() === "macos";

  const activity = computed<TaskActivity>(() => ({
    generatingSessionId: store.generatingSessionId(),
    needsUser: Boolean(store.pendingApproval() ?? store.pendingAskUser() ?? store.pendingWebSetup()),
    queuedSessionIds: [...store.queuedSessionIds(), store.startingSessionId() ?? ""],
  }));
  const queuedTextsOf = (id: string) =>
    store.queuedPrompts().filter((_, i) => store.queuedSessionIds()[i] === id);
  const titleOf = (s: Session) =>
    s.messagesLoaded !== false && s.messages.length === 0 ? (queuedTextsOf(s.id)[0] ?? s.title) : s.title;

  const session = store.activeSession;
  const state = () => taskStateOf(session().id, activity());
  const isScheduledPage = () => store.mainView() === "scheduled";
  const isBlank = () => store.isEmptyThread() && state() === "done";
  const waitingId = () => (activity().needsUser ? activity().generatingSessionId : null);
  const isCovered = () =>
    store.drawerOpen() ||
    store.searchOpen() ||
    store.quickAskOpen() ||
    store.compareModalPrompt() !== null ||
    props.notificationsOpen();
  const waitingElsewhere = () => {
    const id = waitingId();
    if (!id || (id === session().id && !isScheduledPage())) return null;
    return store.sessions().find((s) => s.id === id) ?? null;
  };

  const schedule = computed(() => {
    if (!isBlank() || store.pendingImages().length > 0) return null;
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

  const send = () => {
    const plan = schedule();
    if (!plan) {
      props.onSend();
      return;
    }
    const { prompt, ...timing } = plan;
    batch(() => {
      store.scheduledTasks.update((list) => [
        {
          ...timing,
          id: nextId("task"),
          title: prompt.length > 40 ? `${prompt.slice(0, 40)}…` : prompt,
          prompt,
          enabled: true,
          createdAt: Date.now(),
          // An interval counts from now; a time of day waits for its first occurrence anyway
          lastRunAt: timing.dailyAtMin === undefined ? Date.now() : undefined,
          workspaceDir: store.workspaceDir() || undefined,
        },
        ...list,
      ]);
      store.draft.set("");
    });
    props.onNotice(L("task.scheduled", { when: formatSchedule(timing, store.locale()) }));
  };

  const openItemMenu = (s: Session, at?: { x: number; y: number }) => {
    void Menu.popup(
      [
        {
          label: L("sidebar.renameThread"),
          onSelect: () => {
            props.onSelect(s.id);
            renamingId.set(s.id);
          },
        },
        {
          label: L(s.pinned ? "sidebar.unpinThread" : "sidebar.pinThread"),
          onSelect: () => props.onUpdateSession(s.id, (cur) => ({ ...cur, pinned: !cur.pinned })),
        },
        { label: L("common.exportMd"), onSelect: () => props.onExport(s.id) },
        { type: "separator" },
        { label: L("common.delete"), onSelect: () => props.onDelete(s.id) },
      ],
      at,
    );
  };

  const composerOptions: TaskComposerOptions = {
    get placeholder() {
      if (isBlank()) return L("task.newPlaceholder");
      return state() === "done" ? L("task.followupDone") : L("task.followupRunning");
    },
    hideWorkspace: () => !isBlank(),
    controls: () => (
      <TaskControls
        locale={store.locale}
        autoRoute={store.autoRoute}
        modelLabel={store.currentModelDisplay}
        permissionMode={store.permissionMode}
        webSearchEnabled={store.webSearchEnabled}
        enableThinking={store.enableThinking}
        onRunAuto={() => store.autoRoute.set(true)}
        onPickModel={() => store.modelMenuOpen.set(true)}
        onSetPermissionMode={props.onSetPermissionMode}
        onToggleWebSearch={() => store.webSearchEnabled.update((v) => !v)}
        onToggleThinking={() => store.enableThinking.update((v) => !v)}
      />
    ),
    queuedPrompts: () => (state() === "queued" && store.isEmptyThread() ? [] : queuedTextsOf(session().id)),
    onSend: send,
  };

  const headerButton = "w-8 h-8 rounded-lg hover:bg-muted items-center justify-center active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring";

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
          onSearch={() => store.searchOpen.set(true)}
          onNew={props.onNew}
          onSelect={props.onSelect}
          onMenu={openItemMenu}
          onOpenScheduled={() => store.mainView.set("scheduled")}
          onOpenSettings={props.onOpenSettings}
          onLeave={() => store.newWorkbench.set(false)}
        />
      </If>

      <View class="flex-1 min-w-0 flex-col bg-background">
        <View
          class={`h-12 pr-3 flex-row items-center justify-between ${
            store.sidebarOpen() ? "pl-3" : mac ? "pl-20" : "pl-3"
          }`}
        >
          <View
            role="button"
            accessibilityLabel={L("a11y.toggleSidebar")}
            tooltip={<Tooltip>{L("a11y.toggleSidebar")}</Tooltip>}
            class={headerButton}
            onPress={() => store.sidebarOpen.update((v) => !v)}
          >
            <Icon name="panel-left" size={15} tone="muted" />
          </View>
          <If when={!isScheduledPage()}>
            <View class="flex-row items-center gap-1">
              <View
                role="button"
                accessibilityLabel={L("a11y.toggleWorkspaceDock")}
                tooltip={<Tooltip>{L("a11y.toggleWorkspaceDock")}</Tooltip>}
                class={headerButton}
                onPress={props.onToggleFiles}
              >
                <Icon name="folder" size={15} tone="muted" />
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
            </View>
          </If>
        </View>

        <If when={waitingElsewhere() !== null}>
          <View class="px-8 pb-3">
            <View class="w-full max-w-2xl mx-auto pl-3.5 pr-1.5 h-10 rounded-xl bg-amber-500/10 flex-row items-center gap-3">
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
                          <Text class="text-2xl leading-8 font-semibold text-foreground">
                            {session().title}
                          </Text>
                          <If when={Boolean(session().loadError)}>
                            <Text class="text-sm text-muted-foreground">{L("task.noLoad")}</Text>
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
                          busy={store.isGenerating}
                          pendingApproval={() =>
                            waitingId() === session().id ? store.pendingApproval() : null
                          }
                          pendingQuestion={() =>
                            waitingId() === session().id ? store.pendingAskUser() : null
                          }
                          // With a draft in the box, the same keys are about the draft
                          covered={() => isCovered() || Boolean(store.draft().trim())}
                          speakingMsgId={props.speakingMsgId}
                          renaming={() => renamingId() === session().id}
                          onRename={(title) => {
                            if (renamingId() !== session().id) return;
                            renamingId.set(null);
                            const next = title?.trim();
                            if (next) props.onUpdateSession(session().id, (s) => ({ ...s, title: next }));
                          }}
                          actions={props.turnActions}
                        />
                      )}
                    </Each>
                  </If>
                  <View class="px-8 pb-5 pt-2">{props.renderComposer("up", composerOptions)}</View>
                </View>
              }
            >
              <View class="flex-1 px-8 flex-col">
                <View class="h-1/4 max-h-52" />
                <View class="w-full max-w-2xl mx-auto flex-col gap-4">
                  <Text class="px-1 text-2xl leading-8 font-semibold text-foreground">
                    {L("task.newTitle")}
                  </Text>
                  {props.renderComposer("down", composerOptions)}
                  <If when={schedule() !== null}>
                    <View class="px-1 flex-row items-center gap-3">
                      <View class="h-7 pl-2.5 pr-1 rounded-lg bg-accent/10 flex-row items-center gap-1.5">
                        <Icon name="clock" size={12} tone="accent" />
                        <Text class="text-xs font-medium text-accent">
                          {((s) => (s ? formatSchedule(s, store.locale()) : ""))(schedule())}
                        </Text>
                        <View
                          role="button"
                          accessibilityLabel={L("task.scheduleDismiss")}
                          tooltip={<Tooltip>{L("task.scheduleDismiss")}</Tooltip>}
                          class="w-5 h-5 rounded items-center justify-center hover:bg-accent/15 focus-visible:ring-2 focus-visible:ring-ring"
                          onPress={() => scheduleOff.set(true)}
                        >
                          <Text class="text-xs text-accent">×</Text>
                        </View>
                      </View>
                      <Text class="flex-1 text-xs text-muted-foreground">{L("task.scheduleHint")}</Text>
                    </View>
                  </If>
                  <If when={!isModelReady()}>
                    <View class="px-1 flex-row items-center gap-1.5">
                      <Text class="text-sm text-muted-foreground">{L("task.needsModel")}</Text>
                      <View
                        role="button"
                        class="rounded focus-visible:ring-2 focus-visible:ring-ring"
                        onPress={props.onOpenModels}
                      >
                        <Text class="text-sm font-medium text-accent">{L("task.chooseModel")}</Text>
                      </View>
                    </View>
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
  );
}
