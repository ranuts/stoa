import { computed, effect, signal, Text, untracked, View } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { currentWindow, Window } from "nsh/desktop";
import type { CommitRequest } from "../../commit-request";
import { tr, type I18nKey } from "../../i18n";
import { detectPlatform } from "../../platform";
import { titleOf, type AppStore } from "../../store/useAppStore";
import { taskHeading, taskStateOf } from "../../task-state";
import { Icon } from "../Icon";
import { desktopShellClass, GLASS_PILL_STYLE, glassCanvasCardClass, glassClusterClass, titleBarInsets } from "../ui/glass";
import { TaskPage } from "./TaskPage";
import type { TurnActions } from "./TurnView";

export interface SecondaryChatWindowProps {
  windowId: string;
  sessionId: () => string;
  store: AppStore;
  turnActions: TurnActions;
  speakingMsgId: () => string | null;
  onSelectSession: (id: string) => void;
  onNewSession: () => string;
  onSendPrompt: (text: string, threadId: string) => void;
  onAbort: (threadId: string) => void;
  onLookAtWork: (sessionId: string, messageId: string) => void;
  onCommitWork: (sessionId: string, messageId: string, wanted: CommitRequest) => Promise<void>;
  onClose: () => void;
}

/**
 * Lightweight native secondary `<Window>` (`⌘⇧N`) sharing live reactive `AppStore`
 * state so users can monitor or chat in multiple projects side-by-side without
 * duplicating background controllers (Gateway, Scheduler, OTA).
 */
