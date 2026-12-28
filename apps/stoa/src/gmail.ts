import { openUrl } from "nsh";
import { spawn } from "process";
import type { OpenAIToolDef } from "./harness";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "./keychain";
import { isSafeOAuthEndpoint } from "./mcp-oauth";
import { detectPlatform, spawnJsRuntime } from "./platform";

export const DEFAULT_STOA_AUTH_ORIGIN = "https://auth.chaxus.com";
const KEYCHAIN_ACCOUNT = "google-gmail";

export interface GmailSession {
  accessToken: string;
  refreshToken?: string;
  expiresAt: number;
  email: string;
}

const GMAIL_LOOPBACK_SCRIPT = `import http from "node:http";
import crypto from "node:crypto";

const state = crypto.randomBytes(16).toString("hex");
const server = http.createServer((req, res) => {
  const u = new URL(req.url || "/", "http://127.0.0.1");
  if (u.pathname !== "/callback") {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const gotState = u.searchParams.get("state") || "";
  const accessToken = u.searchParams.get("access_token") || "";
  const refreshToken = u.searchParams.get("refresh_token") || "";
  const expiresIn = Number(u.searchParams.get("expires_in") || "3600");
  const email = u.searchParams.get("email") || "";
  const err = u.searchParams.get("error") || "";
  const gotBuf = Buffer.from(gotState, "utf8");
  const expBuf = Buffer.from(state, "utf8");
  if (gotBuf.length !== expBuf.length || !crypto.timingSafeEqual(gotBuf, expBuf)) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    res.end("Invalid OAuth state");
    return;
  }
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  res.end(
    err
      ? "<!doctype html><html><body style='font-family:-apple-system,sans-serif;padding:48px;text-align:center'><h2>Google Gmail Authorization Cancelled</h2><p>You can close this tab and return to Stoa.</p></body></html>"
      : "<!doctype html><html><body style='font-family:-apple-system,sans-serif;padding:48px;text-align:center'><h2>Google Gmail Connected</h2><p>You can close this tab and return to Stoa.</p></body></html>"
  );
  console.log(JSON.stringify({ event: "callback", state: gotState, accessToken, refreshToken, expiresIn, email, error: err }));
  setTimeout(() => { server.close(); process.exit(0); }, 150);
});

server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  console.log(JSON.stringify({ event: "ready", port, state }));
});

setTimeout(() => {
  console.log(JSON.stringify({ event: "timeout" }));
  server.close();
  process.exit(1);
}, 120000);
`;

async function openBrowserUrl(url: string): Promise<void> {
  if (detectPlatform() === "macos") {
    try {
      spawn("/usr/bin/open", [url], { lines: true });
      return;
    } catch {
      // fallback
    }
  }
  await openUrl(url);
}

export async function loadGoogleGmailSession(): Promise<GmailSession | null> {
  try {
    const raw = await loadCloudApiKeySecure(KEYCHAIN_ACCOUNT);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<GmailSession>;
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
  await saveCloudApiKeySecure(JSON.stringify(session), KEYCHAIN_ACCOUNT);
}

export async function disconnectGoogleGmail(): Promise<void> {
  await saveCloudApiKeySecure("", KEYCHAIN_ACCOUNT);
}

/**
 * One-click Google Gmail OAuth via auth.chaxus.com + localhost loopback.
 * Zero URLs or tokens to paste; GOOGLE_CLIENT_SECRET never touches the desktop client.
 */
export async function connectGoogleGmailOneClick(
  authOrigin = DEFAULT_STOA_AUTH_ORIGIN,
): Promise<GmailSession> {
  const child = await spawnJsRuntime(GMAIL_LOOPBACK_SCRIPT);
  let cleanOrigin = authOrigin.trim();
  while (cleanOrigin.endsWith("/")) cleanOrigin = cleanOrigin.slice(0, -1);

  return await new Promise<GmailSession>((resolve, reject) => {
    let expectedState = "";
    let callbackReceived = false;
    let settled = false;
    const finish = (fn: () => void, killChild = false) => {
      if (settled) return;
      settled = true;
      if (killChild) {
        try {
          child.kill();
        } catch {
          // ignore
        }
      }
      fn();
    };

    child.on("stdout", (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      try {
        const ev = JSON.parse(trimmed) as {
          event?: string;
          port?: number;
          state?: string;
          accessToken?: string;
          refreshToken?: string;
          expiresIn?: number;
          email?: string;
          error?: string;
        };
        if (ev.event === "ready" && ev.port && ev.state) {
          expectedState = ev.state;
          const url = `${cleanOrigin}/desktop/start?provider=gmail&port=${ev.port}&state=${encodeURIComponent(ev.state)}`;
          void openBrowserUrl(url);
          return;
        }
        if (ev.event === "callback") {
          callbackReceived = true;
          if (ev.error) {
            finish(() => reject(new Error(ev.error || "Google Gmail authorization cancelled")), true);
            return;
          }
          if (!ev.state || ev.state !== expectedState || !ev.accessToken) {
            finish(() => reject(new Error("Invalid OAuth callback state or missing token")), true);
            return;
          }
          const session: GmailSession = {
            accessToken: ev.accessToken,
            refreshToken: ev.refreshToken || undefined,
            expiresAt: Date.now() + Math.max(60, ev.expiresIn ?? 3600) * 1000,
            email: ev.email || "Google Gmail",
          };
          void saveGoogleGmailSession(session)
            .then(() => finish(() => resolve(session)))
            .catch((e) => finish(() => reject(e instanceof Error ? e : new Error(String(e))), true));
          return;
        }
        if (ev.event === "timeout") {
          finish(() => reject(new Error("Google Gmail authorization timed out")), true);
        }
      } catch {
        // ignore non-JSON output
      }
    });

    child.on("exit", (res) => {
      if (!settled && !callbackReceived) {
        finish(() =>
          reject(new Error(`Google Gmail OAuth helper exited unexpectedly (code ${res.code ?? -1})`)),
        );
      }
    });
  });
}

let inFlightGmailRefresh: Promise<string | null> | null = null;

async function getValidGmailAccessToken(
  authOrigin = DEFAULT_STOA_AUTH_ORIGIN,
  forceRefresh = false,
): Promise<string | null> {
  const session = await loadGoogleGmailSession();
  if (!session) return null;
  if (!forceRefresh && session.expiresAt > Date.now() + 60_000) {
    return session.accessToken;
  }
  const isExpired = forceRefresh || session.expiresAt <= Date.now();
  if (!session.refreshToken) {
    return isExpired ? null : session.accessToken;
  }
  if (inFlightGmailRefresh) {
    return await inFlightGmailRefresh;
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
      if (!res.ok) return isExpired ? null : session.accessToken;
      const data = (await res.json()) as {
        access_token?: string;
        refresh_token?: string;
        expires_in?: number;
      };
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

export function isGmailTool(name: string): boolean {
  return name.startsWith("gmail__");
}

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
    let res = await fetch(url, reqInit(token!));
    if (res.status === 401) {
      const refreshed = await getValidGmailAccessToken(DEFAULT_STOA_AUTH_ORIGIN, true);
      if (refreshed && refreshed !== token) {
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
