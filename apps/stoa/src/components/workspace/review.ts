import { batch, signal } from "nsh";
import { hasUndoableBackup } from "../../harness/hitl";
import { tr, type Locale } from "../../i18n";
import { changedFiles, fileEdits, isWriteStep, type ChangedFile } from "../../task-state";
import type { Session, ToolCallRecord } from "../../types";
import { writeDiff } from "../task/ChangedFiles";
import type { DiffComments, LineComment } from "./LineComment";

export interface FileComment extends LineComment {
  path: string;
}

export interface ReviewLine {
  text: string;
  /** Names the line across later changes of the file; null for a note about skipped lines. */
  key: string | null;
  /** Where the line is in the file now; null when that is not known. */
  number: number | null;
}

interface Review {
  comments: FileComment[];
  draft: FileComment | null;
  /** Files opened or closed by hand. */
  open: Record<string, boolean>;
}

const EMPTY: Review = { comments: [], draft: null, open: {} };
/** By conversation, so that switching neither shows nor loses comments. */
const reviews = signal<Record<string, Review>>({});

const SKIPPED = /^ {2}… \((\d+) unchanged lines\)$/;
/** Enough to find the line by; a minified file can be one endless line. */
const MAX_QUOTE_CHARS = 300;

type WriteLine = Pick<ReviewLine, "text" | "number"> & { isNote: boolean };

/** Lines of one write, numbered as the file was after it when the write covers the whole file. */
function writeLines(w: ToolCallRecord): WriteLine[] {
  const diff = writeDiff(w, Infinity);
  if (!diff) return [];
  const whole = w.name === "write_text_file" ? (fileEdits(w)[0]?.after ?? "").split(/\r?\n/) : null;
  let at = 0;
  return diff.split("\n").map((text) => {
    const skipped = SKIPPED.exec(text);
    if (skipped) {
      at += Number(skipped[1]);
      return { text, number: null, isNote: true };
    }
    if (text.startsWith("- ")) return { text, number: null, isNote: false };
    at++;
    return { text, number: whole?.[at - 1] === text.slice(2) ? at : null, isNote: false };
  });
}

export function reviewLines(file: ChangedFile): ReviewLine[] {
  const last = file.writes[file.writes.length - 1];
  return file.writes.flatMap((w) => {
    // A later write moves the lines, and so does undoing this one
    const isCurrent = w === last && hasUndoableBackup(w.id);
    return writeLines(w).map((l, i) => ({
      text: l.text,
      key: l.isNote ? null : `${w.id}:${i}:${l.text}`,
      number: isCurrent ? l.number : null,
    }));
  });
}

/** The same for a diff that a computer sent as text; where the lines are in the file is not known then. */
export function sentReviewLines(messageId: string, path: string, diff: string): ReviewLine[] {
  return diff.split("\n").map((text, i) => ({
    text,
    key: text.startsWith("  … (") ? null : `${messageId}:${path}:${i}`,
    number: null,
  }));
}

/** What the files' diffs depend on, cheap enough to look at on every streamed word. */
export function writesKey(session: Session | null): string {
  return (session?.messages ?? [])
    .flatMap((m) => m.toolCalls ?? [])
    .filter((c) => c.result !== undefined && isWriteStep(c))
    .map((c) => `${c.id}:${hasUndoableBackup(c.id)}`)
    .join("\n");
}

/** Every finished write of the conversation, by file. */
export function sessionWrites(session: Session | null): Map<string, ChangedFile> {
  const byPath = new Map<string, ChangedFile>();
  for (const m of session?.messages ?? []) {
    if (m.filesElsewhere) continue;
    for (const f of changedFiles(m)) {
      const done = f.writes.filter((w) => w.result !== undefined);
      if (done.length === 0) continue;
      byPath.set(f.path, { path: f.path, writes: [...(byPath.get(f.path)?.writes ?? []), ...done] });
    }
  }
  return byPath;
}

export function reviewOf(sessionId: string): Review {
  return reviews()[sessionId] ?? EMPTY;
}

function update(sessionId: string, change: (r: Review) => Partial<Review>) {
  reviews.update((all) => {
    const now = all[sessionId] ?? EMPTY;
    return { ...all, [sessionId]: { ...now, ...change(now) } };
  });
}

export function setFileOpen(sessionId: string, path: string, isOpen: boolean) {
  update(sessionId, (r) => ({ open: { ...r.open, [path]: isOpen } }));
}

export function clearComments(sessionId: string, predicate?: (c: FileComment) => boolean) {
  if (!predicate) {
    update(sessionId, () => ({ comments: [] }));
    return;
  }
  update(sessionId, (r) => ({ comments: r.comments.filter((c) => !predicate(c)) }));
}

const isSame = (a: FileComment, b: FileComment) => a.path === b.path && a.key === b.key;

/** The draft becomes a comment; an empty one changes nothing. */
function saveDraft(r: Review): Partial<Review> {
  const draft = r.draft && { ...r.draft, text: r.draft.text.trim() };
  if (!draft?.text) return { draft: null };
  const isEdit = r.comments.some((c) => isSame(c, draft));
  return {
    draft: null,
    comments: isEdit ? r.comments.map((c) => (isSame(c, draft) ? draft : c)) : [...r.comments, draft],
  };
}

export function fileComments(sessionId: string, path: string, lines: () => ReviewLine[]): DiffComments {
  const review = () => reviewOf(sessionId);
  return {
    keys: () => lines().map((l) => l.key),
    list: () => review().comments.filter((c) => c.path === path),
    draft: () => (review().draft?.path === path ? review().draft : null),
    open: (key, line) => {
      const draft = review().draft;
      if (draft?.path === path && draft.key === key) return;
      batch(() => {
        // Going to another line keeps what was written on this one
        update(sessionId, saveDraft);
        update(sessionId, (r) => ({
          draft: r.comments.find((c) => c.path === path && c.key === key) ?? { path, key, line, text: "" },
        }));
      });
    },
    type: (text) => update(sessionId, (r) => ({ draft: r.draft && { ...r.draft, text } })),
    save: () => update(sessionId, saveDraft),
    cancel: () => update(sessionId, () => ({ draft: null })),
    remove: (key) =>
      update(sessionId, (r) => ({ comments: r.comments.filter((c) => c.path !== path || c.key !== key) })),
  };
}

export function commentsMessage(
  comments: FileComment[],
  files: Map<string, ChangedFile>,
  locale: Locale,
): string {
  const lines = new Map([...new Set(comments.map((c) => c.path))].map((path) => {
    const file = files.get(path);
    return [path, file ? reviewLines(file) : []];
  }));
  const blocks = comments.map((c) => {
    const number = lines.get(c.path)?.find((l) => l.key === c.key)?.number;
    const quote = c.line.length > MAX_QUOTE_CHARS ? `${c.line.slice(0, MAX_QUOTE_CHARS)}…` : c.line;
    return `${c.path}${number ? `:${number}` : ""}\n> ${quote}\n\n${c.text}`;
  });
  return [tr(locale, "changes.commentIntro"), ...blocks].join("\n\n");
}
