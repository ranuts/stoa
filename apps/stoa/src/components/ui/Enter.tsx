import { createMotion, View, type JSX, type MotionName } from "nsh";

const ENTER_MS = 240;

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
