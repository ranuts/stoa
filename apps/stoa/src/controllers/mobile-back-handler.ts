import { cleanup, effect, type Signal } from "nsh";
import { BackHandler, isAvailable as isMobileNative } from "nsh/mobile";
import { closeActionMenu, isActionMenuOpen } from "../components/ui/ActionMenu";
import type { AppStore } from "../store/useAppStore";

export interface MobileBackHandlerDeps {
  mobile: boolean;
  store: AppStore;
  pendingPairLink: () => { resolve: (accepted: boolean) => void } | null;
  remoteScreenOpen: Signal<boolean>;
  notificationsOpen: Signal<boolean>;
  settingsDetailOpen: Signal<boolean>;
  closeWorkSheet: () => boolean;
  activeSourcesPanel: Signal<unknown>;
  terminalListOpen: Signal<boolean>;
  remoteModelSheetOpen: Signal<boolean>;
  computerPageOpen: Signal<boolean>;
  voiceRecording: () => boolean;
  handleCancelVoice: () => Promise<void>;
}

/**
 * Registers the Android system Back-button stack sorted strictly descending by `Z_LAYER`.
 */
export function registerMobileBackHandler(deps: MobileBackHandlerDeps): void {
  const { mobile, store } = deps;
  effect(() => {
    if (!mobile || !isMobileNative) return;
    const offBack = BackHandler.on("press", () => {
      // Z_LAYER.PAIR_MODAL (110)
      const link = deps.pendingPairLink();
      if (link) {
        link.resolve(false);
        return true;
      }
      // Z_LAYER.ASK (105)
      const pendingAppr = store.asksInPage() ? null : store.pendingApproval();
      if (pendingAppr) {
        pendingAppr.resolve({ decision: "deny" });
        return true;
      }
      const pendingAsk = store.asksInPage() ? null : store.pendingAskUser();
      if (pendingAsk) {
        pendingAsk.resolve("");
        return true;
      }
      // Z_LAYER.WEB_SETUP (100)
      const pendingWeb = store.pendingWebSetup();
      if (pendingWeb) {
        pendingWeb.resolve("local-only");
        return true;
      }
      // Z_LAYER.ACTION_MENU (95)
      if (isActionMenuOpen()) {
        closeActionMenu();
        return true;
      }
      // Z_LAYER.NOTIFICATIONS (90)
      if (deps.notificationsOpen()) {
        deps.notificationsOpen.set(false);
        return true;
      }
      // Z_LAYER.MODAL (75)
      if (deps.remoteScreenOpen()) {
        deps.remoteScreenOpen.set(false);
        return true;
      }
      if (store.shortcutsOpen()) {
        store.shortcutsOpen.set(false);
        return true;
      }
      if (store.compareModalPrompt() !== null) {
        store.compareModalPrompt.set(null);
        return true;
      }
      // Z_LAYER.PALETTE (70)
      if (store.searchOpen()) {
        store.searchOpen.set(false);
        return true;
      }
      // Z_LAYER.SETTINGS (60)
      if (store.drawerOpen() && deps.settingsDetailOpen()) {
        deps.settingsDetailOpen.set(false);
        return true;
      }
      if (store.drawerOpen()) {
        store.drawerOpen.set(false);
        return true;
      }
      // Z_LAYER.SHEET (50)
      if (deps.closeWorkSheet()) return true;
      if (deps.activeSourcesPanel()) {
        deps.activeSourcesPanel.set(null);
        return true;
      }
      if (deps.terminalListOpen()) {
        deps.terminalListOpen.set(false);
        return true;
      }
      if (deps.remoteModelSheetOpen()) {
        deps.remoteModelSheetOpen.set(false);
        return true;
      }
      // Z_LAYER.PAGE (40)
      if (deps.computerPageOpen()) {
        deps.computerPageOpen.set(false);
        return true;
      }
      // Active voice dictation: Back cancels recording instead of exiting the app
      if (deps.voiceRecording()) {
        void deps.handleCancelVoice();
        return true;
      }
      // Z_LAYER.POPOVER / Z_LAYER.SIDEBAR (30)
      if (store.activePopover() !== null) {
        store.activePopover.set(null);
        return true;
      }
      if (store.sidebarOpen()) {
        store.sidebarOpen.set(false);
        return true;
      }
      return false;
    });
    cleanup(offBack);
  });
}
