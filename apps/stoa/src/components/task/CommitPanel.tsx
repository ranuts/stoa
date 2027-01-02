import type { WorkActions } from "@stoa/core/protocol";
import { computed, effect, type JSX, openUrl, signal, type Signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import type { CommitRequest } from "../../commit-request";
import { tr, type I18nKey, type Locale } from "../../i18n";

/** Commits what a reply changed, and says what became of it. */
export function CommitPanel(props: {
  locale: () => Locale;
  actions: () => WorkActions | null;
  suggested: () => string;
  busy: () => boolean;
  /** Room for fingers. */
  large?: boolean;
  /** Where a changed message is kept, when it has to outlive the panel. */
  draft?: Signal<string | null>;
  /** The form is all there is: it is open, and this closes it. */
  onClose?: () => void;
  onCommit: (wanted: CommitRequest) => void;
  /** Another action, shown at the end of its row while nothing is being written. */
  aside?: () => JSX.Element;
}) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const isOpen = signal(Boolean(props.onClose));
  const close = () => (props.onClose ? props.onClose() : isOpen.set(false));
  /** Null until the user changes what is suggested. */
  const written = props.draft ?? signal<string | null>(null);
  const message = computed(() => written() ?? props.suggested());
  const offer = () => props.actions()?.offer ?? null;
  const done = () => props.actions()?.done ?? null;

  // Kept until it is committed: a hook may refuse it
  let earlier = untracked(done)?.hash;
  effect(() => {
    const hash = done()?.hash;
    if (hash === earlier) return;
    earlier = hash;
    if (hash) untracked(() => written.set(null));
  });

  const commit = (branch: string, opensPr: boolean) => {
    const text = message().trim() || L("commit.defaultMessage");
    if (props.busy()) return;
    props.onCommit({ message: text, branch, opensPr, indexToken: offer()?.indexToken });
    close();
  };
  const button = (label: string, onPress: () => void, isMain = false) => (
    <View
      role="button"
      accessibilityState={{ disabled: props.busy() }}
      class={`${props.large ? "h-11 px-4" : "h-7 px-2.5"} rounded-lg items-center justify-center active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring ${
        isMain ? "bg-primary hover:opacity-90" : "bg-card border border-border hover:bg-muted"
      }`}
      onPress={onPress}
    >
      <Text class={`${props.large ? "text-sm" : "text-xs"} font-medium ${isMain ? "text-primary-foreground" : "text-foreground"}`}>{label}</Text>
    </View>
  );
  /** On the phone's page it lines up with the files above it. */
  const inset = props.large ? "" : "px-4 pb-3";
  // As high without its buttons, so that nothing moves under the finger
  const row = `${props.large ? "min-h-11" : inset} flex-row flex-wrap items-center gap-2`;

  return (
    <View class="flex-col">
      <If when={props.busy()}>
        <View class={props.large ? "h-11 justify-center" : row}>
          <Text class="text-xs text-muted-foreground">{L("commit.running")}</Text>
        </View>
      </If>
      <If when={props.busy() ? null : done()}>
        {(d) => (
          <View class={row}>
            <Text class="flex-1 min-w-0 text-xs leading-5 text-muted-foreground" style={{ numberOfLines: 4 }}>
              {d().prError
                ? L("commit.prFailed", { error: d().prError ?? "" })
                : L("commit.done", { hash: d().hash, branch: d().branch })}
            </Text>
            <If when={d().prUrl}>{(url) => button(L("commit.showPr"), () => void openUrl(url()))}</If>
            <If when={Boolean(d().prError) && !offer()}>{button(L("commit.retryPr"), () => commit(d().branch, true))}</If>
          </View>
        )}
      </If>
      <If when={props.busy() ? null : offer()}>
        {(o) => (
          <If
            when={isOpen()}
            else={
              <View class={row}>
                {button(L("commit.start"), () => isOpen.set(true))}
                <View class="flex-1" />
                {props.aside?.()}
              </View>
            }
          >
            <View class={`${inset} flex-col gap-2`}>
              <Input
                multiline
                accessibilityLabel={L("commit.message")}
                class={`w-full max-h-40 px-3 py-2 rounded-lg bg-background border border-input text-foreground placeholder:text-muted-foreground ${
                  props.large ? "text-base" : "text-sm"
                }`}
                placeholder={L("commit.message")}
                value={message()}
                onChange={(e) => written.set(e.value)}
              />
              <Text class="text-xs leading-5 text-muted-foreground">
                {L("commit.what", { count: o().files.length, branch: o().branch })}
                {o().canOpenPr && o().isMain ? ` ${L("commit.ownBranch")}` : ""}
              </Text>
              <View class="flex-row flex-wrap justify-end gap-2">
                {button(L("common.cancel"), close)}
                <If when={o().canOpenPr}>{button(L("commit.withPr"), () => commit(o().branch, true))}</If>
                {button(L("commit.only"), () => commit(o().branch, false), true)}
              </View>
            </View>
          </If>
        )}
      </If>
      <If when={Boolean(props.aside) && !props.busy() && !offer()}>
        <View class={`${row} justify-end`}>{props.aside?.()}</View>
      </If>
    </View>
  );
}
