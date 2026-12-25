import { Clipboard, keymap } from "nsh";
import type { SettingsTab } from "../components/EngineDrawer";
import { tr } from "../i18n";
import { openOrCreateEmptyThread, type AppStore } from "../store/useAppStore";

export interface GlobalShortcutContext {
  store: AppStore;
  openDrawer: (tab: SettingsTab) => void;
  chooseWorkspaceDir: () => void;
  focusComposer: () => void;
  deleteActiveSession?: () => void;
  showNotice: (msg: string) => void;
  abortGeneration: () => void;
  dismissNotifications?: () => boolean;
  dismissRemoteScreen?: () => boolean;
  dismissDeviceSwitcher?: () => boolean;
  dismissSourcesDrawer?: () => boolean;
}

export function dismissTopOverlayOrAbort(ctx: GlobalShortcutContext): void {
  const { store } = ctx;
  if (store.pendingApproval()) {
    store.pendingApproval()?.resolve({ decision: "deny" });
  } else if (store.pendingAskUser()) {
    store.pendingAskUser()?.resolve("User dismissed the prompt.");
  } else if (store.pendingWebSetup()) {
    store.pendingWebSetup()?.resolve("local-only");
  } else if (ctx.dismissNotifications?.()) {
    return;
  } else if (store.compareModalPrompt() !== null) {
    store.compareModalPrompt.set(null);
  } else if (store.searchOpen()) {
    store.searchOpen.set(false);
    ctx.focusComposer();
  } else if (ctx.dismissRemoteScreen?.()) {
    return;
  } else if (ctx.dismissDeviceSwitcher?.()) {
    return;
  } else if (store.plusMenuOpen()) {
    store.plusMenuOpen.set(false);
  } else if (store.modelMenuOpen()) {
    store.modelMenuOpen.set(false);
  } else if (store.permMenuOpen()) {
    store.permMenuOpen.set(false);
  } else if (ctx.dismissSourcesDrawer?.()) {
    return;
  } else if (store.drawerOpen()) {
    if (store.settingsSearchQuery().trim()) {
      store.settingsSearchQuery.set("");
    } else {
      store.drawerOpen.set(false);
    }
  } else if (store.isGenerating()) {
    ctx.abortGeneration();
  }
}

/**
 * Registers native NSH `keymap` shortcuts (`when: "always"`) so every app
 * shortcut (`⌘,`, `⌘K`, `⌘N`, `⌘L`, `⌘/`, `Esc`, etc.) works reliably even
 * while a native `<Input>` holds keyboard focus.
 */
export function registerGlobalKeymap(ctx: GlobalShortcutContext): () => void {
  const { store } = ctx;
  const unbinds: Array<() => void> = [];
  const safeBind = (
    keystroke: string,
    handler: () => void,
    opts: { when?: "always" | "notEditing"; overFocused?: boolean } = { when: "always" },
  ) => {
    try {
      unbinds.push(keymap.bind(keystroke, handler, opts));
    } catch {
      // Ignore platform-reserved keystrokes on specific OSes
    }
  };

  safeBind("mod+,", () => ctx.openDrawer("general"), { when: "always", overFocused: true });
  safeBind(
    "mod+k",
    () => {
      const next = !store.searchOpen();
      store.searchOpen.set(next);
      if (!next) ctx.focusComposer();
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+n",
    () => {
      openOrCreateEmptyThread(store);
      ctx.focusComposer();
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+l",
    () => {
      store.mainView.set("chat");
      ctx.focusComposer();
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+/",
    () => {
      store.mainView.set("chat");
      ctx.focusComposer();
    },
    { when: "always", overFocused: true },
  );
  safeBind("mod+\\", () => store.sidebarOpen.update((v) => !v), {
    when: "always",
    overFocused: true,
  });
  safeBind("mod+shift+m", () => ctx.openDrawer("models"), { when: "always", overFocused: true });
  safeBind(
    "mod+shift+l",
    () => {
      store.plusMenuOpen.set(false);
      store.permMenuOpen.set(false);
      store.modelMenuOpen.update((v) => !v);
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+shift+b",
    () => store.workspacePanelOpen.update((v) => !v),
    { when: "always", overFocused: true },
  );
  safeBind("mod+o", () => ctx.chooseWorkspaceDir(), { when: "always", overFocused: true });
  safeBind(
    "mod+t",
    () => {
      store.enableThinking.update((v) => !v);
      ctx.showNotice(
        tr(store.locale(), store.enableThinking() ? "shortcuts.thinkingOn" : "shortcuts.thinkingOff"),
      );
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+shift+w",
    () => {
      store.webSearchEnabled.update((v) => !v);
      ctx.showNotice(
        tr(store.locale(), store.webSearchEnabled() ? "shortcuts.webSearchOn" : "shortcuts.webSearchOff"),
      );
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+shift+c",
    () => {
      const msgs = store.activeSession().messages;
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role === "assistant" && msgs[i].content.trim()) {
          void Clipboard.writeText(msgs[i].content).then(() => {
            ctx.showNotice(tr(store.locale(), "notices.copiedLastReply"));
          });
          return;
        }
      }
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+backspace",
    () => {
      if (ctx.deleteActiveSession) {
        ctx.deleteActiveSession();
        ctx.focusComposer();
      }
    },
    { when: "notEditing" },
  );
  safeBind("escape", () => dismissTopOverlayOrAbort(ctx), { when: "always", overFocused: true });

  return () => {
    for (const off of unbinds) {
      try {
        off();
      } catch {
        // ignore
      }
    }
  };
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
  if (mod && (key === "," || key === "comma")) {
    ctx.openDrawer("general");
    return;
  }
  if (mod && e.modifiers.shift && key === "m") {
    ctx.openDrawer("models");
    return;
  }
  if (mod && e.modifiers.shift && key === "l") {
    store.plusMenuOpen.set(false);
    store.permMenuOpen.set(false);
    store.modelMenuOpen.update((v) => !v);
    return;
  }
  if (mod && e.modifiers.shift && key === "b") {
    store.workspacePanelOpen.update((v) => !v);
    return;
  }
  if (mod && key === "o") {
    ctx.chooseWorkspaceDir();
    return;
  }
  if (mod && key === "t") {
    store.enableThinking.update((v) => !v);
    ctx.showNotice(
      tr(store.locale(), store.enableThinking() ? "shortcuts.thinkingOn" : "shortcuts.thinkingOff"),
    );
    return;
  }
  if (mod && e.modifiers.shift && key === "w") {
    store.webSearchEnabled.update((v) => !v);
    ctx.showNotice(
      tr(store.locale(), store.webSearchEnabled() ? "shortcuts.webSearchOn" : "shortcuts.webSearchOff"),
    );
    return;
  }
  if (e.key === "Escape") {
    dismissTopOverlayOrAbort(ctx);
  }
}
