import { expect, test } from "nsh/test";
import { closeActionMenu, isActionMenuOpen, openActionMenu } from "./components/ui/ActionMenu";
import { isSwipeDownDismiss, Z_LAYER } from "./components/ui/layers";
import { formatEnvCommand, formatShortcut } from "./platform";
import { createAppStore } from "./store/useAppStore";

test("Z_LAYER maintains strict ascending overlay stacking order", () => {
  expect(Z_LAYER.POPOVER).toBeLessThan(Z_LAYER.SHEET);
  expect(Z_LAYER.SHEET).toBeLessThan(Z_LAYER.PALETTE);
  expect(Z_LAYER.PALETTE).toBeLessThan(Z_LAYER.MODAL);
  expect(Z_LAYER.MODAL).toBeLessThan(Z_LAYER.ACTION_MENU);
  expect(Z_LAYER.ACTION_MENU).toBeLessThan(Z_LAYER.TOAST);
});

test("isSwipeDownDismiss triggers only on non-cancelled vertical downward gesture past threshold", () => {
  expect(isSwipeDownDismiss({ translation: { x: 10, y: 80 } })).toBe(true);
  expect(isSwipeDownDismiss({ translation: { x: 0, y: 40 } })).toBe(false);
  expect(isSwipeDownDismiss({ cancelled: true, translation: { x: 0, y: 120 } })).toBe(false);
  expect(isSwipeDownDismiss({ translation: { x: 100, y: 80 } })).toBe(false);
});

test("openActionMenu / closeActionMenu manage global menu state and ignore empty items", () => {
  closeActionMenu();
  expect(isActionMenuOpen()).toBe(false);
  openActionMenu({ items: [] });
  expect(isActionMenuOpen()).toBe(false);
  openActionMenu({
    title: "Actions",
    items: [{ label: "Copy", onSelect: () => {} }],
    anchor: { x: 120, y: 80 },
  });
  expect(isActionMenuOpen()).toBe(true);
  closeActionMenu();
  expect(isActionMenuOpen()).toBe(false);
});

test("store activePopover keeps composer popovers strictly mutually exclusive", () => {
  const store = createAppStore(false);
  expect(store.activePopover()).toBeNull();
  store.togglePopover("model");
  expect(store.activePopover()).toBe("model");
  store.togglePopover("perm");
  expect(store.activePopover()).toBe("perm");
  store.openPopover("controls");
  expect(store.activePopover()).toBe("controls");
  store.togglePopover("controls");
  expect(store.activePopover()).toBeNull();
  store.openPopover("plus");
  store.closePopover();
  expect(store.activePopover()).toBeNull();
});

test("formatShortcut adapts macOS symbols to Windows/Linux including Backspace", () => {
  expect(formatShortcut("⌘⇧⌫", "macos")).toBe("⌘⇧⌫");
  expect(formatShortcut("⌘⇧⌫", "windows")).toBe("Ctrl+Shift+Backspace");
  expect(formatShortcut("⌃K", "linux")).toBe("Ctrl+K");
});

test("formatEnvCommand produces POSIX syntax on Unix and PowerShell syntax on Windows", () => {
  expect(
    formatEnvCommand({ ANTHROPIC_BASE_URL: "http://127.0.0.1:4318", ANTHROPIC_API_KEY: "tok" }, "claude", "macos"),
  ).toBe("ANTHROPIC_BASE_URL=http://127.0.0.1:4318 ANTHROPIC_API_KEY=tok claude");
  expect(
    formatEnvCommand({ ANTHROPIC_BASE_URL: "http://127.0.0.1:4318", ANTHROPIC_API_KEY: "tok'1" }, "claude", "windows"),
  ).toBe("$env:ANTHROPIC_BASE_URL='http://127.0.0.1:4318'; $env:ANTHROPIC_API_KEY='tok''1'; claude");
});