export function SecondaryChatWindow(props: SecondaryChatWindowProps) {
  const { store } = props;
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(store.locale(), k, p);
  const platform = detectPlatform();
  const localDraft = signal("");
  const isFocused = signal(true);

  const ownSession = computed(() => store.sessions().find((s) => s.id === props.sessionId()) ?? null);

  // If this window's session was deleted from the main window, allocate a fresh thread rather than hijacking main's activeSession()
  effect(() => {
    if (ownSession() === null) {
      untracked(() => {
        const replacement = props.onNewSession();
        props.onSelectSession(replacement);
      });
    }
  });

  const session = computed(() => ownSession() ?? store.activeSession());
  const state = computed(() => taskStateOf(session().id, store.taskActivity()));
  const running = computed(() => store.runningIds().includes(session().id));
  const overlay = computed(() => store.overlays()[session().id] ?? null);
  const queuedTexts = computed(() =>
    store.queued().filter((q) => q.sessionId === session().id).map((q) => q.text),
  );
  const heading = () =>
    session().messages.length > 0
      ? taskHeading(session()).replace(/\s+/g, " ")
      : titleOf(session(), store.t());

  const submit = () => {
    const text = localDraft().trim();
    if (!text) return;
    localDraft.set("");
    props.onSendPrompt(text, session().id);
  };

  // Window-scoped TurnActions so clicking Continue / Quote / Look / Commit mutates THIS window's session & draft
  const windowTurnActions: TurnActions = {
    ...props.turnActions,
    onContinue: () => props.onSendPrompt(tr(store.locale(), "chatExtra.continuePrompt"), session().id),
    onQuote: (text) => {
      const quoted = text
        .trim()
        .split("\n")
        .map((line) => `> ${line}`)
        .join("\n");
      if (!quoted) return;
      localDraft.update((prev) => (prev.trim() ? `${prev.trimEnd()}\n\n${quoted}\n\n` : `${quoted}\n\n`));
    },
    onLookAtWork: (messageId) => props.onLookAtWork(session().id, messageId),
    onCommit: (messageId, wanted) => props.onCommitWork(session().id, messageId, wanted),
    onRegenerate: (messageId) => {
      store.activeSessionId.set(session().id);
      props.turnActions.onRegenerate(messageId);
    },
    onEditAndBranch: (messageId, newText) => {
      store.activeSessionId.set(session().id);
      props.turnActions.onEditAndBranch(messageId, newText);
    },
    onFork: (messageId) => {
      store.activeSessionId.set(session().id);
      props.turnActions.onFork(messageId);
    },
    onSwitchVersion: (messageId, delta) => {
      store.activeSessionId.set(session().id);
      props.turnActions.onSwitchVersion(messageId, delta);
    },
  };

  return (
    <Window
      id={props.windowId}
      open={true}
      title={`${heading()} — ${L("desktopShell.newWindowTitle")}`}
      titleBar={{ style: "hidden", height: 44 }}
      backdrop="sidebar"
      smoothWheel={true}
      defaultSize={{ width: 820, height: 680 }}
      defaultPosition="center"
      onFocusChange={(e) => isFocused.set(Boolean(e.focused))}
      onOpenChange={(e) => {
        if (!e.open) props.onClose();
      }}
    >
      <View class={`flex-1 flex-col ${platform === "macos" ? "px-2 pb-2" : ""} ${desktopShellClass(platform)}`}>
        {/* Unified h-11 Liquid Glass Top Bar (respects macOS left & Windows/Linux right caption buttons) */}
        <View
          desktop={{ windowDrag: true }}
          class="h-11 flex-row items-center justify-between gap-2"
          style={{
            paddingLeft: Math.max(platform === "macos" ? 4 : 12, titleBarInsets(currentWindow()).left),
            paddingRight: Math.max(platform === "macos" ? 4 : 12, titleBarInsets(currentWindow()).right),
          }}
        >
          <Text class="flex-1 min-w-0 text-sm font-semibold text-foreground" style={{ numberOfLines: 1 }}>
            {heading()}
          </Text>
          <View
            class={`h-8 px-0.5 rounded-xl flex-row items-center gap-0.5 shrink-0 ${glassClusterClass(platform)}`}
            style={platform === "macos" ? GLASS_PILL_STYLE : undefined}
          >
            <View
              role="button"
              accessibilityLabel={L("task.newItem")}
              tooltip={<Tooltip>{L("task.newItem")}</Tooltip>}
              class="w-7 h-7 rounded-lg hover:bg-background/45 dark:hover:bg-white/10 items-center justify-center active:scale-95 transition-colors"
              onPress={() => {
                const nextId = props.onNewSession();
                props.onSelectSession(nextId);
              }}
            >
              <Icon name="plus" size={14} tone="foreground" />
            </View>
          </View>
        </View>

        {/* Seamless Chat Surface */}
        <View class={`flex-1 min-h-0 flex-col ${glassCanvasCardClass(platform)}`}>
          <TaskPage
            t={store.t}
            locale={store.locale}
            session={session}
            state={state}
            queuedTexts={queuedTexts}
            overlay={overlay}
            busy={running}
            pendingApproval={() => {
              const a = store.pendingApproval();
              return a?.sessionId === session().id ? a : null;
            }}
            pendingQuestion={() => {
              const q = store.pendingAskUser();
              return q?.sessionId === session().id ? q : null;
            }}
            covered={() => !isFocused() || Boolean(localDraft().trim())}
            speakingMsgId={props.speakingMsgId}
            processView={store.processView}
            jumpTo={() => null}
            onJumped={() => {}}
            starting={() => store.startingIds().includes(session().id)}
            engineLog={store.engineLog}
            actions={windowTurnActions}
          />
          <View class="px-5 pb-4 pt-2">
            <View class="max-w-2xl w-full self-center rounded-2xl border border-border bg-background px-3.5 py-2 flex-row items-end gap-2">
              <Input
                multiline
                submitBehavior="submit"
                accessibilityLabel={L("task.followupDone")}
                class="flex-1 min-w-0 min-h-8 max-h-40 py-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground"
                placeholder={running() ? L("task.followupRunning") : L("task.followupDone")}
                value={localDraft()}
                onChange={(e) => localDraft.set(e.value)}
                onSubmit={submit}
              />
              <View
                role="button"
                accessibilityLabel={running() && !localDraft().trim() ? L("composer.stopGeneration") : L("composer.sendMessage")}
                class={`w-8 h-8 rounded-full items-center justify-center active:scale-90 transition-all shrink-0 ${
                  running() && !localDraft().trim()
                    ? "bg-foreground"
                    : localDraft().trim()
                      ? "bg-primary"
                      : "bg-muted"
                }`}
                onPress={() => {
                  if (running() && !localDraft().trim()) props.onAbort(session().id);
                  else submit();
                }}
              >
                <Icon
                  name={running() && !localDraft().trim() ? "square" : "arrow-up"}
                  size={running() && !localDraft().trim() ? 12 : 14}
                  tone={running() || localDraft().trim() ? "primary-foreground" : "muted"}
                />
              </View>
            </View>
          </View>
        </View>
      </View>
    </Window>
  );
}
