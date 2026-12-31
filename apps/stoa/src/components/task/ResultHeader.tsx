import { createMotion, Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../../i18n";
import type { ChatMessage } from "../../types";

/** Whether the card names how the reply ended, rather than what became of its files. */
export const saysHowItEnded = (m: ChatMessage | null): boolean =>
  Boolean(m?.deliverables?.length) && !m?.filesElsewhere && !m?.deliverables?.some((d) => d.undone);

/** How a reply that changed files ended, in a mark and a few words. */
export function resultState(
  reply: ChatMessage | null,
  count: number,
  undone: number,
  L: (k: I18nKey, p?: Record<string, string | number>) => string,
) {
  const elsewhere = reply?.filesElsewhere;
  const isUnfinished = Boolean(reply?.error || reply?.interrupted);
  /** Nothing of it is in the folder any more, so there is neither success nor failure to show. */
  const isGone = Boolean(elsewhere) || undone === count;
  const title = () => {
    if (elsewhere) return L(elsewhere === "discarded" ? "task.discardedFiles" : "task.filesInOriginal", { count });
    if (undone === count) return L("task.undoneFiles", { count });
    if (undone > 0) return L("task.partlyUndone", { count, undone });
    if (reply?.error) return L("task.failedWithFiles", { count });
    return L(reply?.interrupted ? "task.stoppedWithFiles" : "task.doneWithFiles", { count });
  };
  return { isGone, isUnfinished, mark: isGone ? "↺" : isUnfinished ? "!" : "✓", title: title() };
}

/** How a reply that changed files ended, and one button to what it changed. */
export function ResultHeader(props: {
  locale: () => Locale;
  reply: () => ChatMessage | null;
  fileNames: () => string[];
  lines?: () => { added: number; removed: number };
  /** How many of the files were put back as they were. */
  undoneCount?: () => number;
  /** Whether the changes are shown below; left out where they open elsewhere. */
  expanded?: () => boolean;
  large?: boolean;
  /** It ended just now, before the user's eyes. */
  isNew?: boolean;
  onPress: () => void;
}) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const mark = createMotion(props.isNew ? { enter: "popIn", delay: 120, duration: 320 } : {});
  const state = () => resultState(props.reply(), props.fileNames().length, props.undoneCount?.() ?? 0, L);
  const added = () => props.lines?.().added ?? 0;
  const removed = () => props.lines?.().removed ?? 0;

  return (
    <View class="pl-4 pr-3 py-3 flex-row items-center gap-3">
      <View
        class={`w-5 h-5 shrink-0 rounded-full items-center justify-center ${
          state().isGone ? "bg-muted-foreground" : state().isUnfinished ? "bg-amber-500" : "bg-emerald-600"
        }`}
        style={mark.style}
      >
        <Text class="text-xs leading-4 font-semibold text-white">{state().mark}</Text>
      </View>
      <View class="flex-1 min-w-0 flex-col gap-0.5">
        <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: props.large ? 2 : 1 }}>
          {state().title}
        </Text>
        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {props.fileNames().join(L("task.nameSeparator"))}
        </Text>
      </View>
      <If when={!state().isGone && added() > 0}>
        <Text class="shrink-0 text-xs font-medium text-emerald-700 dark:text-emerald-400">{`+${added()}`}</Text>
      </If>
      <If when={!state().isGone && removed() > 0}>
        <Text class="shrink-0 text-xs font-medium text-destructive">{`−${removed()}`}</Text>
      </If>
      <View
        role="button"
        accessibilityState={props.expanded ? { expanded: props.expanded() } : undefined}
        class={`shrink-0 px-3 rounded-lg bg-card border border-border hover:bg-muted items-center justify-center active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring ${
          props.large ? "h-11" : "h-8"
        }`}
        onPress={props.onPress}
      >
        <Text class="text-xs font-medium text-foreground">
          {L(props.expanded?.() ? "task.hideChanges" : "task.seeChanges")}
        </Text>
      </View>
    </View>
  );
}
