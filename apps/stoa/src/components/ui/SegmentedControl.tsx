import { Text, View } from "nsh";
import { isMobilePlatform } from "../../platform";

export interface SegmentedOption<T extends string> {
  id: T;
  label: string;
  accessibilityLabel?: string;
}

export interface SegmentedControlProps<T extends string> {
  value: () => T;
  options: () => ReadonlyArray<SegmentedOption<T>>;
  onChange: (next: T) => void;
  /** Stretch each segment equally to fill container width (default: false). */
  fill?: boolean;
  /** Compact density for popovers vs standard density for settings/mobile. */
  size?: "sm" | "md";
}

/**
 * Reusable pill-segmented control used across Composer popovers, mobile sheets,
 * and Settings rows (replaces ad-hoc duplicated segmented strips).
 */
export function SegmentedControl<T extends string>(props: SegmentedControlProps<T>) {
  const mobile = isMobilePlatform();
  const itemClass = () => {
    const base = props.fill ? "flex-1" : "";
    if (props.size === "sm") {
      return `${base} ${mobile ? "min-h-11" : "py-1.5"} px-2 rounded-lg items-center justify-center transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring`;
    }
    return `${base} ${mobile ? "min-h-11 px-3" : "px-2.5 py-1"} rounded-md items-center justify-center transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring`;
  };

  return (
    <View
      class={
        props.size === "sm"
          ? "max-w-full p-1 rounded-xl bg-secondary flex-row flex-wrap gap-1"
          : "max-w-full p-0.5 rounded-lg bg-foreground/5 flex-row flex-wrap gap-0.5"
      }
    >
      <Each of={props.options()} key={(opt) => opt.id}>
        {(opt) => {
          const active = () => props.value() === opt().id;
          return (
            <View
              role="button"
              accessibilityLabel={opt().accessibilityLabel ?? opt().label}
              accessibilityState={{ selected: active() }}
              class={`${itemClass()} ${
                active()
                  ? props.size === "sm"
                    ? "bg-card shadow-xs"
                    : "bg-background shadow-xs"
                  : props.size === "sm"
                    ? "hover:bg-muted/60"
                    : "hover:bg-background/50"
              }`}
              onPress={() => props.onChange(opt().id)}
            >
              <Text
                class={`text-xs ${
                  active() ? "font-medium text-foreground" : "text-muted-foreground"
                }`}
              >
                {opt().label}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
