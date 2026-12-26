import { computed, signal, Text, View } from "nsh";
import { tr, type Locale } from "../../i18n";
import type { ChatMessage } from "../../types";
import { describeToolCall } from "../ToolActivityTimeline";
import { extractReasoningSummary } from "../TurnProcessView";

const RECENT_STEPS = 4;

interface Step {
  id: string;
  title: string;
  detail: string;
  state: "done" | "current" | "pending";
}

/** What is being done right now: the plan when the model made one, else its latest actions. */
export function RunningSteps(props: {
  locale: () => Locale;
  reply: () => ChatMessage;
  reasoning: () => string;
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
      return { id: tc.id, title: d.verb, detail: d.summary, state: tc.result ? "done" : "current" };
    });
  });
  const hidden = () => {
    const isPlan = (props.reply().plan?.length ?? 0) > 0;
    return isPlan || showAll() ? 0 : Math.max(0, steps().length - RECENT_STEPS);
  };
  const thought = () => extractReasoningSummary(props.reasoning(), true);

  return (
    <View class="flex-col gap-2" accessibilityLabel={tr(props.locale(), "task.working")}>
      <If when={hidden() > 0}>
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
      <Each of={steps().slice(hidden())} key={(s) => s.id}>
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
              class={`text-sm shrink-0 ${
                step().state === "current" ? "text-foreground font-medium" : "text-muted-foreground"
              }`}
            >
              {step().title}
            </Text>
            <Text class="flex-1 min-w-0 text-sm text-muted-foreground" style={{ numberOfLines: 1 }}>
              {step().detail}
            </Text>
          </View>
        )}
      </Each>
      <If when={steps().every((s) => s.state !== "current")}>
        <View class="flex-row items-center gap-2.5">
          <View class="w-4 items-center">
            <View class="w-1.5 h-1.5 rounded-full bg-accent" />
          </View>
          <Text class="flex-1 min-w-0 text-sm text-foreground" style={{ numberOfLines: 1 }}>
            {thought() || tr(props.locale(), "task.working")}
          </Text>
        </View>
      </If>
    </View>
  );
}
