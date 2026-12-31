/**
 * Centralized overlay z-index tiers so modals, popovers, sheets, and toasts
 * stack deterministically without ad-hoc magic numbers.
 */
export const Z_LAYER = {
  SIDEBAR_BACKDROP: 20,
  SIDEBAR: 30,
  POPOVER: 30,
  PAGE: 40,
  SHEET: 50,
  SETTINGS: 60,
  PALETTE: 70,
  MODAL: 75,
  NOTIFICATIONS: 90,
  ACTION_MENU: 95,
  WEB_SETUP: 100,
  ASK: 105,
  PAIR_MODAL: 110,
  FILE_DROP: 115,
  TOAST: 120,
} as const;

export interface PanEndSample {
  cancelled?: boolean;
  translation: { x: number; y: number };
}

/** Standard downward swipe gesture threshold shared by all mobile sheets. */
export function isSwipeDownDismiss(e: PanEndSample): boolean {
  if (e.cancelled) return false;
  return e.translation.y > 56 && Math.abs(e.translation.y) > Math.abs(e.translation.x) * 1.3;
}
