import { cleanup, computed, effect, signal, Text, untracked, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../../i18n";
import type { ProcessView } from "../../storage";
import { changedFiles } from "../../task-state";
import type { ChatMessage } from "../../types";
import { Icon } from "../Icon";
import { describeToolCall } from "../ToolActivityTimeline";
import { extractReasoningPeek, extractReasoningSummary, isProcessOpen } from "../TurnProcessView";
import { Enter, LiveDot, ReasoningPeekLines } from "../ui/Enter";

const RECENT_STEPS = 3;

interface Step {
  id: string;
  title: string;
  detail: string;
  verbKey: I18nKey | null;
  state: "done" | "current" | "pending";
}

/** Minutes and seconds, as a clock shows them. */
export function formatClock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, "0");
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds % 60)}` : `${minutes}:${pad(seconds % 60)}`;
}

/** What is being done right now, for how long, and the steps before it: those of the plan, if there is one. */
export function RunningSteps(props: {
  locale: () => Locale;
  reply: () => ChatMessage;
  reasoning: () => string;
  /** How many milliseconds this clock is ahead of the one that wrote when the reply started. */
  clockGap?: () => number;
  /** How much of the answer is written. */
  written?: () => number;
  /** It is stopped at a question or an approval. */
  waiting?: () => boolean;
  processView: () => ProcessView;
  toggled: () => boolean | null;
  onToggle: (open: boolean) => void;
}) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const showAll = signal(false);
  const now = signal(Date.now());
  const shownSince = Date.now();
  effect(() => {
    const id = setInterval(() => now.set(Date.now()), 1000);
    cleanup(() => clearInterval(id));
  });
  const elapsed = () => {
    const startedAt = props.reply().startedAt;
    return formatClock(now() - (startedAt === undefined ? shownSince : startedAt + (props.clockGap?.() ?? 0)));
  };

  const actions = computed<Step[]>(() =>
    (props.reply().toolCalls ?? []).map((tc) => {
      const d = describeToolCall(tc, props.locale());
      const isDone = tc.status === "done" || tc.status === "error" || (tc.status !== "running" && tc.result !== undefined);
      return { id: tc.id, title: d.verb, detail: d.summary, verbKey: d.verbKey, state: isDone ? "done" : "current" };
    }),
  );
  /** What was written before the last step; words from then do not mean that the answer is being written now. */
  const writtenBefore = signal(0);
  const stepCount = computed(() => actions().length);
  effect(() => {
    if (stepCount() > 0) writtenBefore.set(untracked(() => props.written?.() ?? 0));
  });
  const isWriting = () => (props.written?.() ?? 0) > writtenBefore();
  const isPlan = () => (props.reply().plan?.length ?? 0) > 0;
  const steps = computed<Step[]>(() =>
    isPlan()
      ? (props.reply().plan ?? []).map((p, i) => ({
          id: `plan-${i}`,
          title: p.title,
          detail: "",
          verbKey: null,
          state: p.status === "done" ? "done" : p.status === "in_progress" ? "current" : "pending",
        }))
      : actions(),
  );
  const current = computed(() => actions().findLast((s) => s.state === "current"));
  const thought = computed(() => extractReasoningSummary(props.reasoning(), true));
  const reasoningPeek = computed(() => extractReasoningPeek(props.reasoning(), 3));
  const open = () => isProcessOpen(props.toggled(), props.processView(), true);

  const title = computed(() => {
    if (props.waiting?.()) return L("task.nowWaiting");
    if (isPlan()) {
      const total = steps().length;
      return L("task.nowPlan", { done: steps().filter((s) => s.state === "done").length, total });
    }
    const step = current();
    if (step) return step.verbKey ? L("task.nowDoing", { step: step.title }) : step.title;
    if (isWriting()) return L("task.nowWriting");
    return thought() || L(steps().length > 0 ? "task.nowThinking" : "task.nowReading");
  });
  const soFar = computed(() => {
    const done = actions().filter((s) => s.state === "done");
    const count = (...keys: I18nKey[]) => done.filter((s) => s.verbKey && keys.includes(s.verbKey)).length;
    const read = new Set(done.filter((s) => s.verbKey === "tools.readFile").map((s) => s.detail)).size;
    const searched = count("tools.searchFiles", "tools.findFiles", "tools.webSearch");
    const ran = count("tools.runShell");
    const changed = changedFiles(props.reply()).length;
    return [
      read ? L("task.soFarRead", { count: read }) : "",
      searched ? L("task.soFarSearched", { count: searched }) : "",
      ran ? L("task.soFarRan", { count: ran }) : "",
      changed ? L("task.soFarChanged", { count: changed }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
  });
  const detail = computed(() => {
    const step = props.waiting?.() ? undefined : current();
    if (!step) return soFar();
    return (isPlan() ? [step.title, step.detail].filter(Boolean).join(" ") : step.detail) || soFar();
  });

  // The step in the first line is not said twice; a plan is read as a whole
  const listed = () => (isPlan() ? steps() : steps().filter((s) => s.id !== current()?.id));
  const showReasoningPeek = computed(() => {
    if (props.waiting?.() || isWriting()) return false;
    const peek = reasoningPeek();
    if (peek.length === 0) return false;
    if (peek.length === 1 && peek[0] === title()) return false;
    return !open() || listed().length === 0;
  });
  const hidden = () =>
    isPlan() || showAll() || props.processView() === "open" ? 0 : Math.max(0, listed().length - RECENT_STEPS);

  return (
    <Enter class="border-l-2 border-border pl-3 py-0.5 flex-col">
      <View
        role="button"
        accessibilityLabel={[title(), detail()].filter(Boolean).join(" ")}
        accessibilityState={{ expanded: open() }}
        class="py-2 pr-2 rounded-lg hover:bg-muted/40 flex-row items-center gap-2.5 focus-visible:ring-2 focus-visible:ring-ring"
        onPress={() => props.onToggle(!open())}
      >
        <If when={!props.waiting?.()} else={<View class="mx-1.5 w-2 h-2 shrink-0 rounded-full bg-amber-500" />}>
          <LiveDot small />
        </If>
        <View class="flex-1 min-w-0 flex-col gap-0.5">
          <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
            {title()}
          </Text>
          <If when={Boolean(detail())}>
            <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
              {detail()}
            </Text>
          </If>
        </View>
        <Text class="shrink-0 text-xs text-muted-foreground tabular-nums">{elapsed()}</Text>
        <If when={listed().length > 0}>
          <Icon name={open() ? "chevron-down" : "chevron-right"} size={12} tone="muted" />
        </If>
      </View>
      <If when={showReasoningPeek()}>
        <View class="pl-5 pr-2 pb-1.5">
          <ReasoningPeekLines lines={reasoningPeek} />
        </View>
      </If>
      <If when={open() && listed().length > 0}>
        <View class="pl-6 pr-2 pb-2 flex-col gap-1.5">
          <If when={hidden() > 0}>
            <View
              role="button"
              class="self-start rounded-md focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => showAll.set(true)}
            >
              <Text class="text-xs text-muted-foreground">{L("task.earlierSteps", { count: hidden() })}</Text>
            </View>
          </If>
          <Each of={listed().slice(hidden())} key={(s) => s.id}>
            {(step) => (
              <Enter class="flex-row items-center gap-2">
                <View class="w-3 shrink-0 items-center">
                  <If
                    when={step().state === "done"}
                    else={
                      <View
                        class={`w-1.5 h-1.5 rounded-full ${
                          step().state === "current" ? "bg-accent" : "bg-muted-foreground/30"
                        }`}
                      />
                    }
                  >
                    <Text class="text-xs text-emerald-700 dark:text-emerald-400">✓</Text>
                  </If>
                </View>
                <Text
                  class={`shrink min-w-0 text-xs leading-5 ${
                    step().state === "current" ? "text-foreground font-medium" : "text-muted-foreground"
                  }`}
                  // A command can be its own title, over many lines
                  style={isPlan() ? {} : { numberOfLines: 1 }}
                >
                  {step().title}
                </Text>
                <If when={Boolean(step().detail)}>
                  <Text class="flex-1 min-w-0 text-xs leading-5 text-foreground/80" style={{ numberOfLines: 1 }}>
                    {step().detail}
                  </Text>
                </If>
              </Enter>
            )}
          </Each>
        </View>
      </If>
    </Enter>
  );
}
