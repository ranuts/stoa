import { Text, View } from "nsh";
import { tr, type Locale } from "../i18n";

/** Why something of the computer cannot be shown, and the way to try again. */
export function ConnectionNote(props: { locale: () => Locale; text: () => string; onRetry: () => void; inRow?: boolean }) {
  return (
    <View
      class={
        props.inRow
          ? "mb-2 pl-4 pr-1.5 py-1.5 rounded-xl bg-secondary flex-row items-center gap-3"
          : "w-full max-w-sm items-center gap-4"
      }
    >
      <Text
        class={`text-sm leading-6 ${props.inRow ? "flex-1 min-w-0 text-foreground" : "text-center text-muted-foreground"}`}
      >
        {props.text()}
      </Text>
      <View
        role="button"
        class="shrink-0 h-11 px-4 rounded-xl bg-card border border-border items-center justify-center active:scale-95 transition-all"
        onPress={props.onRetry}
      >
        <Text class="text-sm font-medium text-foreground">{tr(props.locale(), "task.retry")}</Text>
      </View>
    </View>
  );
}
