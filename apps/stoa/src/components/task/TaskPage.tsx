import { cleanup, computed, effect, keymap, List, signal, Text, untracked, View, type ListRef } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale, type UiStrings } from "../../i18n";
import { friendlyModelName } from "../../inference/model-names";
import type { ProcessView } from "../../storage";
import { taskHeading, toTurns, type TaskState, type TaskTurn } from "../../task-state";
import type { Session } from "../../types";
import type { PendingApprovalState } from "../../harness/approvals";
import type { PendingAskUserState } from "../../harness/approvals";
import type { StreamingOverlay } from "../MessageList";
import { Icon } from "../Icon";
import { ApprovalCard } from "./ApprovalCard";
import { QuestionCard } from "./QuestionCard";
import { TurnView, type TurnActions } from "./TurnView";

const EARLIER_PAGE = 10;
/** How far above the end the reader has to be before the way back is offered. */
const FAR_FROM_END = 140;

type Row =
  | { id: "heading"; kind: "heading" }
  | { id: "earlier"; kind: "earlier" }
  | { id: "queued"; kind: "queued" }
  | { id: string; kind: "turn"; turn: TaskTurn };

export interface TaskPageProps {
  t: () => UiStrings;
  locale: () => Locale;
  session: () => Session;
  state: () => TaskState;
  /** What the user already asked for but has not been started. */
  queuedTexts: () => string[];
  overlay: () => StreamingOverlay | null;
  busy: () => boolean;
  /** Only when this item is the one asking. */
  pendingApproval: () => PendingApprovalState | null;
  pendingQuestion: () => PendingAskUserState | null;
  covered: () => boolean;
  speakingMsgId: () => string | null;
  renaming: () => boolean;
  processView: () => ProcessView;
  /** A message to bring into view, once its conversation is read. */
  jumpTo: () => string | null;
  onJumped: () => void;
  onRename: (title: string | null) => void;
  actions: TurnActions;
}

