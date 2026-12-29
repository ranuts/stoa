import { computed, signal, Text, View } from "nsh";
import { tr, type Locale } from "../../i18n";
import type { ProcessView } from "../../storage";
import type { ChatMessage } from "../../types";
import { Icon } from "../Icon";
import { describeToolCall } from "../ToolActivityTimeline";
import { extractReasoningSummary, isProcessOpen } from "../TurnProcessView";

const RECENT_STEPS = 4;

interface Step {
  id: string;
  title: string;
  detail: string;
  state: "done" | "current" | "pending";
}

/**
 * What is being done right now: the plan when the model made one, else its latest actions.
 * Folded, one line says what it is at.
 */
export function RunningSteps(props: {
  locale: () => Locale;
  reply: () => ChatMessage;
  reasoning: () => string;
  processView: () => ProcessView;
  toggled: () => boolean | null;
  onToggle: (open: boolean) => void;
}) {
  const showAll = signal(false);
  const steps = computed<Step[]>(() => {
    const plan = props.reply().plan ?? [];
    if (plan.length > 0) {
      return plan.map((p, i) => ({
        id: `plan-${i}`,
        title: p.title,
        detail: "",
        state: p.status === "done" ? "done" : p.status === "in_progress" ? "current" : "pending",
      }));
    }
    return (props.reply().toolCalls ?? []).map((tc) => {
      const d = describeToolCall(tc, props.locale());
      const state: Step["state"] =
        tc.status === "done" || tc.status === "error"
          ? "done"
          : tc.status === "running"
            ? "current"
            : tc.result
              ? "done"
              : "current";
      return { id: tc.id, title: d.verb, detail: d.summary, state };
    });
  });
  const isPlan = () => (props.reply().plan?.length ?? 0) > 0;
  const hidden = () => {
    return isPlan() || showAll() || props.processView() === "open" ? 0 : Math.max(0, steps().length - RECENT_STEPS);
  };
  const thought = () => extractReasoningSummary(props.reasoning(), true);
  const open = () => isProcessOpen(props.toggled(), props.processView(), true);
  const current = () => steps().find((s) => s.state === "current");
  const working = () => tr(props.locale(), "task.working");
  const nowLine = () => {
    const step = current();
    return step ? [step.title, step.detail].filter(Boolean).join(" ") : thought() || working();
  };
  const showsNow = () => !current() && Boolean(thought());

  return (
    <View class="flex-col gap-2" accessibilityLabel={working()}>
      <View
        role="button"
        accessibilityState={{ expanded: open() }}
        class="self-start max-w-full flex-row items-center gap-2.5 rounded-md hover:opacity-80 transition-opacity focus-visible:ring-2 focus-visible:ring-ring"
        onPress={() => props.onToggle(!open())}
      >
        <If when={!open() || (!current() && !showsNow())}>
          <View class="w-4 items-center">
            <View class="w-1.5 h-1.5 rounded-full bg-accent" />
          </View>
        </If>
        <Text
          class={`min-w-0 shrink text-sm ${open() ? "text-muted-foreground" : "text-foreground"}`}
          style={{ numberOfLines: 1 }}
        >
          {open() ? working() : nowLine()}
        </Text>
        <Icon name={open() ? "chevron-down" : "chevron-right"} size={12} tone="muted" />
      </View>
      <If when={open() && hidden() > 0}>
        <View
          role="button"
          class="self-start rounded-md focus-visible:ring-2 focus-visible:ring-ring"
          onPress={() => showAll.set(true)}
        >
          <Text class="text-xs text-muted-foreground">
            {tr(props.locale(), "task.earlierSteps", { count: hidden() })}
          </Text>
        </View>
      </If>
      <Each of={open() ? steps().slice(hidden()) : []} key={(s) => s.id}>
        {(step) => (
          <View class="flex-row items-center gap-2.5">
            <View class="w-4 items-center">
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
                <Text class="text-xs text-muted-foreground">✓</Text>
              </If>
            </View>
            <Text
              class={`text-sm shrink min-w-0 ${
                step().state === "current" ? "text-foreground font-medium" : "text-muted-foreground"
              }`}
              // A running command can be its own title, over many lines
              style={isPlan() ? {} : { numberOfLines: 1 }}
            >
              {step().title}
            </Text>
            <Text class="flex-1 min-w-0 text-sm text-muted-foreground" style={{ numberOfLines: 1 }}>
              {step().detail}
            </Text>
          </View>
        )}
      </Each>
      <If when={open() && showsNow()}>
        <View class="flex-row items-center gap-2.5">
          <View class="w-4 items-center">
            <View class="w-1.5 h-1.5 rounded-full bg-accent" />
          </View>
          <Text class="flex-1 min-w-0 text-sm text-foreground" style={{ numberOfLines: 1 }}>
            {thought()}
          </Text>
        </View>
      </If>
    </View>
  );
}
