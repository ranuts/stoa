import { Haptics, isAvailable as isMobileNative, type HapticImpact, type HapticNotification } from "nsh/mobile";

export function hapticSelection(): void {
  if (!isMobileNative) return;
  try {
    Haptics.selection();
  } catch {
    // Ignore on platforms without haptic motor
  }
}

export function hapticImpact(style: HapticImpact = "light"): void {
  if (!isMobileNative) return;
  try {
    Haptics.impact(style);
  } catch {
    // Ignore on platforms without haptic motor
  }
}

export function hapticNotification(kind: HapticNotification = "success"): void {
  if (!isMobileNative) return;
  try {
    Haptics.notification(kind);
  } catch {
    // Ignore on platforms without haptic motor
  }
}
