import { safeArea, View, type JSX } from "nsh";
import { hapticSelection } from "../../mobile-haptics";
import { isSwipeDownDismiss, Z_LAYER } from "./layers";

export interface BottomSheetProps {
  open: () => boolean;
  onClose: () => void;
  closeLabel: string;
  titleLabel?: () => string;
  zIndex?: number;
  sheetClass?: string;
  backdropOpacity?: "light" | "medium";
  showHandle?: boolean;
  minBottomPad?: number;
  children?: JSX.Element | JSX.Element[];
}

/**
 * Unified bottom sheet shell with dimmed backdrop, safe-area inset handling,
 * grab handle, and downward swipe-to-dismiss gesture.
 */
export function BottomSheet(props: BottomSheetProps) {
  const zIndex = props.zIndex ?? Z_LAYER.SHEET;
  const backdropClass =
    props.backdropOpacity === "medium" ? "bg-black/45" : "bg-black/35";
  const minBottom = props.minBottomPad ?? 16;

  return (
    <If when={props.open()}>
      <View class="absolute inset-0 justify-end" style={{ zIndex }}>
        <View
          role="button"
          focusable={false}
          accessibilityLabel={props.closeLabel}
          class={`absolute inset-0 ${backdropClass}`}
          onPress={props.onClose}
        />
        <View
          role="dialog"
          accessibilityLabel={props.titleLabel?.()}
          class={
            props.sheetClass ??
            "w-full rounded-t-3xl bg-card border-t border-border px-3 pt-2.5 flex-col gap-2"
          }
          style={{ paddingBottom: Math.max(safeArea().bottom, minBottom) }}
          onPress={() => {}}
          onPanEnd={(e) => {
            if (!isSwipeDownDismiss(e)) return;
            hapticSelection();
            props.onClose();
          }}
        >
          <If when={props.showHandle !== false}>
            <View class="w-9 h-1 rounded-full bg-muted-foreground/30 self-center" />
          </If>
          {props.children}
        </View>
      </View>
    </If>
  );
}
