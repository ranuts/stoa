import type { OpenAIToolDef } from "./harness";
import {
  decodeKeychainJsonPayload,
  loadCloudApiKeySecure,
  saveCloudApiKeySecure,
  toAsciiSafeJson,
} from "./keychain";
import { isSafeOAuthEndpoint } from "./mcp-oauth";
import { runOAuthLoopbackFlow } from "./oauth-loopback";

export const DEFAULT_STOA_AUTH_ORIGIN = "https://auth.chaxus.com";
const KEYCHAIN_ACCOUNT = "google-gmail";

export interface GmailSession {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  email: string;
}

export async function loadGoogleGmailSession(): Promise<GmailSession | null> {
  try {
    const raw = await loadCloudApiKeySecure(KEYCHAIN_ACCOUNT);
    if (!raw) return null;
    const parsed = JSON.parse(decodeKeychainJsonPayload(raw)) as Partial<GmailSession>;
    if (!parsed.accessToken) return null;
    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken,
      expiresAt: typeof parsed.expiresAt === "number" ? parsed.expiresAt : 0,
      email: parsed.email ?? "",
    };
  } catch {
    return null;
  }
}

export async function saveGoogleGmailSession(session: GmailSession): Promise<void> {
  await saveCloudApiKeySecure(toAsciiSafeJson(session), KEYCHAIN_ACCOUNT);
}

let gmailSessionGen = 0;

export async function disconnectGoogleGmail(): Promise<void> {
  gmailSessionGen++;
  inFlightGmailRefresh = null;
  await saveCloudApiKeySecure("", KEYCHAIN_ACCOUNT);
}

/**
 * One-click Google Gmail OAuth via auth.chaxus.com + localhost loopback.
 * Zero URLs or tokens to paste; GOOGLE_CLIENT_SECRET never touches the desktop client.
 */
export async function connectGoogleGmailOneClick(
  authOrigin = DEFAULT_STOA_AUTH_ORIGIN,
): Promise<GmailSession> {
  let cleanOrigin = authOrigin.trim();
  while (cleanOrigin.endsWith("/")) cleanOrigin = cleanOrigin.slice(0, -1);
  if (!isSafeOAuthEndpoint(`${cleanOrigin}/desktop/start`, false)) {
    throw new Error("Google Gmail auth endpoint must use HTTPS.");
  }

  const { ready, callback } = await runOAuthLoopbackFlow({
    providerName: "Google Gmail",
    buildAuthUrl: ({ port, state }) =>
      `${cleanOrigin}/desktop/start?provider=gmail&port=${port}&state=${encodeURIComponent(state)}`,
  });
  const gotState = callback.params.state || "";
  const accessToken = callback.params.access_token || "";
  if (!gotState || gotState !== ready.state || !accessToken) {
    throw new Error("Invalid OAuth callback state or missing token");
  }
  const expiresIn = Number(callback.params.expires_in || "3600");
  const session: GmailSession = {
    accessToken,
    refreshToken: callback.params.refresh_token || undefined,
    expiresAt: Date.now() + Math.max(60, Number.isFinite(expiresIn) ? expiresIn : 3600) * 1000,
    email: callback.params.email || "Google Gmail",
  };
  gmailSessionGen++;
  await saveGoogleGmailSession(session);
  return session;
}

let inFlightGmailRefresh: Promise<string | null> | null = null;

