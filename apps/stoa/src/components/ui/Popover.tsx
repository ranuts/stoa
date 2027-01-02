import { createMotion, View, type JSX } from "nsh";
import { GLASS_POPOVER_STYLE } from "./glass";
import { Z_LAYER } from "./layers";

export interface PopoverProps {
  open: () => boolean;
  placement: () => "up" | "down";
  widthClass?: string;
  cardClass?: string;
  accessibilityLabel?: string;
  children?: JSX.Element | JSX.Element[];
}

/**
 * Reusable floating popover surface anchored relative to its parent container.
 * Uses Stoa's standard popover tokens (`rounded-2xl bg-popover border border-border shadow-xl`).
 */
export function Popover(props: PopoverProps) {
  return (
    <If when={props.open()}>
      <PopoverCard {...props} />
    </If>
  );
}

function PopoverCard(props: PopoverProps) {
  const anchorClass = () =>
    props.placement() === "down" ? "top-full mt-2" : "bottom-full mb-2";
  const motion = createMotion({
    enter: { keyframes: { opacity: [0, 1], translateY: [props.placement() === "down" ? -6 : 6, 0] } },
    duration: 140,
  });

  return (
      <View
        accessibilityLabel={props.accessibilityLabel}
        focusable={false}
        accessible={false}
        style={{ ...GLASS_POPOVER_STYLE, zIndex: Z_LAYER.POPOVER, ...motion.style }}
        class={`absolute ${anchorClass()} ${props.widthClass ?? "left-0 right-0"} ${
          props.cardClass ??
          "rounded-2xl bg-popover/85 border border-border/80 shadow-xl p-1.5 overflow-hidden"
        }`}
        onPress={() => {}}
      >
        {props.children}
      </View>
  );
}