/** One item from request to result: the newest exchange in full, earlier ones on demand. */
export function TaskPage(props: TaskPageProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  let list: ListRef | undefined;
  const earlierShown = signal(0);
  const draftTitle = signal("");
  const isFarFromEnd = signal(false);
  const view = { offset: 0, height: 0, content: 0 };
  const noteView = (now: Partial<typeof view>) => {
    Object.assign(view, now);
    const isFar = view.height > 0 && view.content - view.offset - view.height > FAR_FROM_END;
    if (isFar !== untracked(isFarFromEnd)) isFarFromEnd.set(isFar);
  };
  const turns = computed(() => toTurns(props.session().messages));
  const earlierCount = () => Math.max(0, turns().length - 1);
  const hidden = () => Math.max(0, earlierCount() - earlierShown());
  const queuedBlank = () => turns().length === 0 && props.queuedTexts().length > 0;
  const heading = () => (queuedBlank() ? props.queuedTexts()[0] : taskHeading(props.session()));

  const rows = computed<Row[]>(() => [
    { id: "heading", kind: "heading" },
    ...(earlierCount() > 0 ? [{ id: "earlier", kind: "earlier" } as const] : []),
    ...turns()
      .slice(hidden())
      .map((turn) => ({ id: turn.id, kind: "turn", turn }) as const),
    ...(props.state() === "queued" ? [{ id: "queued", kind: "queued" } as const] : []),
  ]);

  effect(() => {
    if (!props.renaming()) return;
    // A reply being written updates the conversation all the time; what is typed here has to stay
    draftTitle.set(untracked(() => props.session().title));
    cleanup(keymap.bind("escape", () => props.onRename(null), { when: "always", overFocused: true }));
  });

  const askId = () => props.pendingApproval()?.id ?? props.pendingQuestion()?.id;
  // A new request, or a question from the item, goes in view; opening an item starts at its top
  let seenTurns = turns().length;
  let seenAsk = askId();
  effect(() => {
    const count = turns().length;
    const ask = askId();
    const isNew = count > seenTurns || Boolean(ask && ask !== seenAsk);
    seenTurns = count;
    seenAsk = ask;
    if (isNew) setTimeout(() => list?.scrollToEnd({ animated: true }), 40);
  });

  effect(() => {
    const wanted = props.jumpTo();
    if (!wanted) return;
    const at = turns().findIndex((t) => t.user?.id === wanted || t.reply?.id === wanted);
    if (at < 0) return;
    const turnId = turns()[at].id;
    earlierShown.update((n) => Math.max(n, turns().length - 1 - at));
    // The rows above only exist once this change is laid out
    setTimeout(() => {
      const index = untracked(rows).findIndex((r) => r.id === turnId);
      if (index >= 0) list?.scrollToIndex({ index, animated: false });
      props.onJumped();
    }, 40);
  });

  const meta = () => {
    const s = props.session();
    const last = turns()[turns().length - 1]?.reply;
    return [
      s.workspaceDir?.split(/[/\\]/).pop() ?? "",
      friendlyModelName(last?.modelName ?? ""),
    ]
      .filter(Boolean)
      .join(" · ");
  };

  return (
    <View class="flex-1">
      <View class="flex-1">
      <List
        class="flex-1"
        contentClass="px-8 pt-2 pb-10"
        each={rows()}
        keyExtractor={(r) => r.id}
        estimatedItemSize={160}
        maintainVisibleContentPosition={
          props.state() === "running" ? { autoscrollToBottomThreshold: 80, animated: false } : undefined
        }
        ref={(r) => {
          list = r;
        }}
        onLayout={(e) => noteView({ height: e.bounds.size.height })}
        onContentSizeChange={(e) => noteView({ content: e.size.height })}
        onScroll={(e) => {
          noteView({ offset: e.offset?.y ?? 0, height: e.size?.height ?? 0, content: e.contentSize?.height ?? 0 });
        }}
      >
        {(row) => {
          const turn = (): TaskTurn => {
            const r = row();
            return r.kind === "turn" ? r.turn : { id: "", user: null, reply: null };
          };
          const startsBranch = () => {
            const at = props.session().forkOriginCount;
            const first = turn().user ?? turn().reply;
            return at !== undefined && first !== null && props.session().messages[at]?.id === first.id;
          };
          const isLast = () => turn().id === turns()[turns().length - 1]?.id;
          return (
            <View class="w-full max-w-2xl mx-auto">
              <If when={row().kind === "heading"}>
                <View class="pb-6 flex-col gap-1.5">
                  <If
                    when={props.renaming()}
                    else={
                      <View selectable>
                        <Text
                          class="text-2xl leading-8 font-semibold text-foreground"
                          style={{ numberOfLines: 3 }}
                        >
                          {heading()}
                        </Text>
                      </View>
                    }
                  >
                    <Input
                      autoFocus
                      accessibilityLabel={L("sidebar.renameThread")}
                      class="text-2xl font-semibold text-foreground bg-transparent border-0"
                      value={draftTitle()}
                      onChange={(e) => draftTitle.set(e.value)}
                      onSubmit={() => props.onRename(draftTitle())}
                      onBlur={() => props.onRename(draftTitle())}
                    />
                  </If>
                  <If when={Boolean(meta())}>
                    <Text class="text-xs text-muted-foreground">{meta()}</Text>
                  </If>
                </View>
              </If>
              <If when={row().kind === "earlier"}>
                <View
                  role="button"
                  class="mb-6 -ml-2 self-start h-7 px-2 rounded-lg hover:bg-muted justify-center focus-visible:ring-2 focus-visible:ring-ring"
                  onPress={() =>
                    hidden() > 0 ? earlierShown.update((n) => n + EARLIER_PAGE) : earlierShown.set(0)
                  }
                >
                  <Text class="text-xs text-muted-foreground">
                    {hidden() > 0 ? L("task.earlier", { count: hidden() }) : L("task.hideEarlier")}
                  </Text>
                </View>
              </If>
              <If when={row().kind === "turn" && startsBranch()}>
                <View class="mb-8 flex-row items-center gap-2.5">
                  <View class="flex-1 h-px bg-border/80" />
                  <Icon name="git-branch" size={11} tone="muted" />
                  <Text class="text-xs text-muted-foreground">{L("chatExtra.inheritedHistory")}</Text>
                  <View class="flex-1 h-px bg-border/80" />
                </View>
              </If>
              <If when={row().kind === "turn"}>
                <View class={isLast() ? "" : "pb-8 mb-8 border-b border-border/60"}>
                  <TurnView
                    t={props.t}
                    locale={props.locale}
                    turn={turn}
                    requestInHeading={() =>
                      turn().id === turns()[0]?.id && turn().user?.content.trim() === heading()
                    }
                    running={() => isLast() && (props.state() === "running" || props.state() === "waiting")}
                    isLast={isLast}
                    busy={props.busy}
                    overlay={props.overlay}
                    speakingMsgId={props.speakingMsgId}
                    processView={props.processView}
                    actions={props.actions}
                  />
                </View>
              </If>
              <If when={row().kind === "queued"}>
                <Text class="pt-2 text-sm text-muted-foreground">{L("task.queuedHint")}</Text>
              </If>
            </View>
          );
        }}
      </List>
      <If when={isFarFromEnd()}>
        <View class="absolute bottom-4 left-0 right-0 items-center" style={{ pointerEvents: "box-none" }}>
          <View
            role="button"
            accessibilityLabel={L("a11y.scrollToLatestMessage")}
            class="w-9 h-9 rounded-full bg-card border border-border shadow-md items-center justify-center hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => list?.scrollToEnd({ animated: true })}
          >
            <Icon name="chevron-down" size={16} tone="foreground" />
          </View>
        </View>
      </If>
      </View>
      <If when={props.pendingApproval() !== null || props.pendingQuestion() !== null}>
        <View class="px-8 pt-2">
          <View class="w-full max-w-2xl mx-auto">
            <If
              when={props.pendingApproval() !== null}
              else={<QuestionCard locale={props.locale} pending={props.pendingQuestion} />}
            >
              <ApprovalCard
                locale={props.locale}
                pending={props.pendingApproval}
                covered={props.covered}
              />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
