import { cleanup, effect, keymap, signal, Text, untracked, View } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { tr, type Locale } from "../../i18n";

/** The name of the open conversation in the top bar; a press on it changes it. */
export function TaskTitle(props: {
  locale: () => Locale;
  title: () => string;
  /** Where it works and with which model. */
  meta: () => string;
  renaming: () => boolean;
  onStartRename: () => void;
  /** Null gives the change up. */
  onRename: (title: string | null) => void;
}) {
  const draft = signal("");
  let shown = "";
  /** The title shown can be longer than the saved one, so leaving it as it is changes nothing. */
  const finish = () => props.onRename(draft().trim() === shown.trim() ? null : draft());
  effect(() => {
    if (!props.renaming()) return;
    // A reply being written updates the conversation all the time; what is typed here has to stay
    shown = untracked(props.title);
    draft.set(shown);
    cleanup(keymap.bind("escape", () => props.onRename(null), { when: "always", overFocused: true }));
  });

  return (
    <View class="flex-1 min-w-0 px-0.5 flex-row items-center gap-2">
      <If
        when={props.renaming()}
        else={
          <View
            role="button"
            accessibilityLabel={`${props.title()}, ${tr(props.locale(), "sidebar.renameThread")}`}
            tooltip={<Tooltip>{props.title()}</Tooltip>}
            class="shrink min-w-0 h-7 px-2 rounded-lg justify-center hover:bg-background/60 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
            onPress={props.onStartRename}
          >
            <Text class="text-sm font-semibold text-foreground" style={{ numberOfLines: 1 }}>
              {props.title()}
            </Text>
          </View>
        }
      >
        <Input
          autoFocus
          accessibilityLabel={tr(props.locale(), "sidebar.renameThread")}
          class="flex-1 max-w-md h-7 px-2 rounded-lg bg-background/90 border border-border text-sm font-semibold text-foreground"
          value={draft()}
          onChange={(e) => draft.set(e.value)}
          onSubmit={() => finish()}
          onBlur={() => finish()}
        />
      </If>
      <If when={Boolean(props.meta()) && !props.renaming()}>
        <Text class="shrink-0 max-w-56 text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
          {props.meta()}
        </Text>
      </If>
    </View>
  );
}