async function getValidGmailAccessToken(
  authOrigin = DEFAULT_STOA_AUTH_ORIGIN,
  refusedToken?: string,
): Promise<string | null> {
  const myGen = gmailSessionGen;
  const session = await loadGoogleGmailSession();
  if (!session || myGen !== gmailSessionGen) return null;
  const tokenWasRefused = Boolean(refusedToken && session.accessToken === refusedToken);
  if (!tokenWasRefused && session.expiresAt > Date.now() + 60_000) {
    return session.accessToken;
  }
  const isExpired = tokenWasRefused || session.expiresAt <= Date.now();
  if (!session.refreshToken) {
    return isExpired ? null : session.accessToken;
  }
  if (inFlightGmailRefresh) {
    const joined = await inFlightGmailRefresh;
    if (myGen !== gmailSessionGen) return null;
    return joined;
  }
  let refreshPromise: Promise<string | null> | null = null;
  refreshPromise = (async (): Promise<string | null> => {
    try {
      let cleanOrigin = authOrigin.trim();
      while (cleanOrigin.endsWith("/")) cleanOrigin = cleanOrigin.slice(0, -1);
      const refreshUrl = `${cleanOrigin}/desktop/refresh`;
      if (!isSafeOAuthEndpoint(refreshUrl, false)) {
        return isExpired ? null : session.accessToken;
      }
      const res = await fetch(refreshUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        redirect: "manual",
        signal: AbortSignal.timeout(10_000),
        body: JSON.stringify({ provider: "gmail", refresh_token: session.refreshToken }),
      });
      if (!res.ok) {
        await res.body?.cancel().catch(() => undefined);
        return isExpired ? null : session.accessToken;
      }
      const data = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };
      if (myGen !== gmailSessionGen) return null;
      if (!data.access_token) return isExpired ? null : session.accessToken;
      const updated: GmailSession = {
        ...session,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || session.refreshToken,
        expiresAt: Date.now() + Math.max(60, data.expires_in ?? 3600) * 1000,
      };
      await saveGoogleGmailSession(updated);
      return updated.accessToken;
    } catch {
      return isExpired ? null : session.accessToken;
    } finally {
      if (inFlightGmailRefresh === refreshPromise) {
        inFlightGmailRefresh = null;
      }
    }
  })();
  inFlightGmailRefresh = refreshPromise;
  return await refreshPromise;
}

function decodeBase64UrlUtf8(raw: string): string {
  try {
    const std = raw.replaceAll("-", "+").replaceAll("_", "/");
    const pad = std.length % 4 === 0 ? std : std + "=".repeat(4 - (std.length % 4));
    const bin = atob(pad);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return "";
  }
}

function encodeBase64UrlUtf8(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  let b64 = btoa(bin).replaceAll("+", "-").replaceAll("/", "_");
  while (b64.endsWith("=")) b64 = b64.slice(0, -1);
  return b64;
}

export const GMAIL_OPENAI_TOOLS: OpenAIToolDef[] = [
  {
    type: "function",
    function: {
      name: "gmail__list_messages",
      description:
        "Search or list recent emails in the user's connected Google Gmail inbox (supports Gmail search syntax like 'from:alice is:unread').",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "Optional Gmail search query (e.g. 'is:unread', 'from:github')" },
          maxResults: { type: "number", description: "Max emails to return (1-20, default 8)" },
        },
      },
    },
  },
  {
    type: "function",
    function: {
      name: "gmail__read_message",
      description: "Read the full text content and headers of a specific Google Gmail message by its message ID.",
      parameters: {
        type: "object",
        properties: {
          id: { type: "string", description: "Gmail message ID returned by gmail__list_messages" },
        },
        required: ["id"],
      },
    },
  },
  {
    type: "function",
    function: {
      name: "gmail__create_draft",
      description: "Create a Gmail draft email (never sends automatically so the user can review it in Gmail).",
      parameters: {
        type: "object",
        properties: {
          to: { type: "string", description: "Recipient email address" },
          subject: { type: "string", description: "Email subject" },
          body: { type: "string", description: "Plain text email body" },
        },
        required: ["to", "subject", "body"],
      },
    },
  },
];

interface GmailPayloadPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: GmailPayloadPart[];
}

function extractBodyText(payload?: GmailPayloadPart): string {
  if (!payload) return "";
  if (payload.mimeType === "text/plain" && payload.body?.data) {
    return decodeBase64UrlUtf8(payload.body.data);
  }
  if (Array.isArray(payload.parts)) {
    for (const p of payload.parts) {
      const hit = extractBodyText(p);
      if (hit) return hit;
    }
  }
  if (payload.body?.data) {
    return decodeBase64UrlUtf8(payload.body.data);
  }
  return "";
}

