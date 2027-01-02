import { Clipboard, keymap } from "nsh";
import { stripLeakedToolCalls } from "../harness/turn-prompts";
import { closeActionMenu, isActionMenuOpen } from "../components/ui/ActionMenu";
import type { SettingsTab } from "../components/EngineDrawer";
import { tr } from "../i18n";
import { isDesktopPlatform } from "../platform";
import { groupTasks } from "../task-state";
import { openOrCreateEmptyThread, type AppStore } from "../store/useAppStore";

export interface GlobalShortcutContext {
  store: AppStore;
  openDrawer: (tab: SettingsTab) => void;
  /** Resolves with whether it is on now, or null when the paired computer could not be told. */
  toggleWebSearch: () => Promise<boolean | null>;
  chooseWorkspaceDir: () => void;
  focusComposer: () => void;
  selectSession: (id: string) => void;
  /** Deletes at once; the notice that follows offers to undo it. */
  deleteActiveSession?: () => void;
  /** Opens a new native desktop window (`⌘⇧N`). */
  onNewWindow?: () => void;
  /** Toggles the integrated Terminal tab in the Right Dock (`⌘J`). */
  onToggleTerminalTab?: () => void;
  /** Switches directly to an open tab by 0-based index (`⌘1`–`⌘6`). */
  onSelectTabIndex?: (idx: number) => void;
  /** Whether a page that only the app knows of lies over the conversation. */
  isCovered?: () => boolean;
  showNotice: (msg: string) => void;
  abortGeneration: () => void;
  dismissNotifications?: () => boolean;
  dismissRemoteScreen?: () => boolean;
  dismissSourcesDrawer?: () => boolean;
  dismissWorkSheet?: () => boolean;
  /** Closes the sidebar or a page that only a phone lays over the conversation. */
  dismissPhonePage?: () => boolean;
}

