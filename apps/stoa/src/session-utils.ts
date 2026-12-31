import { leaveCopy } from "./work-copy-paths";
import { wholeRequest } from "./harness/rag";
import type { Session } from "./types";

/**
 * Exports a session into clean, portable Markdown including optional reasoning
 * blocks and per-turn telemetry.
 */
export function exportSessionToMarkdown(session: Session): string {
  const title = session.title || session.messages[0]?.content.slice(0, 32);
  const lines: string[] = title ? [`# ${title}`, ""] : [];
  for (const m of session.messages) {
    for (const s of m.supplements ?? []) lines.push("## User", "", s.text, "");
    const heading = m.role === "user" ? "## User" : "## Assistant";
    lines.push(heading, "");
    if (m.reasoning && m.reasoning.trim()) {
      lines.push("<details>", "<summary>Thinking</summary>", "", m.reasoning.trim(), "", "</details>", "");
    }
    lines.push(m.content.trim() || "_(empty)_", "");
    if (m.metrics?.predTps) {
      lines.push(
        `> _${m.metrics.predTps.toFixed(1)} tok/s · ${(m.metrics.wallMs / 1000).toFixed(2)}s_`,
        "",
      );
    }
  }
  return lines.join("\n").trim() + "\n";
}

/**
 * Creates a branched copy of `session` truncated right before `messageId` and
 * returns both the new session and the original message text so the user can
 * edit and re-send from that exact turn without losing the original thread.
 */
export function forkSessionAtMessage(
  session: Session,
  messageId: string,
  newId: string,
  suffix = " (copy)",
): { forked: Session; draftText: string; images: import("./types").ImageAttachment[] } | null {
  const idx = session.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return null;
  const target = session.messages[idx];
  const copy = session.workCopy;
  const before = session.messages.slice(0, idx);
  const prefix = copy ? before.map((m) => leaveCopy(m, copy, "original")) : before;
  return {
    forked: {
      id: newId,
      title:
        !session.title || session.title.endsWith(suffix) ? session.title : `${session.title}${suffix}`,
      messages: prefix,
      workspaceDir: session.workspaceDir,
      forkOriginCount: prefix.length > 0 ? prefix.length : undefined,
    },
    draftText:
      target.role === "user"
        ? wholeRequest(target.content, session.messages[idx + 1]?.supplements)
        : target.content,
    images: target.images ? [...target.images] : [],
  };
}
