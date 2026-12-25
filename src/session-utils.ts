import type { Session } from "./types";

/**
 * Filters conversation threads by title or any message content (case-insensitive).
 */
export function filterSessions(sessions: Session[], query: string): Session[] {
  const q = query.trim().toLowerCase();
  if (!q) return sessions;
  return sessions.filter((s) => {
    if (s.title.toLowerCase().includes(q)) return true;
    return s.messages.some(
      (m) =>
        m.content.toLowerCase().includes(q) ||
        (m.reasoning ? m.reasoning.toLowerCase().includes(q) : false),
    );
  });
}

/**
 * Exports a session into clean, portable Markdown including optional reasoning
 * blocks and per-turn telemetry.
 */
export function exportSessionToMarkdown(session: Session): string {
  const lines: string[] = [`# ${session.title}`, ""];
  for (const m of session.messages) {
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
): { forked: Session; draftText: string } | null {
  const idx = session.messages.findIndex((m) => m.id === messageId);
  if (idx < 0) return null;
  const target = session.messages[idx];
  const prefix = session.messages.slice(0, idx);
  return {
    forked: {
      id: newId,
      title: `${session.title} (branch)`,
      messages: prefix,
      workspaceDir: session.workspaceDir,
      forkOriginCount: prefix.length > 0 ? prefix.length : undefined,
    },
    draftText: target.content,
  };
}
