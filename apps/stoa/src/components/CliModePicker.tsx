import { Text, View } from "nsh";
import type { CliPermissionState } from "../cli-backend";
import { tr, type Locale } from "../i18n";
import { cliModeName } from "./permission-text";

export interface CliModePickerProps {
  locale: () => Locale;
  cli: () => CliPermissionState;
  /** Null gives the program back its own setting. */
  onPick: (mode: string | null) => void;
}

/** The permission modes of the CLI that answers, its own setting first. */
export function CliModePicker(props: CliModePickerProps) {
  const label = (mode: string | null) => {
    if (mode) return cliModeName(props.locale(), mode);
    const own = cliModeName(props.locale(), props.cli().own);
    return [tr(props.locale(), "perm.cliOwn"), own].filter(Boolean).join(" · ");
  };
  return (
    <View class="flex-row flex-wrap gap-1">
      <Each of={[null, ...props.cli().modes]} key={(mode) => mode ?? ""}>
        {(mode) => {
          const isPicked = () => props.cli().picked === mode();
          return (
            <View
              role="button"
              accessibilityLabel={label(mode())}
              accessibilityState={{ selected: isPicked() }}
              class={`px-2 py-1.5 rounded-lg transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
                isPicked() ? "bg-accent/15" : "bg-secondary hover:bg-muted"
              }`}
              onPress={() => props.onPick(mode())}
            >
              <Text class={`text-xs font-medium ${isPicked() ? "text-accent dark:text-foreground" : "text-muted-foreground"}`}>
                {label(mode())}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
