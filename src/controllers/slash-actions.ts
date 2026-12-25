import type { SlashCommand } from "../commands";
import type { SettingsTab } from "../components/EngineDrawer";
import { tr } from "../i18n";
import { workspaceScopeName } from "../memory";
import { compactConversationHistory } from "../rag";
import { nextId, openOrCreateEmptyThread, type AppStore } from "../store/useAppStore";
import type { Session } from "../types";

export interface SlashActionContext {
  store: AppStore;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  sendPrompt: (text: string) => void;
  openDrawer: (tab: SettingsTab) => void;
  exportSession: () => void;
  stopEngine: () => void;
  openCompare?: (initialPrompt: string) => void;
  toggleVoice?: () => void;
  showNotice: (msg: string) => void;
}

export function dispatchSlashCommand(
  cmd: SlashCommand,
  trailingText: string,
  ctx: SlashActionContext,
): void {
  const { store } = ctx;
  if (cmd.skillPrompt) {
    if (trailingText.trim()) {
      store.draft.set("");
      ctx.sendPrompt(`${cmd.skillPrompt}${trailingText.trim()}`);
    } else {
      store.draft.set(cmd.skillPrompt);
    }
    return;
  }

  store.draft.set("");
  if (cmd.id === "new") {
    openOrCreateEmptyThread(store);
    return;
  }
  if (cmd.id === "web") {
    store.webSearchEnabled.update((v) => !v);
    ctx.showNotice(store.webSearchEnabled() ? "Web Search: ON" : "Web Search: OFF");
    return;
  }
  if (cmd.id === "clear") {
    ctx.updateSession(store.activeSession().id, (s) => ({ ...s, messages: [] }));
    ctx.showNotice(tr(store.locale(), "notices.clearedThread"));
    return;
  }
  if (cmd.id === "compact") {
    const cur = store.activeSession();
    const compacted = compactConversationHistory(cur.messages, 1000, 4);
    ctx.updateSession(cur.id, (s) => ({ ...s, messages: compacted }));
    ctx.showNotice(tr(store.locale(), "notices.compactedHistory", { count: compacted.length }));
    return;
  }
  if (cmd.id === "thinking") {
    store.enableThinking.update((v) => !v);
    ctx.showNotice(store.enableThinking() ? "Thinking: ON" : "Thinking: OFF");
    return;
  }
  if (cmd.id === "remember") {
    const fact = trailingText.trim();
    if (!fact) {
      ctx.showNotice(tr(store.locale(), "notices.memoryUsageHint"));
      return;
    }
    const scope = workspaceScopeName(store.workspaceDir());
    store.memories.update((list) => [
      { id: nextId("mem"), content: fact, enabled: true, createdAt: Date.now(), scope },
      ...list.filter((m) => m.content !== fact),
    ]);
    ctx.showNotice(tr(store.locale(), "notices.memorySaved", { scope }));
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
    ctx.exportSession();
    return;
  }
  if (cmd.id === "stop") {
    ctx.stopEngine();
  }
}
