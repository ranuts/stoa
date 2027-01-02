import type { ShowNotice } from "../notice-duration";
import { batch, cleanup, effect, signal, untracked } from "nsh";
import { randomHex } from "../gateway-credentials";
import { tr } from "../i18n";
import { type askComputer, UnconfirmedError } from "../remote-client";
import type { AppStore } from "../store/useAppStore";

/** Hooks of a project may run its tests before a commit. */
const REPORT_TIMEOUT_MS = 10 * 60_000;
const OPEN_TIMEOUT_MS = 60_000;
/** The computer answers through its next state, so silence is the only sign of a lost request. */
const LIST_TIMEOUT_MS = 20_000;

type Command = Parameters<typeof askComputer>[1];

/** What a paired phone has the computer do to its own threads and files. */
export function createComputerRequests(opts: {
  store: AppStore;
  showNotice: ShowNotice;
  /** A conversation of the terminal is a thread now. */
  onOpened: (id: string) => void;
  send: typeof askComputer;
}) {
  const { store } = opts;
  const openingId = signal<string | null>(null);
  // Reuse stable requestIds across retries of unconfirmed write commands
  const pendingRequestIds = new Map<string, string>();

  const clearPendingFor = (about?: string) => {
    if (!about) {
      pendingRequestIds.clear();
      return;
    }
    const marker = `:${about}:`;
    for (const k of pendingRequestIds.keys()) {
      if (k.includes(marker)) pendingRequestIds.delete(k);
    }
  };

  effect(() => {
    // Switching or unpairing desktop invalidates all previous unconfirmed write IDs
    void store.remoteDesktop()?.url;
    pendingRequestIds.clear();
  });

  const forget = (about: string) =>
    batch(() => {
      store.awaitedReports.update((all) => all.filter((a) => a !== about));
      store.unconfirmedReports.update((all) => all.filter((a) => a !== about));
    });

  /** `about` is the thread or reply, to which the computer's report belongs. */
  function ask(about: string, command: Command): void {
    const cfg = store.remoteDesktop();
    if (!cfg) return;
    // To a computer that was out of reach already, nothing can have got through
    const wasConnected = untracked(store.remoteConnected);
    const isWrite =
      command.type === "undo_work" ||
      command.type === "merge_copy" ||
      command.type === "discard_copy" ||
      command.type === "commit_work";
    const discriminator =
      command.type === "undo_work"
        ? command.path ?? "*"
        : command.type === "commit_work"
          ? `${command.branch}:${command.opensPr ? "1" : "0"}:${command.indexToken ?? ""}:${command.message.slice(0, 64)}`
          : "";
    const key = `${cfg.url}:${about}:${command.type}:${discriminator}`;
    const withId = isWrite
      ? {
          ...command,
          requestId: pendingRequestIds.get(key) ?? (() => {
            const id = randomHex(16);
            pendingRequestIds.set(key, id);
            return id;
          })(),
        }
      : command;
    batch(() => {
      forget(about);
      store.awaitedReports.update((all) => [...all, about]);
    });
    void opts
      .send(cfg, withId)
      .then(() => {
        if (isWrite) pendingRequestIds.delete(key);
      })
      .catch((err) => {
        if (store.remoteDesktop()?.url !== cfg.url) {
          if (isWrite) pendingRequestIds.delete(key);
          return;
        }
        if (err instanceof UnconfirmedError && wasConnected) {
          // The report was faster
          if (!store.awaitedReports().includes(about)) {
            if (isWrite) pendingRequestIds.delete(key);
            return;
          }
          // What came of it is told with the next state, if it arrived; keep requestId for safe retry
          batch(() => {
            forget(about);
            store.unconfirmedReports.update((all) => [...all, about]);
          });
          opts.showNotice(tr(store.locale(), "remoteProblem.notConfirmedYet"));
          return;
        }
        if (isWrite) pendingRequestIds.delete(key);
        forget(about);
        opts.showNotice(err instanceof Error ? err.message : String(err), true);
      });
  }

  for (const reports of [store.awaitedReports, store.unconfirmedReports]) {
    effect(() => {
      if (reports().length === 0) return;
      const timer = setTimeout(() => {
        for (const about of untracked(reports)) clearPendingFor(about);
        reports.set([]);
      }, REPORT_TIMEOUT_MS);
      cleanup(() => clearTimeout(timer));
    });
  }
  effect(() => {
    const id = openingId();
    if (id === null) return;
    const isThere = store.sessions().some((s) => s.id === id);
    // Told why not, it is no longer awaited
    if (!isThere && [...store.awaitedReports(), ...store.unconfirmedReports()].includes(id)) return;
    untracked(() => {
      openingId.set(null);
      if (isThere) opts.onOpened(id);
    });
  });
  effect(() => {
    const id = openingId();
    if (id === null) return;
    const timer = setTimeout(() => {
      forget(id);
      opts.showNotice(tr(store.locale(), "terminal.listFailed"), true);
    }, OPEN_TIMEOUT_MS);
    cleanup(() => clearTimeout(timer));
  });
  effect(() => {
    if (store.remoteDesktop() === null || store.terminalSessions().state !== "loading") return;
    const timer = setTimeout(
      () => store.terminalSessions.update((now) => ({ ...now, state: "failed" })),
      LIST_TIMEOUT_MS,
    );
    cleanup(() => clearTimeout(timer));
  });

  let listNonce = 0;

  return {
    ask,
    clearPendingFor,
    openingId,
    listTerminal: (): void => {
      const cfg = store.remoteDesktop();
      if (!cfg) return;
      const nonce = ++listNonce;
      store.terminalSessions.update((now) => ({ ...now, state: "loading" }));
      void opts.send(cfg, { type: "list_terminal_sessions" }).catch(() => {
        if (nonce === listNonce && store.remoteDesktop()?.url === cfg.url) {
          store.terminalSessions.update((now) => ({ ...now, state: "failed" }));
        }
      });
    },
    openTerminal: (id: string): void => {
      ask(id, { type: "open_terminal_session", sessionId: id });
      openingId.set(id);
    },
  };
}
