import { computed, Text, View, windowSize } from "nsh";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { isMobilePlatform } from "../../platform";
import { shortTime } from "../../short-time";
import { groupTasks, hasFailed, taskStateOf, type TaskActivity, type TaskState } from "../../task-state";
import type { Session } from "../../types";
import { Icon, type IconName } from "../Icon";
import { Enter } from "../ui/Enter";

/** From this width on, three conversations fit next to each other. */
const THREE_CARDS_MIN_WIDTH = 960;
/** Below this height the page has room for the conversations alone. */
const ALL_MIN_HEIGHT = 700;

export function greetingKey(hour: number): I18nKey {
  if (hour >= 5 && hour < 12) return "home.morning";
  if (hour >= 12 && hour < 18) return "home.afternoon";
  return hour >= 18 && hour < 23 ? "home.evening" : "home.night";
}

/** The first line of the newest reply, or of the request it is for, as plain words; empty while neither is read from disk. */
export function lastWords(session: Session): string {
  const line = session.messages
    .findLast((m) => Boolean(m.content.trim()))
    ?.content.split("\n")
    .find((l) => /[\p{L}\p{N}]/u.test(l) && !l.trim().startsWith("```"));
  return (line ?? "")
    .replace(/^[\s#>*+-]+|[*`]+/g, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .trim();
}

const STATE_LABEL: Record<Exclude<TaskState, "done">, I18nKey> = {
  waiting: "home.waiting",
  running: "home.running",
  queued: "home.queued",
};
const STATE_DOT: Record<TaskState, string> = {
  waiting: "bg-amber-500",
  running: "bg-accent",
  queued: "bg-muted-foreground/40",
  done: "bg-emerald-600",
};

/** What the user can go on with: the newest conversations, and first requests that fit the project. */
export function HomeIntro(props: {
  locale: () => Locale;
  sessions: () => Session[];
  activity: () => TaskActivity;
  titleOf: (s: Session) => string;
  /** The name of the folder that is worked in, or an empty text. */
  project: () => string;
  /** What to offer without a folder. */
  starters: () => Array<{ icon: IconName; label: string; prompt: string }>;
  hasTerminal?: () => boolean;
  onOpenTerminal?: () => void;
  onSelect: (id: string) => void;
  onSuggest: (prompt: string) => void;
}) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const isPhone = isMobilePlatform();
  const recent = computed(() => {
    const groups = groupTasks(props.sessions(), props.activity());
    const byNewest = [...groups.failed, ...groups.done].sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0));
    return [...groups.waiting, ...groups.active, ...byNewest].slice(
      0,
      windowSize().width < THREE_CARDS_MIN_WIDTH ? 2 : 3,
    );
  });
  const suggestions = computed(() => {
    const project = props.project();
    if (!project) return props.starters();
    const forProject = (icon: IconName, key: I18nKey) => ({ icon, label: L(key, { project }), prompt: L(key, { project }) });
    return [
      forProject("search", "home.suggestReview"),
      forProject("book-open", "home.suggestExplain"),
      forProject("terminal", "home.suggestFix"),
    ];
  });

  const row = (icon: IconName, label: () => string, onPress: () => void) => (
    <View
      role="button"
      class={`${isPhone ? "h-11" : "h-9"} px-2 -mx-1 rounded-lg active:bg-muted flex-row items-center gap-2.5 hover:bg-muted/70 transition-colors focus-visible:ring-2 focus-visible:ring-ring`}
      onPress={onPress}
    >
      <Icon name={icon} size={14} tone="muted" />
      <Text class="flex-1 min-w-0 text-sm text-foreground/85" style={{ numberOfLines: 1 }}>
        {label()}
      </Text>
    </View>
  );

  return (
    <Enter delay={60} class="pt-3 flex-col gap-5">
      <If when={recent().length > 0}>
        <View class="flex-col gap-2">
          <Text class="px-1 text-xs font-medium text-muted-foreground">{L("home.goOn")}</Text>
          <View class={windowSize().width < 430 ? "flex-col gap-2" : "flex-row gap-3"}>
            <Each of={recent()} key={(s) => s.id}>
              {(s) => {
                const state = () => taskStateOf(s().id, props.activity());
                const isFailed = () => state() === "done" && hasFailed(s());
                const label = () => {
                  const now = state();
                  if (now !== "done") return L(STATE_LABEL[now]);
                  if (isFailed()) return L("home.failed");
                  return L(s().unread ? "home.unread" : "home.done");
                };
                return (
                  <View
                    role="button"
                    accessibilityLabel={`${props.titleOf(s())}, ${label()}`}
                    class="flex-1 min-w-0 p-3.5 rounded-2xl bg-secondary/70 hover:bg-muted border border-border/50 flex-col gap-1.5 transition-colors active:scale-95 focus-visible:ring-2 focus-visible:ring-ring"
                    onPress={() => props.onSelect(s().id)}
                  >
                    <View class="flex-row items-center gap-1.5">
                      <View
                        class={`w-1.5 h-1.5 rounded-full ${isFailed() ? "bg-destructive" : STATE_DOT[state()]}`}
                      />
                      <Text class="flex-1 min-w-0 text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                        {label()}
                      </Text>
                      <If when={state() === "done" && Boolean(s().updatedAt)}>
                        <Text class="shrink-0 text-xs text-muted-foreground">
                          {shortTime(s().updatedAt ?? 0, props.locale())}
                        </Text>
                      </If>
                    </View>
                    <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
                      {props.titleOf(s())}
                    </Text>
                    <If when={Boolean(lastWords(s()))}>
                      <Text class="text-xs leading-5 text-muted-foreground" style={{ numberOfLines: 2 }}>
                        {lastWords(s())}
                      </Text>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </If>
      <If when={recent().length === 0 || windowSize().height >= ALL_MIN_HEIGHT}>
        <View class="flex-col gap-1">
          <Text class="px-1 text-xs font-medium text-muted-foreground">{L("home.canDo")}</Text>
          <Each of={suggestions()} key={(c) => c.label}>
            {(chip) => row(chip().icon, () => chip().label, () => props.onSuggest(chip().prompt))}
          </Each>
          <If when={props.hasTerminal?.()}>
            {row("terminal", () => L("terminal.goOn"), () => props.onOpenTerminal?.())}
          </If>
        </View>
      </If>
    </Enter>
  );
}
