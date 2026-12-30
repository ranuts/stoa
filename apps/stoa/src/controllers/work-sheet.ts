import { cleanup, computed, effect, signal, untracked } from "nsh";
import { messageWork } from "../message-work";
import type { requestRemoteWork } from "../remote-client";
import type { AppStore } from "../store/useAppStore";
import type { ArtifactItem, MessageWork } from "../types";

export type WorkSheetView =
  | { kind: "changes"; path?: string }
  /** Only the form for a commit. */
  | { kind: "commit" }
  | { kind: "artifact"; artifact: ArtifactItem };

/** The changed file a link means. A link may be relative where the change is not, or the reverse. */
function matchPath(paths: string[], link: string): string | undefined {
  const clean = (p: string) => p.replace(/\\/g, "/").replace(/^\.\//, "");
  const isAbsolute = (p: string) => /^(\/|[A-Za-z]:\/)/.test(p);
  const wanted = clean(link);
  const exact = paths.find((p) => clean(p) === wanted);
  if (exact) return exact;
  const ends = paths.filter((p) => {
    const path = clean(p);
    if (isAbsolute(path) === isAbsolute(wanted)) return false;
    return isAbsolute(path) ? path.endsWith(`/${wanted}`) : wanted.endsWith(`/${path}`);
  });
  return new Set(ends).size === 1 ? ends[0] : undefined;
}

interface Opened {
  sessionId: string;
  /** The reply the content belongs to; null for a code block, which carries its own. */
  messageId: string | null;
  view: WorkSheetView;
}

export type WorkSheetStatus = "ready" | "loading" | "offline" | "failed";

/** The computer answers through its next state, so silence is the only sign of a lost request. */
const REPLY_TIMEOUT_MS = 15_000;

/** What a reply changed or made, opened on a phone or the web. A paired phone asks the computer for it. */
export function createWorkSheet(opts: {
  store: AppStore;
  /** The threads shown are a computer's, not this device's own. */
  isMirroring: () => boolean;
  requestWork: typeof requestRemoteWork;
}) {
  const { store, isMirroring } = opts;
  const opened = signal<Opened | null>(null);
  const hasFailed = signal(false);
  /** The computer stops sending a reply's content once others are opened. */
  const received = signal<{ messageId: string; work: MessageWork } | null>(null);

  /** A commit message that was changed. It outlives the page, since a hook may refuse the commit. */
  const commitDraft = signal<string | null>(null);
  const draftFor = signal<string | null>(null);
  const committed = computed(() => {
    const now = store.workActions()[draftFor() ?? ""];
    return now ? `${draftFor()}:${now.done?.hash ?? ""}` : null;
  });
  // The page is closed when the commit goes through
  let earlier: string | null = null;
  effect(() => {
    const now = committed();
    if (now === null || now === earlier) return;
    const isSameReply = earlier?.split(":")[0] === now.split(":")[0];
    earlier = now;
    if (isSameReply) untracked(() => commitDraft.set(null));
  });

  /** What the computer is undoing, by reply: one file, or all of them. It goes on while the page is closed. */
  const undoing = signal<Record<string, { path?: string }>>({});
  effect(() => {
    const awaited = store.awaitedReports();
    const now = untracked(undoing);
    const left = Object.entries(now).filter(([id]) => awaited.includes(id));
    if (left.length < Object.keys(now).length) undoing.set(Object.fromEntries(left));
  });

  const message = computed(() => {
    const o = opened();
    if (!o?.messageId) return null;
    const session = store.sessions().find((s) => s.id === o.sessionId);
    return session?.messages.find((m) => m.id === o.messageId) ?? null;
  });
  const sent = computed(() => message()?.work ?? null);
  const work = computed((): MessageWork | null => {
    const m = message();
    if (!isMirroring()) return m ? messageWork(m) : null;
    const last = received();
    return sent() ?? (last && last.messageId === opened()?.messageId ? last.work : null);
  });
  const isMissing = computed(() => Boolean(opened()?.messageId) && work() === null);
  const status = (): WorkSheetStatus => {
    // The form needs no diffs, and those may take longer or be too long to send
    if (opened()?.view.kind === "commit" && store.workActions()[opened()?.messageId ?? ""]) return "ready";
    if (!isMissing()) return "ready";
    // The reply itself may be missing here too: the computer sends it along with its work
    if (hasFailed() || !isMirroring()) return "failed";
    return store.remoteConnected() ? "loading" : "offline";
  };

  effect(() => {
    const now = sent();
    const id = opened()?.messageId;
    if (now && id) received.set({ messageId: id, work: now });
  });
  effect(() => {
    const o = opened();
    if (o && o.sessionId !== store.activeSessionId()) opened.set(null);
  });
  effect(() => {
    const o = opened();
    const cfg = store.remoteDesktop();
    if (!o?.messageId || !cfg || !isMirroring() || !isMissing() || hasFailed() || !store.remoteConnected()) return;
    let isStale = false;
    const fail = () => {
      if (!isStale) hasFailed.set(true);
    };
    const timer = setTimeout(fail, REPLY_TIMEOUT_MS);
    cleanup(() => {
      isStale = true;
      clearTimeout(timer);
    });
    void opts.requestWork(cfg, o.sessionId, o.messageId).catch(fail);
  });

  /** What is here may be older than what can be done with it now. */
  const refresh = (messageId: string) => {
    const cfg = store.remoteDesktop();
    if (!cfg || !isMirroring() || !store.remoteConnected()) return;
    void opts.requestWork(cfg, store.activeSessionId(), messageId).catch(() => undefined);
  };
  const open = (messageId: string | null, view: WorkSheetView) => {
    if (messageId !== draftFor()) commitDraft.set(null);
    draftFor.set(messageId);
    hasFailed.set(false);
    opened.set({ sessionId: store.activeSessionId(), messageId, view });
    if (messageId && view.kind !== "artifact" && work() !== null) refresh(messageId);
  };

  return {
    view: () => opened()?.view ?? null,
    /** The reply it is about. */
    reply: (): { sessionId: string; messageId: string } | null => {
      const o = opened();
      return o?.messageId ? { sessionId: o.sessionId, messageId: o.messageId } : null;
    },
    /** What the computer lets the phone do with it; null while that is not known. */
    actions: () => (isMirroring() ? (store.workActions()[opened()?.messageId ?? ""] ?? null) : null),
    isBusy: () => store.awaitedReports().includes(opened()?.messageId ?? ""),
    startUndo: (path?: string) => {
      const id = opened()?.messageId;
      if (id) undoing.update((all) => ({ ...all, [id]: { path } }));
    },
    isUndoing: (path: string): boolean => {
      const id = opened()?.messageId ?? "";
      const asked = undoing()[id];
      if (!asked || !store.remoteConnected() || !store.awaitedReports().includes(id)) return false;
      return (asked.path ?? path) === path;
    },
    isLocked: () => isMirroring() && store.remotePermissionLocked(),
    work,
    status,
    openChanges: (messageId: string, path?: string) => open(messageId, { kind: "changes", path }),
    openCommit: (messageId: string) => open(messageId, { kind: "commit" }),
    commitDraft,
    /** Without a reply's id the artifact's own content is shown. */
    openArtifact: (artifact: ArtifactItem, messageId?: string) =>
      open(messageId ?? null, { kind: "artifact", artifact }),
    /** Opens the newest change of a file a reply links to; false when no reply here changed it. */
    openFile: (path: string): boolean => {
      const replies = [...store.activeSession().messages].reverse();
      const found = matchPath(
        replies.flatMap((m) => (m.deliverables ?? []).map((d) => d.path)),
        path,
      );
      const reply = replies.find((m) => m.deliverables?.some((d) => d.path === found));
      if (reply) {
        open(reply.id, { kind: "changes", path: found });
        return true;
      }
      return false;
    },
    retry: () => hasFailed.set(false),
    close: (): boolean => {
      if (!opened()) return false;
      opened.set(null);
      return true;
    },
  };
}

export type WorkSheetController = ReturnType<typeof createWorkSheet>;
