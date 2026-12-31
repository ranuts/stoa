import type { SlashCommand } from "../commands";
import type { SettingsTab } from "../components/EngineDrawer";
import { tr } from "../i18n";
import { scopeCovers, scopeLabel, workspaceScopeName } from "../harness/memory";
import { compactSession } from "../harness/rag";
import { nextId, openOrCreateEmptyThread, type AppStore } from "../store/useAppStore";
import type { Session } from "../types";

export interface SlashActionContext {
  store: AppStore;
  /** The thread the command belongs to; a queued command may run while another thread is open. */
  sessionId: string;
  workspaceDir: string;
  /** False for a queued or remote command: what is in the composer then belongs to something else. */
  fromComposer: boolean;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  sendPrompt: (text: string) => void;
  openDrawer: (tab: SettingsTab) => void;
  exportSession: (sessionId: string) => void;
  stopEngine: () => void;
  openCompare?: (initialPrompt: string) => void;
  toggleVoice?: () => void;
  showNotice: (msg: string, isFailure?: boolean) => void;
  offerUndo: (text: string, undo: () => void) => void;
}

export function dispatchSlashCommand(
  cmd: SlashCommand,
  trailingText: string,
  ctx: SlashActionContext,
): void {
  const { store } = ctx;
  if (cmd.skillPrompt) {
    if (trailingText.trim()) {
      if (ctx.fromComposer) store.draft.set("");
      ctx.sendPrompt(`${cmd.skillPrompt}${trailingText.trim()}`);
    } else if (ctx.fromComposer || !store.draft().trim()) {
      store.draft.set(cmd.skillPrompt);
    }
    return;
  }

  if (ctx.fromComposer) store.draft.set("");
  if (cmd.id === "new") {
    openOrCreateEmptyThread(store);
    return;
  }
  if (cmd.id === "web") {
    store.webSearchEnabled.update((v) => !v);
    ctx.showNotice(
      tr(store.locale(), store.webSearchEnabled() ? "shortcuts.webSearchOn" : "shortcuts.webSearchOff"),
    );
    return;
  }
  if (cmd.id === "clear") {
    const cur = store.sessions().find((s) => s.id === ctx.sessionId);
    if (!cur) return;
    // The end of a running reply would be written to a message that is no longer there
    if (ctx.fromComposer && (store.runningIds().includes(cur.id) || store.startingIds().includes(cur.id))) {
      ctx.sendPrompt("/clear");
      return;
    }
    // Emptied unread, it would be saved over what is on disk, with nothing to undo it from
    if (cur.messagesLoaded === false) {
      ctx.showNotice(tr(store.locale(), "notices.threadReadFailed"), true);
      return;
    }
    const cleared = cur.messages;
    if (cleared.length === 0) return;
    ctx.updateSession(cur.id, (s) => ({ ...s, messages: [] }));
    ctx.offerUndo(tr(store.locale(), "notices.clearedThread"), () =>
      ctx.updateSession(cur.id, (s) => ({ ...s, messages: [...cleared, ...s.messages] })),
    );
    return;
  }
  if (cmd.id === "compact") {
    const cur = store.sessions().find((s) => s.id === ctx.sessionId);
    if (!cur || cur.messagesLoaded === false) return;
    const compacted = compactSession(cur);
    if (compacted !== cur) ctx.updateSession(cur.id, (s) => compactSession(s));
    ctx.showNotice(
      tr(store.locale(), compacted === cur ? "notices.nothingToCompact" : "notices.contextCompacted"),
    );
    return;
  }
  if (cmd.id === "thinking") {
    const nextOn = !store.enableThinking();
    store.enableThinking.set(nextOn);
    store.reasoningEffort.set(nextOn ? "high" : "none");
    ctx.showNotice(
      tr(store.locale(), nextOn ? "shortcuts.thinkingOn" : "shortcuts.thinkingOff"),
    );
    return;
  }
  if (cmd.id === "remember") {
    const fact = trailingText.trim();
    if (!fact) {
      ctx.showNotice(tr(store.locale(), "notices.memoryUsageHint"));
      return;
    }
    const scope = workspaceScopeName(ctx.workspaceDir);
    store.memories.update((list) => [
      { id: nextId("mem"), content: fact, enabled: true, createdAt: Date.now(), scope },
      ...list.filter((m) => m.content !== fact || !scopeCovers(m.scope, scope)),
    ]);
    ctx.showNotice(tr(store.locale(), "notices.memorySaved", { scope: scopeLabel(scope) }));
    return;
  }
  if (cmd.id === "compare") {
    ctx.openCompare?.(trailingText.trim());
    return;
  }
  if (cmd.id === "voice") {
    ctx.toggleVoice?.();
    return;
  }
  if (cmd.id === "models") {
    ctx.openDrawer("models");
    return;
  }
  if (cmd.id === "export") {
    ctx.exportSession(ctx.sessionId);
    return;
  }
  if (cmd.id === "stop") {
    ctx.stopEngine();
  }
}
