import type { SlashCommand } from "../commands";
import type { SettingsTab } from "../components/EngineDrawer";
import { compactConversationHistory } from "../rag";
import { makeSession, type AppStore } from "../store/useAppStore";
import type { Session } from "../types";

export interface SlashActionContext {
  store: AppStore;
  updateSession: (id: string, fn: (s: Session) => Session) => void;
  sendPrompt: (text: string) => void;
  openDrawer: (tab: SettingsTab) => void;
  exportSession: () => void;
  stopEngine: () => void;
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
    const s = makeSession();
    store.sessions.set([s, ...store.sessions()]);
    store.activeSessionId.set(s.id);
    return;
  }
  if (cmd.id === "web") {
    store.webSearchEnabled.update((v) => !v);
    ctx.showNotice(store.webSearchEnabled() ? "Web Search: ON" : "Web Search: OFF");
    return;
  }
  if (cmd.id === "clear") {
    ctx.updateSession(store.activeSession().id, (s) => ({ ...s, messages: [] }));
    ctx.showNotice(store.locale() === "zh" ? "已清空当前会话" : "Cleared thread");
    return;
  }
  if (cmd.id === "compact") {
    const cur = store.activeSession();
    const compacted = compactConversationHistory(cur.messages, 1000, 4);
    ctx.updateSession(cur.id, (s) => ({ ...s, messages: compacted }));
    ctx.showNotice(
      store.locale() === "zh"
        ? `已压缩历史至 ${compacted.length} 条消息`
        : `Compacted history to ${compacted.length} messages`,
    );
    return;
  }
  if (cmd.id === "thinking") {
    store.enableThinking.update((v) => !v);
    ctx.showNotice(store.enableThinking() ? "Thinking: ON" : "Thinking: OFF");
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
