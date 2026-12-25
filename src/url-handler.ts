export interface ParsedStoaUrl {
  action: "ask" | "quick-ask" | "new" | "unknown";
  query?: string;
}

/**
 * Parses `stoa://` deep links triggered from Raycast, Alfred, Apple Shortcuts,
 * or browser links:
 * - `stoa://ask?q=hello` -> sends or prefills prompt in main window
 * - `stoa://quick-ask`   -> opens floating Quick Ask panel
 * - `stoa://new`         -> starts a fresh thread
 */
const MAX_DEEP_LINK_QUERY_LEN = 4000;

export function parseStoaUrl(rawUrl: string): ParsedStoaUrl {
  try {
    const clean = rawUrl.trim();
    if (!clean.toLowerCase().startsWith("stoa://")) return { action: "unknown" };
    const withoutScheme = clean.slice("stoa://".length);
    const qIdx = withoutScheme.indexOf("?");
    const hostPart = qIdx >= 0 ? withoutScheme.slice(0, qIdx) : withoutScheme;
    const queryPart = qIdx >= 0 ? withoutScheme.slice(qIdx + 1) : "";
    const action = (hostPart || "").replace(/\/+$/, "").toLowerCase();

    let query: string | undefined;
    if (queryPart) {
      for (const pair of queryPart.split("&")) {
        const eqIdx = pair.indexOf("=");
        if (eqIdx < 0) continue;
        const k = pair.slice(0, eqIdx);
        const v = pair.slice(eqIdx + 1);
        if (k === "q" || k === "prompt") {
          query = decodeURIComponent(v.replace(/\+/g, " ")).slice(0, MAX_DEEP_LINK_QUERY_LEN);
          break;
        }
      }
    }

    if (action === "ask") return { action: "ask", query };
    if (action === "quick-ask") return { action: "quick-ask", query };
    if (action === "new") return { action: "new" };
    return { action: "unknown" };
  } catch {
    return { action: "unknown" };
  }
}
