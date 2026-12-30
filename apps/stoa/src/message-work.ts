import { countLines, writeDiff } from "./components/task/ChangedFiles";
import { changedFiles } from "./task-state";
import type { ChatMessage, MessageWork } from "./types";

/** Cuts at a line end, so that no half line looks like the file's text. */
function clipLines(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(0, text.lastIndexOf("\n", maxChars)));
}

/**
 * Everything a reply made. With a limit, a page is left out whole, since half of one shows nothing
 * useful, and diffs share what the pages leave.
 */
export function messageWork(m: ChatMessage, maxChars = Infinity): MessageWork {
  let left = maxChars;
  const artifacts = (m.artifacts ?? []).map((a) => {
    const fits = a.content.length <= left;
    if (fits) left -= a.content.length;
    return { id: a.id, title: a.title, lang: a.lang, version: a.version, content: fits ? a.content : null };
  });
  const written = new Map(changedFiles(m).map((f) => [f.path, f.writes.filter((w) => w.result !== undefined)]));
  const files = (m.deliverables ?? []).map(({ path }) => {
    const writes = written.get(path) ?? [];
    const diffs = new Map(writes.map((w) => [w, writeDiff(w, Infinity)]));
    const lines = countLines([{ path, writes }], (w) => diffs.get(w) ?? "");
    const whole = [...diffs.values()].filter(Boolean).join("\n");
    const diff = clipLines(whole, left);
    left -= diff.length;
    return {
      path,
      diff,
      ...(diff.length < whole.length ? { isClipped: true } : {}),
      ...(lines.added + lines.removed > 0 ? { lines } : {}),
    };
  });
  return { files, artifacts };
}
