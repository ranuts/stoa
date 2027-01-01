import { cleanup, computed, effect, keymap, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { isMobilePlatform } from "../../platform";

/** A comment on one line of a diff; `line` is the line as the diff showed it. */
export interface LineComment {
  key: string;
  line: string;
  text: string;
}

/** What a diff needs to take comments on its lines. */
export interface DiffComments {
  /** One per line of the diff; null for a line that cannot be commented. */
  keys: () => Array<string | null>;
  list: () => LineComment[];
  draft: () => LineComment | null;
  /** Starts writing on a line, or changing the comment it has. */
  open: (key: string, line: string) => void;
  type: (text: string) => void;
  save: () => void;
  cancel: () => void;
  remove: (key: string) => void;
}

export function CommentInput(props: {
  locale: () => Locale;
  comments: DiffComments;
  /** Off for a draft that was already there, so that showing it does not take the keyboard. */
  autoFocus: boolean;
  onClose: () => void;
}) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const focused = signal(props.autoFocus);
  const draftText = computed(() => props.comments.draft()?.text ?? "");
  const save = () => {
    props.comments.save();
    props.onClose();
  };
  const cancel = () => {
    props.comments.cancel();
    props.onClose();
  };
  // The app's own Esc would stop the reply or refuse a request; the newest binding wins
  effect(() => {
    if (!focused()) return;
    cleanup(keymap.bind("escape", cancel, { when: "always", overFocused: true }));
  });
  return (
    <View class="my-1 mx-2 p-2 rounded-lg bg-card border border-border flex-col gap-2">
      <Input
        autoFocus={props.autoFocus}
        accessibilityLabel={L("changes.comment")}
        class="w-full px-2 py-1.5 rounded-md bg-background border border-input text-sm text-foreground placeholder:text-muted-foreground"
        placeholder={L("changes.commentPlaceholder")}
        value={draftText()}
        onChange={(e) => props.comments.type(e.value)}
        onFocus={() => focused.set(true)}
        onBlur={() => focused.set(false)}
        onSubmit={save}
      />
      <View class="flex-row justify-end gap-1">
        <SmallButton label={L("common.cancel")} onPress={cancel} />
        <SmallButton label={L("changes.commentAdd")} primary onPress={save} />
      </View>
    </View>
  );
}

export function CommentNote(props: {
  locale: () => Locale;
  comment: () => LineComment;
  onEdit: () => void;
  onRemove: () => void;
}) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  return (
    <View
      class={`my-1 mx-2 pl-2.5 pr-1 py-1 rounded-lg bg-card border border-border flex-row gap-1 ${
        isMobilePlatform() ? "items-center" : "items-start"
      }`}
    >
      <View selectable class="flex-1 min-w-0 py-0.5">
        <Text class="text-sm leading-5 text-foreground">{props.comment().text}</Text>
      </View>
      <SmallButton label={L("changes.commentEdit")} onPress={props.onEdit} />
      <SmallButton label={L("changes.commentRemove")} onPress={props.onRemove} />
    </View>
  );
}

export function SmallButton(props: {
  label: string;
  /** What screen readers say when the label alone is not enough. */
  spoken?: string;
  primary?: boolean;
  onPress: () => void;
}) {
  return (
    <View
      role="button"
      accessibilityLabel={props.spoken ?? props.label}
      class={`${isMobilePlatform() ? "h-11 px-3" : "h-6 px-2"} rounded-md items-center justify-center active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
        props.primary ? "bg-primary hover:opacity-90" : "hover:bg-muted"
      }`}
      onPress={props.onPress}
    >
      <Text class={`text-xs ${props.primary ? "font-medium text-primary-foreground" : "text-muted-foreground"}`}>
        {props.label}
      </Text>
    </View>
  );
}
