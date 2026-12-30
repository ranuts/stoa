import { Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../i18n";
import { saysHowItEnded } from "./task/ResultHeader";
import type { ChatMessage } from "../types";

interface Choice {
  label: string;
  onPress: () => void;
}

/** How a reply ended when it did not finish, and what can be done about it from a phone. */
export function ReplyOutcome(props: {
  locale: () => Locale;
  reply: () => ChatMessage;
  error: () => string | undefined;
  hasText: () => boolean;
  isLast: () => boolean;
  /** Something is being written, so nothing here can start a new reply. */
  busy: () => boolean;
  /** The conversation lives on a computer: it can be continued, but not redone from here. */
  readOnly: () => boolean;
  onRetry: () => void;
  onContinue: () => void;
  /** Left out when there is no request to change. */
  onEdit?: () => void;
  onOpenModels?: () => void;
}) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const isSaid = () => saysHowItEnded(props.reply());
  const canGoOn = () =>
    props.isLast() && !props.error() && (props.hasText() || Boolean(props.reply().toolCalls?.length));
  const choices = (): Choice[] => {
    if (props.busy()) return [];
    const goOn = canGoOn() ? [{ label: L("process.continueReply"), onPress: props.onContinue }] : [];
    if (props.readOnly()) return goOn;
    return [
      ...goOn,
      { label: L(props.isLast() ? "task.retry" : "task.redoInNew"), onPress: props.onRetry },
      ...(props.reply().errorFix === "settings" && props.error() && props.onOpenModels
        ? [{ label: L("palette.actionModels"), onPress: props.onOpenModels }]
        : []),
      ...(props.onEdit ? [{ label: L("task.editRequest"), onPress: props.onEdit }] : []),
    ];
  };
  const hasHint = () => props.readOnly() && props.isLast();
  return (
    <If when={!isSaid() || Boolean(props.error()) || hasHint() || choices().length > 0}>
    <View
      class={`${isSaid() || !props.error() ? "mt-4" : "mt-1"} px-4 py-3 rounded-2xl border flex-col gap-2 ${
        props.error() ? "bg-destructive/5 border-destructive/30" : "bg-secondary border-border/60"
      }`}
    >
      <If when={!isSaid()}>
        <Text class="text-sm font-medium text-foreground">{L(props.error() ? "task.failed" : "task.stopped")}</Text>
      </If>
      <If when={Boolean(props.error())}>
        <Text class="text-xs leading-5 text-muted-foreground">{props.error() ?? ""}</Text>
      </If>
      <If when={hasHint()}>
        <Text class="text-xs leading-5 text-muted-foreground">{L("chatExtra.retryAtComputer")}</Text>
      </If>
      <If when={choices().length > 0}>
        <View class="flex-row flex-wrap items-center gap-2">
          <Each of={choices()} key={(c) => c.label}>
            {(choice, at) => (
              <View
                role="button"
                class={`min-h-11 max-w-full px-4 py-2 rounded-xl items-center justify-center active:scale-95 ${
                  at() === 0 ? "bg-primary" : "bg-background border border-border"
                }`}
                onPress={() => choice().onPress()}
              >
                <Text class={`text-sm ${at() === 0 ? "font-medium text-primary-foreground" : "text-foreground"}`}>
                  {choice().label}
                </Text>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
    </If>
  );
}
