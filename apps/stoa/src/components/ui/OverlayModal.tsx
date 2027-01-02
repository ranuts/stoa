import { createMotion, keyboardFrame, safeArea, View, type JSX } from "nsh";
import { Z_LAYER } from "./layers";

export interface OverlayModalProps {
  open?: () => boolean;
  onDismiss?: () => void;
  dismissLabel?: string;
  zIndex?: number;
  align?: "center" | "top" | "bottom";
  containerClass?: string;
  backdropAlpha?: number;
  respectKeyboard?: boolean;
  children?: JSX.Element | JSX.Element[];
}

/**
 * Shared centered/anchored overlay modal wrapper with consistent backdrop,
 * safe-area / keyboard insets, and centralized Z_LAYER tiering.
 */
export function OverlayModal(props: OverlayModalProps) {
  if (!props.open) return <OverlayContent {...props} />;
  return (
    <If when={props.open()}>
      <OverlayContent {...props} />
    </If>
  );
}

function OverlayContent(props: OverlayModalProps) {
  const justify =
    props.align === "top"
      ? "justify-start"
      : props.align === "bottom"
        ? "justify-end"
        : "justify-center";
  const alpha = props.backdropAlpha ?? 0.35;
  const zIndex = props.zIndex ?? Z_LAYER.MODAL;
  const motion = createMotion({ enter: "fadeIn", duration: 160 });

  return (
    <View
      class={`absolute inset-0 items-center ${justify} ${props.containerClass ?? "p-4"}`}
      style={{
        zIndex,
        ...motion.style,
        paddingTop: Math.max(safeArea().top, 16),
        paddingLeft: Math.max(safeArea().left, 16),
        paddingRight: Math.max(safeArea().right, 16),
        paddingBottom: props.respectKeyboard
          ? Math.max(keyboardFrame().height, safeArea().bottom, 16)
          : Math.max(safeArea().bottom, 16),
      }}
    >
      <If when={Boolean(props.onDismiss)}>
        <View
          role="button"
          focusable={false}
          accessibilityLabel={props.dismissLabel ?? "Close"}
          class="absolute inset-0"
          style={{ backgroundColor: `rgba(0, 0, 0, ${alpha})` }}
          onPress={props.onDismiss}
        />
      </If>
      <If when={!props.onDismiss}>
        <View
          class="absolute inset-0"
          style={{ backgroundColor: `rgba(0, 0, 0, ${alpha})` }}
        />
      </If>
      {props.children}
    </View>
  );
}
