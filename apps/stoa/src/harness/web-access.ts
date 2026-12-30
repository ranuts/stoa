import { maskSecretsForCloud } from "@stoa/core";
import type { ChatMessage, ToolCallRecord, WebSource } from "../types";
import type { RiskReasonCode } from "./tools/registry";

const URL_IN_TEXT = /https?:\/\/[^\s"'<>`\\)\]}，。；、）】》]+/gi;
/** Chrome tools that send something to a site; the others only look or pick a page. */
const ACTING_CHROME_TOOLS = new Set(["chrome__navigate_page", "chrome__new_page", "chrome__click", "chrome__fill"]);

export interface WebAccess {
  riskLevel: "normal" | "high";
  riskCode?: RiskReasonCode;
  riskReason?: string;
  detail: string;
  scopeKey: string | null;
  scopeLabel?: string;
}

/** What the person typed, and the pages a search found: such an address carries nothing from this computer. */
export interface KnownWeb {
  userText: string;
  foundText: string;
}

export function knownWebOf(
  thread: { messages: ChatMessage[] },
  userText: string,
  sources: WebSource[],
  tools: ToolCallRecord[],
): KnownWeb {
  const messages = thread.messages;
  const found = [...messages.flatMap((m) => m.toolCalls ?? []), ...tools];
  return {
    userText: [
      userText,
      ...messages.flatMap((m) => (m.role === "user" ? [m.content] : (m.supplements ?? []).map((s) => s.text))),
    ].join("\n"),
    foundText: [
      ...[...messages.flatMap((m) => m.sources ?? []), ...sources].map((s) => s.url),
      ...found.flatMap((t) => (t.name === "web_search" ? resultLinks(t.result ?? "") : [])),
    ].join("\n"),
  };
}

/** The links of numbered results. An answer without any repeats the query, which can carry what the model has read. */
const resultLinks = (result: string): string[] =>
  /^1\. /.test(result) ? [...result.matchAll(/^ {3}(?:URL: )?(https?:\/\/\S+)$/gm)].map((m) => m[1]) : [];

const parsed = (raw: string): URL | null => {
  try {
    return new URL(raw.trim());
  } catch {
    return null;
  }
};
const siteOf = (url: URL) => url.host.replace(/^www\./, "");

function isListed(url: URL, text: string): boolean {
  return (text.match(URL_IN_TEXT) ?? []).some((found) => {
    const known = parsed(found.replace(/[.,;:!?]+$/, ""));
    return known !== null && known.href === url.href;
  });
}

/** Endings of sites that are more often those of files: `README.md` names no site. */
const FILE_LIKE_SITE = /\.(?:md|rs|sh|py|pl|ps|cc|so|zip|mov|app)$/;

/** Whether the person wrote the name of the site, with or without `https://`. The host of a mail address does not count. */
function isNamed(site: string, text: string): boolean {
  const name = site.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const before = FILE_LIKE_SITE.test(site) ? "https?://" : "(?:^|[^\\w.@-])";
  return new RegExp(`${before}(?:www\\.)?${name}(?![\\w-]|\\.\\w)`, "i").test(text);
}

/** What to ask before a page is fetched, or null. The address itself can carry what the model has read. */
export function fetchNeedsApproval(rawUrl: string, known: KnownWeb): WebAccess | null {
  const url = parsed(rawUrl);
  // The tool itself refuses what is no address
  if (!url || isListed(url, known.userText)) return null;
  if (maskSecretsForCloud(decoded(url.href)).maskedCount > 0) {
    return {
      riskLevel: "high",
      riskCode: "secret_in_address",
      riskReason: "The address contains what looks like a password or key",
      detail: url.href,
      scopeKey: null,
    };
  }
  const site = siteOf(url);
  if (isListed(url, known.foundText) || isNamed(site, known.userText)) return null;
  return {
    riskLevel: "normal",
    riskCode: "new_site",
    riskReason: "The address may carry something the model has read to this site",
    detail: url.href,
    scopeKey: `web:${site}`,
    scopeLabel: site,
  };
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

export const actsInChrome = (toolName: string): boolean => ACTING_CHROME_TOOLS.has(toolName);

/** The site of a page in the answer of `list_pages`: the one with this id, or the selected one. */
export function siteOfPage(pages: string, pageId?: number): string | null {
  const line = pages
    .split("\n")
    .find((l) => (pageId === undefined ? /\[selected\]/i.test(l) : new RegExp(`^\\s*${pageId}:`).test(l)));
  // A title comes first and may look like an address
  const url = parsed(line?.match(URL_IN_TEXT)?.at(-1) ?? "");
  return url ? siteOf(url) : null;
}

/** What to ask before a tool acts in the person's own Chrome, once for each site of a conversation. */
export async function chromeNeedsApproval(
  toolName: string,
  rawArgs: string,
  listPages: () => Promise<string>,
): Promise<Omit<WebAccess, "detail"> | null> {
  if (!actsInChrome(toolName)) return null;
  let args: { url?: unknown; pageId?: unknown } = {};
  try {
    args = JSON.parse(rawArgs || "{}") as typeof args;
  } catch {
    // The tool refuses them
  }
  const target = typeof args.url === "string" ? parsed(args.url) : null;
  const site = target
    ? siteOf(target)
    : siteOfPage(await listPages().catch(() => ""), typeof args.pageId === "number" ? args.pageId : undefined);
  return {
    riskLevel: "normal",
    riskCode: "chrome_site",
    riskReason: "It acts in your own Chrome, where you may be signed in",
    scopeKey: site ? `chrome:${site}` : null,
    scopeLabel: site ?? undefined,
  };
}
