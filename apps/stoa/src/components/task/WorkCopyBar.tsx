import type { RemoteWorkCopy } from "@stoa/core/protocol";
import { signal, Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { Icon } from "../Icon";

export interface WorkCopyBarProps {
  locale: () => Locale;
  sessionId: () => string;
  copy: () => RemoteWorkCopy | null;
  /** The conversation is being answered, so its files still change. */
  busy: () => boolean;
  /** Paired computer is temporarily offline; actions wait for reconnection. */
  offline?: () => boolean;
  /** Paired computer is set to read-only, so merge/discard are disabled with explanation. */
  locked?: () => boolean;
  /** What a phone asked the computer to do with it, until that is done. */
  waitingFor?: () => "merge" | "discard" | null;
  onMerge: () => void;
  /** Has the conversation settle what both sides changed. */
  onResolve: () => void;
  onDiscard: () => void;
  /** Room for fingers, with the buttons below the words. */
  large?: boolean;
}

/** What a conversation changed in its own copy of the folder, and the ways to finish with it. */
export function WorkCopyBar(props: WorkCopyBarProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  /** Discarding cannot be undone, so it takes a second press. */
  const askedAbout = signal<string | null>(null);
  // The bar stays while conversations change, and the question is about one of their copies
  const isAsking = () => askedAbout() !== null && askedAbout() === props.sessionId();
  const conflicts = () => props.copy()?.conflicts ?? [];
  const unmarked = () => props.copy()?.unmarked ?? [];
  const ignored = () => props.copy()?.ignored ?? [];
  /** Everything else was merged. */
  const hasOnlyIgnored = () => props.copy()?.changed === 0 && conflicts().length === 0 && ignored().length > 0;
  const isUnavailable = () =>
    props.busy() || Boolean(props.offline?.()) || Boolean(props.locked?.());
  const availabilityHint = () => {
    if (props.busy()) return "";
    if (props.offline?.()) return L("workSheet.offline");
    if (props.locked?.()) return L("workSheet.onlyLooking");
    return "";
  };
  const details = () =>
    [
      unmarked().length > 0
        ? L("workCopy.barUnmarked", { files: unmarked().join(", ") })
        : conflicts().join(", "),
      ignored().length > 0 ? L("workCopy.barIgnored", { files: ignored().join(", ") }) : "",
      availabilityHint(),
    ].filter(Boolean);
  const button = (label: string, onPress: () => void, look: string, text: string) => (
    <View
      role="button"
      class={`${props.large ? "h-11 px-4" : "h-7 px-2.5"} rounded-lg items-center justify-center active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring ${look}`}
      onPress={onPress}
    >
      <Text class={`text-xs font-medium ${text}`}>{label}</Text>
    </View>
  );
  const plain = "hover:bg-foreground/5";

  return (
    <If when={props.copy() !== null}>
      <View class={`w-full max-w-2xl mx-auto mb-2 pl-3.5 pr-1.5 py-1.5 min-h-10 rounded-r-xl bg-secondary border-l-2 ${
        conflicts().length > 0 ? "border-amber-500" : "border-foreground/30"
      } flex-row items-center justify-end gap-2.5 ${
        isUnavailable() ? "" : "flex-wrap"
      }`}>
        <Icon name="git-branch" size={13} tone="muted" />
        <View class={`flex-1 flex-col ${props.large ? "min-w-64" : "min-w-0"}`}>
          <Text class="text-sm text-foreground" style={{ numberOfLines: 2 }}>
            {props.waitingFor?.()
              ? L(props.waitingFor() === "merge" ? "workCopy.merging" : "workCopy.discarding")
              : isAsking()
              ? hasOnlyIgnored()
                ? L("workCopy.discardIgnoredAsk")
                : props.copy()?.changed === undefined
                  ? L("workCopy.discardUncounted")
                  : L("workCopy.discardAsk", { count: props.copy()?.changed ?? 0 })
              : conflicts().length > 0
                ? L("workCopy.barConflict", { count: conflicts().length })
                : props.copy()?.changed
                  ? L("workCopy.bar", { count: props.copy()?.changed ?? 0 })
                  : hasOnlyIgnored() && !props.busy()
                    ? L("workCopy.barOnlyIgnored")
                    : L("workCopy.barWorking")}
          </Text>
          <Each of={isAsking() && !hasOnlyIgnored() ? [] : details()} key={(line) => line}>
            {(line) => (
              <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
                {line()}
              </Text>
            )}
          </Each>
        </View>
        <If when={!isUnavailable()}>
          <If
            when={isAsking()}
            else={
              <View class="flex-row items-center gap-1 shrink-0">
                {button(L("workCopy.discard"), () => askedAbout.set(props.sessionId()), plain, "text-muted-foreground")}
                <If when={conflicts().length > unmarked().length}>
                  {button(L("workCopy.resolve"), props.onResolve, plain, "text-foreground")}
                </If>
                <If when={!hasOnlyIgnored()}>
                  {button(L("workCopy.merge"), props.onMerge, "bg-primary hover:opacity-90", "text-primary-foreground")}
                </If>
              </View>
            }
          >
            <View class="flex-row items-center gap-1 shrink-0">
              {button(L("common.cancel"), () => askedAbout.set(null), plain, "text-muted-foreground")}
              {button(
                L("workCopy.discard"),
                () => {
                  askedAbout.set(null);
                  props.onDiscard();
                },
                "bg-destructive hover:opacity-90",
                "text-destructive-foreground",
              )}
            </View>
          </If>
        </If>
      </View>
    </If>
  );
}
