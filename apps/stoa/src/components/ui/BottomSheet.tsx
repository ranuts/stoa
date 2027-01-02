import { createMotion, keyboardFrame, safeArea, View, type JSX } from "nsh";
import { GLASS_MOBILE_SHEET_IOS, GLASS_POPOVER_STYLE, glassMobileSheetClass } from "./glass";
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
  /** Lifts bottom padding with the on-screen keyboard instead of stacking duplicate keyboard insets. */
  respectKeyboard?: boolean;
  /** Optional header rendered inside the top swipe-to-dismiss zone (separate from scrollable body). */
  header?: JSX.Element;
  children?: JSX.Element | JSX.Element[];
}

/**
 * Unified bottom sheet shell with dimmed backdrop, safe-area inset handling,
 * grab handle, and downward swipe-to-dismiss gesture scoped to the handle/header
 * so nested `<Scroll>` views never contend with dismissal.
 */
export function BottomSheet(props: BottomSheetProps) {
  return (
    <If when={props.open()}>
      <SheetContent {...props} />
    </If>
  );
}

/** Mounted for each opening, so that each one is animated. */
function SheetContent(props: BottomSheetProps) {
  const dim = createMotion({ enter: "fadeIn", duration: 160 });
  const rise = createMotion({ enter: "fadeInUp", duration: 220 });
  const zIndex = props.zIndex ?? Z_LAYER.SHEET;
  const backdropClass =
    props.backdropOpacity === "medium" ? "bg-black/45" : "bg-black/35";
  const minBottom = props.minBottomPad ?? 16;

  return (
    <View class="absolute inset-0 justify-end" style={{ zIndex }}>
      <View
        role="button"
        focusable={false}
        accessibilityLabel={props.closeLabel}
        class={`absolute inset-0 ${backdropClass}`}
        style={dim.style}
        onPress={props.onClose}
      />
      <View
        role="dialog"
        focusable={false}
        accessible={false}
        accessibilityLabel={props.titleLabel?.()}
        class={props.sheetClass ?? glassMobileSheetClass()}
        ios={GLASS_MOBILE_SHEET_IOS}
        style={{
          ...GLASS_POPOVER_STYLE,
          ...rise.style,
          paddingLeft: Math.max(safeArea().left, 12),
          paddingRight: Math.max(safeArea().right, 12),
          paddingBottom: props.respectKeyboard
            ? Math.max(keyboardFrame().height, safeArea().bottom, minBottom)
            : Math.max(safeArea().bottom, minBottom),
        }}
        onPress={() => {}}
      >
        <If when={props.showHandle !== false || Boolean(props.header)}>
          <View
            class="flex-col gap-1.5 pb-0.5"
            onPanEnd={(e) => {
              if (!isSwipeDownDismiss(e)) return;
              props.onClose();
            }}
          >
            <If when={props.showHandle !== false}>
              <View class="w-9 h-1 rounded-full bg-muted-foreground/30 self-center" />
            </If>
            {props.header}
          </View>
        </If>
        {props.children}
      </View>
    </View>
  );
}