export async function callGmailTool(name: string, rawArgs: string): Promise<string> {
  let token = await getValidGmailAccessToken();
  if (!token) {
    return "Error: Google Gmail is not connected. Ask the user to click Connect on Google Gmail in Settings → Integrations.";
  }

  let args: Record<string, unknown> = {};
  if (rawArgs.trim()) {
    try {
      args = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      return `Error: invalid JSON args for ${name}`;
    }
  }

  const gmailFetch = async (url: string, init: RequestInit = {}): Promise<Response> => {
    const reqInit = (tok: string): RequestInit => ({
      ...init,
      headers: {
        ...(init.headers as Record<string, string> | undefined),
        Authorization: `Bearer ${tok}`,
        Accept: "application/json",
      },
      signal: init.signal ?? AbortSignal.timeout(10_000),
    });
    const usedToken = token!;
    let res = await fetch(url, reqInit(usedToken));
    if (res.status === 401) {
      const refreshed = await getValidGmailAccessToken(DEFAULT_STOA_AUTH_ORIGIN, usedToken);
      if (refreshed && refreshed !== usedToken) {
        await res.body?.cancel().catch(() => undefined);
        token = refreshed;
        res = await fetch(url, reqInit(token));
      }
    }
    return res;
  };

  if (name === "gmail__list_messages") {
    const q = String(args.query ?? "").trim();
    const max =
      typeof args.maxResults === "number" ? Math.min(20, Math.max(1, Math.floor(args.maxResults))) : 8;
    const params = new URLSearchParams({ maxResults: String(max) });
    if (q) params.set("q", q);
    const listRes = await gmailFetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages?${params.toString()}`,
    );
    if (!listRes.ok) {
      return `Error: Gmail list failed (HTTP ${listRes.status}). Reconnect Google Gmail in Settings if expired.`;
    }
    const listData = (await listRes.json()) as { messages?: Array<{ id: string }> };
    const ids = (listData.messages ?? []).slice(0, max).map((m) => m.id);
    if (ids.length === 0) return "No Gmail messages matched.";

    const details = await Promise.all(
      ids.map(async (id) => {
        const r = await gmailFetch(
          `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=metadata&metadataHeaders=From&metadataHeaders=Subject&metadataHeaders=Date`,
        );
        if (!r.ok) return { id, subject: "(unreadable)", from: "", date: "", snippet: "" };
        const d = (await r.json()) as {
          snippet?: string;
          payload?: { headers?: Array<{ name: string; value: string }> };
        };
        const hdrs = d.payload?.headers ?? [];
        const getH = (k: string) => hdrs.find((h) => h.name.toLowerCase() === k)?.value ?? "";
        return {
          id,
          from: getH("from"),
          subject: getH("subject"),
          date: getH("date"),
          snippet: d.snippet ?? "",
        };
      }),
    );
    return details
      .map(
        (m, i) =>
          `${i + 1}. [${m.id}] ${m.subject || "(no subject)"}\n   From: ${m.from} · ${m.date}\n   ${m.snippet}`,
      )
      .join("\n\n");
  }

  if (name === "gmail__read_message") {
    const id = String(args.id ?? "").trim();
    if (!id) return "Error: id is required";
    const res = await gmailFetch(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`,
    );
    if (!res.ok) return `Error: Gmail read failed (HTTP ${res.status})`;
    const data = (await res.json()) as {
      snippet?: string;
      payload?: GmailPayloadPart & { headers?: Array<{ name: string; value: string }> };
    };
    const hdrs = data.payload?.headers ?? [];
    const getH = (k: string) => hdrs.find((h) => h.name.toLowerCase() === k)?.value ?? "";
    const body = extractBodyText(data.payload) || data.snippet || "(empty message)";
    return `From: ${getH("from")}\nTo: ${getH("to")}\nDate: ${getH("date")}\nSubject: ${getH("subject")}\n\n${body.slice(0, 6000)}`;
  }

  if (name === "gmail__create_draft") {
    const to = String(args.to ?? "").replace(/[\r\n]+/g, " ").trim();
    const subject = String(args.subject ?? "").replace(/[\r\n]+/g, " ").trim();
    const body = String(args.body ?? "");
    if (!to) return "Error: to is required";
    const mime = `To: ${to}\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset="UTF-8"\r\n\r\n${body}`;
    const res = await gmailFetch("https://gmail.googleapis.com/gmail/v1/users/me/drafts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: { raw: encodeBase64UrlUtf8(mime) } }),
    });
    if (!res.ok) return `Error: Gmail create draft failed (HTTP ${res.status})`;
    const data = (await res.json()) as { id?: string };
    return JSON.stringify({ ok: true, draftId: data.id ?? "", to, subject });
  }

  return `Error: unknown Gmail tool "${name}"`;
}
