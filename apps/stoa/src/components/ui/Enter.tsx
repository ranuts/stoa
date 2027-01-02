import { createMotion, Text, View, type JSX, type MotionName, type ViewStyle } from "nsh";

const ENTER_MS = 200;

/** Critically-damped Ranui standard motion curve (`transform`/`opacity` only — never `all`). */
export const MOTION_STANDARD_STYLE: ViewStyle = {
  transitionProperty: "transform, opacity",
  transitionDuration: 200,
  transitionTimingFunction: "cubic-bezier(0.2, 0, 0, 1)",
};

/** Snappy tactile curve for micro-feedback controls (press, copy-to-check, chevrons). */
export const MOTION_SNAPPY_STYLE: ViewStyle = {
  transitionProperty: "transform, opacity",
  transitionDuration: 140,
  transitionTimingFunction: "cubic-bezier(0.33, 0, 0.15, 1)",
};

/** Brings its content in softly. The system's setting for less motion is respected by `createMotion`. */
export function Enter(props: {
  children?: JSX.Element | JSX.Element[];
  motion?: MotionName;
  delay?: number;
  duration?: number;
  /** In place at once, for what the user has already seen. */
  still?: boolean;
  class?: string;
}) {
  const motion = props.still
    ? createMotion()
    : createMotion({
        enter: props.motion ?? "fadeInUp",
        delay: props.delay ?? 0,
        duration: props.duration ?? ENTER_MS,
      });
  return (
    <View class={props.class ?? "flex-col"} style={motion.style}>
      {props.children}
    </View>
  );
}

/** A light that breathes while something is being done. */
export function LiveDot(props: { small?: boolean }) {
  const halo = createMotion({ enter: "breathe" });
  return (
    <View class={`${props.small ? "w-3 h-3" : "w-5 h-5"} shrink-0 items-center justify-center`}>
      <View
        class={`rounded-full bg-accent/25 items-center justify-center ${props.small ? "w-3 h-3" : "w-5 h-5"}`}
        style={halo.style}
      >
        <View class={`rounded-full bg-accent ${props.small ? "w-1.5 h-1.5" : "w-2 h-2"}`} />
      </View>
    </View>
  );
}

/**
 * Native `nsh`-safe 3-line reasoning peek with discrete progressive opacity
 * (zero web-only `mask-image` hacks; calm single-line truncation per row).
 */
export function ReasoningPeekLines(props: { lines: () => readonly string[] }) {
  const visible = () => props.lines().slice(-3);
  const opacityOf = (idx: number, len: number): string => {
    if (len === 1) return "opacity-90";
    if (len === 2) return idx === 0 ? "opacity-55" : "opacity-90";
    if (idx === 0) return "opacity-40";
    if (idx === 1) return "opacity-70";
    return "opacity-95";
  };
  return (
    <View class="pl-3 border-l border-border flex-col gap-0.5">
      <Each of={visible()} key={(line, idx) => `${idx}-${line}`}>
        {(line, idx) => (
          <Text
            class={`text-xs leading-5 text-muted-foreground ${opacityOf(idx(), visible().length)}`}
            style={{ numberOfLines: 1 }}
          >
            {line()}
          </Text>
        )}
      </Each>
    </View>
  );
}

/** Tactile Copy -> Check micro-feedback label for commands, code slabs, and pairing links. */
export function CopyFeedbackText(props: {
  copied: () => boolean;
  label: () => string;
  copiedLabel: () => string;
}) {
  return (
    <Text
      class={`text-xs font-medium ${
        props.copied() ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground"
      }`}
      style={MOTION_SNAPPY_STYLE}
    >
      {props.copied() ? props.copiedLabel() : props.label()}
    </Text>
  );
}