export function dismissTopOverlayOrAbort(ctx: GlobalShortcutContext): void {
  const { store } = ctx;
  // There a request is part of the item's page, so Esc only answers it when nothing is on top
  const isRunningItemShown = store.mainView() === "chat" && store.isOpenRunning();
  // Another conversation may be asking
  const isAskShown = (store.pendingApproval() ?? store.pendingAskUser())?.sessionId === store.activeSessionId();
  if (store.pendingApproval() && !store.asksInPage()) {
    store.pendingApproval()?.resolve({ decision: "deny" });
  } else if (store.pendingAskUser() && !store.asksInPage()) {
    store.pendingAskUser()?.resolve("User dismissed the prompt.");
  } else if (store.pendingWebSetup()) {
    store.pendingWebSetup()?.resolve("local-only");
  } else if (isActionMenuOpen()) {
    closeActionMenu();
    return;
  } else if (ctx.dismissNotifications?.()) {
    return;
  } else if (store.compareModalPrompt() !== null) {
    store.compareModalPrompt.set(null);
  } else if (store.shortcutsOpen()) {
    store.shortcutsOpen.set(false);
  } else if (store.searchOpen()) {
    store.searchOpen.set(false);
    ctx.focusComposer();
  } else if (ctx.dismissRemoteScreen?.()) {
    return;
  } else if (store.activePopover()) {
    store.closePopover();
  } else if (ctx.dismissWorkSheet?.()) {
    return;
  } else if (ctx.dismissSourcesDrawer?.()) {
    return;
  } else if (store.drawerOpen()) {
    if (store.settingsSearchQuery().trim()) {
      store.settingsSearchQuery.set("");
    } else {
      store.drawerOpen.set(false);
    }
  } else if (ctx.dismissPhonePage?.()) {
    return;
  } else if (isAskShown && store.pendingApproval()) {
    if (isRunningItemShown) store.pendingApproval()?.resolve({ decision: "deny" });
  } else if (isAskShown && store.pendingAskUser()) {
    if (isRunningItemShown) store.pendingAskUser()?.resolve("User dismissed the prompt.");
  } else if (store.isOpenRunning() && (!isDesktopPlatform() || isRunningItemShown)) {
    ctx.abortGeneration();
  } else if (store.mainView() === "chat" && store.startingIds().includes(store.activeSessionId())) {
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
      store.drawerOpen.set(false);
      store.searchOpen.set(false);
      store.mainView.set("chat");
      ctx.focusComposer();
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+/",
    () => store.shortcutsOpen.update((v) => !v),
    { when: "always", overFocused: true },
  );
  /** Something else is on screen, so an action on the open conversation would go unseen. */
  const isActiveSessionCovered = () =>
    store.mainView() !== "chat" ||
    store.drawerOpen() ||
    store.searchOpen() ||
    store.shortcutsOpen() ||
    store.quickAskOpen() ||
    store.compareModalPrompt() !== null ||
    store.pendingWebSetup() !== null ||
    isActionMenuOpen() ||
    Boolean(ctx.isCovered?.());
  /** Walks the conversations in the order the sidebar lists them. */
  const step = (by: 1 | -1) => {
    if (store.drawerOpen() || store.searchOpen() || store.shortcutsOpen()) return;
    const g = groupTasks(store.sessions(), store.taskActivity());
    const ids = [...g.waiting, ...g.active, ...g.failed, ...g.done].map((s) => s.id);
    if (ids.length === 0) return;
    const at = ids.indexOf(store.activeSessionId());
    const next = at < 0 ? (by === 1 ? 0 : ids.length - 1) : (at + by + ids.length) % ids.length;
    ctx.selectSession(ids[next]);
  };
  safeBind("ctrl+tab", () => step(1), { when: "always", overFocused: true });
  safeBind("ctrl+shift+tab", () => step(-1), { when: "always", overFocused: true });
  safeBind("mod+\\", () => store.sidebarOpen.update((v) => !v), {
    when: "always",
    overFocused: true,
  });
  safeBind("mod+shift+m", () => ctx.openDrawer("models"), { when: "always", overFocused: true });
  safeBind(
    "mod+shift+l",
    () => {
      store.togglePopover("model");
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+shift+b",
    () => store.workspacePanelOpen.update((v) => !v),
    { when: "always", overFocused: true },
  );
  if (isDesktopPlatform()) {
    safeBind(
      "mod+shift+n",
      () => ctx.onNewWindow?.(),
      { when: "always", overFocused: true },
    );
    safeBind(
      "mod+j",
      () => ctx.onToggleTerminalTab?.(),
      { when: "always", overFocused: true },
    );
    for (let idx = 0; idx < 6; idx++) {
      safeBind(
        `mod+${idx + 1}`,
        () => ctx.onSelectTabIndex?.(idx),
        { when: "always", overFocused: true },
      );
    }
  }
  safeBind("mod+o", () => ctx.chooseWorkspaceDir(), { when: "always", overFocused: true });
  safeBind(
    "mod+t",
    () => {
      const nextOn = !store.enableThinking();
      store.enableThinking.set(nextOn);
      store.reasoningEffort.set(nextOn ? "high" : "none");
      ctx.showNotice(
        tr(store.locale(), nextOn ? "shortcuts.thinkingOn" : "shortcuts.thinkingOff"),
      );
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+shift+w",
    () => {
      void ctx.toggleWebSearch().then((isOn) => {
        if (isOn !== null) ctx.showNotice(tr(store.locale(), isOn ? "shortcuts.webSearchOn" : "shortcuts.webSearchOff"));
      });
    },
    { when: "always", overFocused: true },
  );
  safeBind(
    "mod+shift+c",
    () => {
      const msgs = store.activeSession().messages;
      for (let i = msgs.length - 1; i >= 0; i--) {
        if (msgs[i].role === "assistant" && msgs[i].content.trim()) {
          void Clipboard.writeText(stripLeakedToolCalls(msgs[i].content)).then(() => {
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
      if (isActiveSessionCovered()) return;
      ctx.deleteActiveSession?.();
      ctx.focusComposer();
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
