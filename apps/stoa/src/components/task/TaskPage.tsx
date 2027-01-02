import { cleanup, computed, effect, List, signal, Text, untracked, View, type ListRef } from "nsh";
import { tr, type I18nKey, type Locale, type UiStrings } from "../../i18n";
import { detectPlatform } from "../../platform";
import type { ProcessView } from "../../storage";
import { toTurns, type TaskState, type TaskTurn } from "../../task-state";
import type { Session } from "../../types";
import type { PendingApprovalState } from "../../harness/approvals";
import type { PendingAskUserState } from "../../harness/approvals";
import type { StreamingOverlay } from "../MessageList";
import { Icon } from "../Icon";
import { Enter, LiveDot, MOTION_SNAPPY_STYLE } from "../ui/Enter";
import { GLASS_PILL_STYLE } from "../ui/glass";
import { ApprovalCard } from "./ApprovalCard";
import { QuestionCard } from "./QuestionCard";
import { TurnView, type TurnActions } from "./TurnView";

const EARLIER_PAGE = 10;
/** How far above the end the reader has to be before the way back is offered. */
const FAR_FROM_END = 140;

type Row =
  | { id: "earlier"; kind: "earlier" }
  | { id: "starting"; kind: "starting" }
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
  processView: () => ProcessView;
  /** A message to bring into view, once its conversation is read. */
  jumpTo: () => string | null;
  onJumped: () => void;
  /** True while preparing a workspace copy or cold-starting a local model before messages append. */
  starting?: () => boolean;
  engineLog?: () => string;
  actions: TurnActions;
}

/** One item from request to result: the newest exchange in full, earlier ones on demand. */
export function TaskPage(props: TaskPageProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const mac = detectPlatform() === "macos";
  let list: ListRef | undefined;
  const earlierShown = signal(0);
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

  const rows = computed<Row[]>(() => [
    ...(earlierCount() > 0 ? [{ id: "earlier", kind: "earlier" } as const] : []),
    ...turns()
      .slice(hidden())
      .map((turn) => ({ id: turn.id, kind: "turn", turn }) as const),
    ...(props.starting?.() ? [{ id: "starting", kind: "starting" } as const] : []),
    ...(props.state() === "queued" ? [{ id: "queued", kind: "queued" } as const] : []),
  ]);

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
    if (isNew) {
      const delay = ask ? 120 : 40;
      const timer = setTimeout(() => list?.scrollToEnd({ animated: true }), delay);
      cleanup(() => clearTimeout(timer));
    }
  });

  effect(() => {
    const wanted = props.jumpTo();
    if (!wanted) return;
    const at = turns().findIndex((t) => t.user?.id === wanted || t.reply?.id === wanted);
    if (at < 0) return;
    const turnId = turns()[at].id;
    earlierShown.update((n) => Math.max(n, turns().length - 1 - at));
    // The rows above only exist once this change is laid out
    const timer = setTimeout(() => {
      const index = untracked(rows).findIndex((r) => r.id === turnId);
      if (index >= 0) list?.scrollToIndex({ index, animated: false });
      props.onJumped();
    }, 40);
    cleanup(() => clearTimeout(timer));
  });

  return (
    <View class="flex-1">
      <View class="flex-1">
      <List
        keyboardShouldPersistTaps="handled"
        class="flex-1"
        contentClass="px-6 pt-5 pb-8"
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
              <If when={row().kind === "earlier"}>
                <View
                  role="button"
                  class="mb-6 self-start h-7 px-3 rounded-lg bg-secondary border border-border hover:bg-muted justify-center transition-colors focus-visible:ring-2 focus-visible:ring-ring"
                  onPress={() =>
                    hidden() > 0 ? earlierShown.update((n) => n + EARLIER_PAGE) : earlierShown.set(0)
                  }
                >
                  <Text class="text-xs font-medium text-muted-foreground">
                    {hidden() > 0 ? L("task.earlier", { count: hidden() }) : L("task.hideEarlier")}
                  </Text>
                </View>
              </If>
              <If when={row().kind === "turn" && startsBranch()}>
                <View class="mb-8 flex-row items-center gap-2.5">
                  <View class="flex-1 h-px bg-border/80" />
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
                    running={() => isLast() && (props.state() === "running" || props.state() === "waiting")}
                    waiting={() => isLast() && props.state() === "waiting"}
                    folder={() => props.session().workCopy?.root ?? props.session().workspaceDir ?? ""}
                    isLast={isLast}
                    busy={props.busy}
                    overlay={props.overlay}
                    speakingMsgId={props.speakingMsgId}
                    processView={props.processView}
                    actions={props.actions}
                  />
                </View>
              </If>
              <If when={row().kind === "starting"}>
                <View class="py-2.5 px-3.5 rounded-r-xl bg-secondary border-l-2 border-accent flex-row items-center gap-2.5">
                  <LiveDot small />
                  <Text class="flex-1 min-w-0 text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {props.engineLog?.() || L("common.starting")}
                  </Text>
                </View>
              </If>
              <If when={row().kind === "queued"}>
                <View class="flex-col gap-2">
                  <If when={queuedBlank()}>
                    <View selectable class="self-end max-w-lg px-4 py-2.5 rounded-2xl bg-secondary border border-border/60">
                      <Text class="text-sm leading-6 text-foreground">{props.queuedTexts()[0] ?? ""}</Text>
                    </View>
                  </If>
                  <Text class="pt-2 text-sm text-muted-foreground">{L("task.queuedHint")}</Text>
                </View>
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
              class={`relative w-9 h-9 rounded-full items-center justify-center active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
                mac
                  ? "bg-popover/75 border border-white/55 dark:border-white/15 shadow-lg hover:bg-popover/90"
                  : "bg-popover/95 border border-border shadow-md hover:bg-muted"
              }`}
              style={mac ? { ...GLASS_PILL_STYLE, ...MOTION_SNAPPY_STYLE } : MOTION_SNAPPY_STYLE}
              onPress={() => list?.scrollToEnd({ animated: true })}
            >
              <Icon name="chevron-down" size={16} tone="foreground" />
              <If when={props.state() === "running"}>
                <View class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-accent border-2 border-card" />
              </If>
            </View>
        </View>
      </If>
      </View>
      <If when={props.pendingApproval() !== null || props.pendingQuestion() !== null}>
        <View class="px-6 pt-2">
          <Enter class="w-full max-w-2xl mx-auto">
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
          </Enter>
        </View>
      </If>
    </View>
  );
}
