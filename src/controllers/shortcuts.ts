import type { SettingsTab } from "../components/EngineDrawer";
import { openOrCreateEmptyThread, type AppStore } from "../store/useAppStore";

export interface GlobalShortcutContext {
  store: AppStore;
  openDrawer: (tab: SettingsTab) => void;
  chooseWorkspaceDir: () => void;
  focusComposer: () => void;
  showNotice: (msg: string) => void;
  abortGeneration: () => void;
}

export function handleGlobalKeyDown(
  e: { key: string; modifiers: { platform: boolean; control: boolean; shift: boolean } },
  ctx: GlobalShortcutContext,
): void {
  const { store } = ctx;
  const mod = e.modifiers.platform || e.modifiers.control;
  const key = e.key.toLowerCase();

  if (mod && key === "k" && !e.modifiers.shift) {
    store.searchOpen.update((v) => !v);
    return;
  }
  if (mod && key === "n") {
    openOrCreateEmptyThread(store);
    ctx.focusComposer();
    return;
  }
  if (mod && (key === "l" || key === "/")) {
    store.mainView.set("chat");
    ctx.focusComposer();
    return;
  }
  if (mod && key === "\\") {
    store.sidebarOpen.update((v) => !v);
    return;
  }
  if (mod && key === ",") {
    ctx.openDrawer("general");
    return;
  }
  if (mod && key === "m") {
    ctx.openDrawer("models");
    return;
  }
  if (mod && key === "o") {
    ctx.chooseWorkspaceDir();
    return;
  }
  if (mod && key === "t") {
    store.enableThinking.update((v) => !v);
    ctx.showNotice(store.enableThinking() ? "Thinking: ON" : "Thinking: OFF");
    return;
  }
  if (mod && e.modifiers.shift && key === "w") {
    store.webSearchEnabled.update((v) => !v);
    ctx.showNotice(store.webSearchEnabled() ? "Web Search: ON" : "Web Search: OFF");
    return;
  }
  if (e.key === "Escape") {
    if (store.pendingApproval()) {
      store.pendingApproval()?.resolve({ decision: "deny" });
    } else if (store.pendingAskUser()) {
      store.pendingAskUser()?.resolve("User dismissed the prompt.");
    } else if (store.pendingWebSetup()) {
      store.pendingWebSetup()?.resolve("local-only");
    } else if (store.searchOpen()) {
      store.searchOpen.set(false);
    } else if (store.plusMenuOpen()) {
      store.plusMenuOpen.set(false);
    } else if (store.modelMenuOpen()) {
      store.modelMenuOpen.set(false);
    } else if (store.permMenuOpen()) {
      store.permMenuOpen.set(false);
    } else if (store.drawerOpen()) {
      store.drawerOpen.set(false);
    } else if (store.isGenerating()) {
      ctx.abortGeneration();
    }
  }
}
