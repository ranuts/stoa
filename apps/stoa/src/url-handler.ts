export interface ParsedStoaUrl {
  action: "ask" | "quick-ask" | "new" | "pair" | "unknown";
  query?: string;
  pairUrl?: string;
  pairToken?: string;
  pairName?: string;
}

/**
 * Parses `stoa://` deep links triggered from Raycast, Alfred, Apple Shortcuts,
 * mobile pairing, or browser links:
 * - `stoa://ask?q=hello`               -> sends or prefills prompt in main window
 * - `stoa://quick-ask`                 -> opens floating Quick Ask panel
 * - `stoa://new`                       -> starts a fresh thread
 * - `stoa://pair?url=...&token=...`    -> pairs Mobile Companion with Desktop Stoa
 */
const MAX_DEEP_LINK_QUERY_LEN = 4000;

export function parseStoaUrl(rawUrl: string): ParsedStoaUrl {
  try {
    const clean = rawUrl.trim();
    if (!clean.toLowerCase().startsWith("stoa://")) return { action: "unknown" };
    // Strip any `#fragment` and tolerate triple-slash `stoa:///pair?...`
    const noHash = clean.split("#", 1)[0];
    let withoutScheme = noHash.slice("stoa://".length);
    while (withoutScheme.startsWith("/")) withoutScheme = withoutScheme.slice(1);
    const qIdx = withoutScheme.indexOf("?");
    let hostPart = qIdx >= 0 ? withoutScheme.slice(0, qIdx) : withoutScheme;
    const queryPart = qIdx >= 0 ? withoutScheme.slice(qIdx + 1) : "";
    while (hostPart.endsWith("/")) hostPart = hostPart.slice(0, -1);
    const action = hostPart.toLowerCase();

    let query: string | undefined;
    let pairUrl: string | undefined;
    let pairToken: string | undefined;
    let pairName: string | undefined;
    if (queryPart) {
      for (const pair of queryPart.split("&")) {
        const eqIdx = pair.indexOf("=");
        if (eqIdx < 0) continue;
        const k = pair.slice(0, eqIdx);
        let v: string;
        try {
          v = decodeURIComponent(pair.slice(eqIdx + 1).replaceAll("+", " "));
        } catch {
          continue;
        }
        if (k === "q" || k === "prompt") {
          query = v.slice(0, MAX_DEEP_LINK_QUERY_LEN);
        } else if (k === "url") {
          pairUrl = v.trim();
        } else if (k === "token") {
          pairToken = v.trim();
        } else if (k === "name") {
          pairName = v.trim().slice(0, 64);
        }
      }
    }

    if (action === "ask") return { action: "ask", query };
    if (action === "quick-ask") return { action: "quick-ask", query };
    if (action === "new") return { action: "new" };
    if (action === "pair" && pairUrl && pairToken) {
      if (!/^https?:\/\//i.test(pairUrl)) {
        return { action: "unknown" };
      }
      return { action: "pair", pairUrl, pairToken, pairName };
    }
    return { action: "unknown" };
  } catch {
    return { action: "unknown" };
  }
}
