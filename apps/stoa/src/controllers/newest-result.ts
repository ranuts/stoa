import { cleanup, computed, effect, lifecycle, signal, untracked } from "nsh";
import { messageWork } from "../message-work";
import type { requestRemoteWork } from "../remote-client";
import type { AppStore } from "../store/useAppStore";
import type { ChatMessage, MessageWork } from "../types";

/** While a commit is offered: somebody at the computer may commit, undo or switch the branch. */
const RECHECK_MS = 60_000;
/** An older computer, or a lost request, never answers in full. */
const ASKING_MS = 8_000;

/** What the newest reply of the open thread changed, ready before anybody asks: its card shows all of it at once. */
export function createNewestResult(opts: {
  store: AppStore;
  /** The threads shown are a computer's, not this device's own. */
  isMirroring: () => boolean;
  requestWork: typeof requestRemoteWork;
}) {
  const { store, isMirroring } = opts;
  const reply = computed((): ChatMessage | null => {
    if (store.isOpenRunning()) return null;
    const last = store.activeSession().messages.at(-1);
    return last?.role === "assistant" && last.deliverables?.length ? last : null;
  });
  const id = computed(() => reply()?.id ?? null);
  /** The computer stops sending a reply's content once others are opened. */
  const received = signal<{ id: string; work: MessageWork } | null>(null);
  effect(() => {
    const r = reply();
    if (r?.work && isMirroring()) received.set({ id: r.id, work: r.work });
  });

  const isReachable = computed(() => isMirroring() && store.remoteConnected() && lifecycle() === "active");
  /** The same reply can get other files: some are undone, or an earlier version is shown. */
  const files = computed(() => (reply()?.deliverables ?? []).map((d) => `${d.path}:${Boolean(d.undone)}`).join("\n"));
  const ask = (actionsOnly = false) => {
    const messageId = id();
    const cfg = store.remoteDesktop();
    if (!messageId || !cfg) return;
    // Without an answer the card stays as short as it is, and opening the changes asks again
    void opts.requestWork(cfg, store.activeSessionId(), messageId, actionsOnly).catch(() => undefined);
  };
  /** The reply that was asked about long enough ago. */
  const givenUp = signal<string | null>(null);
  // Again whenever the phone is back: at the computer it may have been committed meanwhile
  effect(() => {
    const messageId = id();
    files();
    if (!messageId || !store.remoteDesktop() || !isReachable()) return;
    if (untracked(givenUp) === messageId) givenUp.set(null);
    untracked(() => ask());
    const timer = setTimeout(() => givenUp.set(messageId), ASKING_MS);
    cleanup(() => clearTimeout(timer));
  });
  const actions = () => (isMirroring() ? (store.workActions()[id() ?? ""] ?? null) : null);
  const isOffered = computed(() => Boolean(actions()?.offer));
  effect(() => {
    if (!isOffered() || !isReachable()) return;
    const timer = setInterval(() => ask(true), RECHECK_MS);
    cleanup(() => clearInterval(timer));
  });

  const work = computed((): MessageWork | null => {
    const r = reply();
    if (!r) return null;
    if (!isMirroring()) return messageWork(r);
    const known = received();
    return r.work ?? (known?.id === r.id ? known.work : null);
  });

  return {
    work,
    /** The computer has not said yet what the reply changed, and what can be done with it. */
    isAsking: () => isReachable() && givenUp() !== id() && (work() === null || actions() === null),
    /** What the computer lets the phone do with it; null while that is not known. */
    actions,
    isLocked: () => isMirroring() && store.remotePermissionLocked(),
    /** The computer is at it. */
    isBusy: () => store.remoteConnected() && store.awaitedReports().includes(id() ?? ""),
  };
}

export type NewestResult = ReturnType<typeof createNewestResult>;
