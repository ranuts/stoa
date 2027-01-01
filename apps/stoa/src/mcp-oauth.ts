import { openUrl } from "nsh";
import { run, spawn } from "process";
import { detectPlatform, spawnJsRuntime } from "./platform";

export interface OAuthTokenResult {
  accessToken: string;
  refreshToken?: string;
  /** When the access token ends, in ms since 1970; absent when the server does not say. */
  expiresAt?: number;
  /** Who the refresh token was given to, and where it is exchanged. */
  clientId: string;
  tokenEndpoint: string;
}

export interface OAuthServerMetadata {
  authorizationEndpoint: string;
  tokenEndpoint: string;
  registrationEndpoint?: string;
}

/**
 * Extracts `resource_metadata="..."` from an RFC 9728 `WWW-Authenticate` header
 * without fragile regexes.
 */
export function parseWwwAuthenticateResourceMetadata(header: string): string | null {
  if (!header) return null;
  const key = "resource_metadata=";
  const idx = header.toLowerCase().indexOf(key);
  if (idx === -1) return null;
  let rest = header.slice(idx + key.length).trim();
  if (rest.startsWith('"')) {
    const end = rest.indexOf('"', 1);
    return end > 1 ? rest.slice(1, end).trim() : null;
  }
  let stop = -1;
  for (let i = 0; i < rest.length; i++) {
    const c = rest.charCodeAt(i);
    if (c <= 32 || c === 44) {
      stop = i;
      break;
    }
  }
  return (stop === -1 ? rest : rest.slice(0, stop)).trim() || null;
}

/**
 * Zero-config GitHub credential discovery: reads the already-authenticated
 * token from local `gh` (GitHub CLI) if installed and signed in.
 */
export async function tryReadLocalGhToken(): Promise<string | null> {
  const candidates = ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "gh"];
  for (const bin of candidates) {
    try {
      const out = await run(bin, ["auth", "token"], { timeoutMs: 2500 });
      const tok = out.stdout.trim();
      if (tok && tok.length >= 12 && !tok.includes(" ")) {
        return tok;
      }
    } catch {
      // try next candidate
    }
  }
  return null;
}

import { isBlockedSsrfHost } from "./web";

const IPV4_LOOPBACK_RE = /^127\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)\.(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "localhost" || h === "::1" || IPV4_LOOPBACK_RE.test(h);
}

export function isSafeOAuthEndpoint(rawUrl: string, allowLoopback = false): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol === "https:") {
      if (allowLoopback && isLoopbackHost(u.hostname)) return true;
      if (isBlockedSsrfHost(u.hostname)) return false;
      return true;
    }
    if (allowLoopback && u.protocol === "http:" && isLoopbackHost(u.hostname)) {
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

const OAUTH_FETCH_TIMEOUT_MS = 10_000;

async function fetchSafeOAuth(
  rawUrl: string,
  init: RequestInit = {},
  allowLoopback = false,
  maxRedirects = 3,
): Promise<Response> {
  let currentUrl = rawUrl;
  let reqInit: RequestInit = { ...init };
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (!isSafeOAuthEndpoint(currentUrl, allowLoopback)) {
      throw new Error(`Blocked unsafe OAuth endpoint: ${currentUrl}`);
    }
    const res = await fetch(currentUrl, {
      ...reqInit,
      redirect: "manual",
      signal: reqInit.signal ?? AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
    });
    if (res.status >= 300 && res.status < 400) {
      await res.body?.cancel().catch(() => undefined);
      const loc = res.headers.get("location");
      if (!loc || hop === maxRedirects) {
        throw new Error(`OAuth discovery redirect blocked (HTTP ${res.status})`);
      }
      currentUrl = new URL(loc, currentUrl).toString();
      if (res.status === 301 || res.status === 302 || res.status === 303) {
        const nextMethod = (reqInit.method ?? "GET").toUpperCase();
        if (nextMethod !== "GET" && nextMethod !== "HEAD") {
          const { body: _droppedBody, ...rest } = reqInit;
          reqInit = { ...rest, method: "GET" };
        }
      }
      continue;
    }
    return res;
  }
  throw new Error("Too many OAuth redirects");
}

/**
 * Discovers OAuth 2.1 Authorization Server metadata for a Streamable HTTP MCP
 * endpoint following RFC 9728 + RFC 8414.
 */
export async function discoverMcpOAuthMetadata(mcpUrl: string): Promise<OAuthServerMetadata> {
  let allowLoopback = false;
  try {
    allowLoopback = isLoopbackHost(new URL(mcpUrl).hostname);
  } catch {
    // invalid URL handled below
  }
  if (!isSafeOAuthEndpoint(mcpUrl, allowLoopback)) {
    throw new Error("MCP OAuth endpoint must use HTTPS (or loopback HTTP).");
  }
  const parsed = new URL(mcpUrl);
  const origin = parsed.origin;

  let resourceMetaUrl: string | null = null;
  try {
    const probe = await fetchSafeOAuth(
      mcpUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} }),
      },
      allowLoopback,
    );
    const wwwAuth = probe.headers.get("www-authenticate") ?? "";
    const candidate = parseWwwAuthenticateResourceMetadata(wwwAuth);
    if (candidate && isSafeOAuthEndpoint(candidate, allowLoopback)) {
      resourceMetaUrl = candidate;
    }
  } catch {
    // fallback to well-known origin discovery
  }

  let authServerOrigin = origin;
  const resourcePath = parsed.pathname && parsed.pathname !== "/" ? parsed.pathname.replace(/\/+$/, "") : "";
  const resourceCandidates = [
    ...(resourceMetaUrl ? [resourceMetaUrl] : []),
    ...(resourcePath ? [`${origin}/.well-known/oauth-protected-resource${resourcePath}`] : []),
    `${origin}/.well-known/oauth-protected-resource`,
  ];
  for (const url of resourceCandidates) {
    if (!isSafeOAuthEndpoint(url, allowLoopback)) continue;
    try {
      const res = await fetchSafeOAuth(url, {}, allowLoopback);
      if (!res.ok) continue;
      const data = (await res.json()) as { authorization_servers?: string[] };
      if (Array.isArray(data.authorization_servers) && data.authorization_servers[0]) {
        let s = data.authorization_servers[0];
        while (s.endsWith("/")) s = s.slice(0, -1);
        if (isSafeOAuthEndpoint(s, allowLoopback)) {
          authServerOrigin = s;
          break;
        }
      }
    } catch {
      // continue
    }
  }

  // RFC 8414 §3.1: when the issuer contains a path component, insert `.well-known/*` between host and path first.
  const metaCandidates: string[] = [];
  try {
    const authUrl = new URL(authServerOrigin);
    const authPath = authUrl.pathname && authUrl.pathname !== "/" ? authUrl.pathname.replace(/\/+$/, "") : "";
    if (authPath) {
      metaCandidates.push(
        `${authUrl.origin}/.well-known/oauth-authorization-server${authPath}`,
        `${authUrl.origin}/.well-known/openid-configuration${authPath}`,
        `${authUrl.origin}${authPath}/.well-known/openid-configuration`,
      );
    }
  } catch {
    // ignore malformed issuer URL
  }
  metaCandidates.push(
    `${authServerOrigin}/.well-known/oauth-authorization-server`,
    `${authServerOrigin}/.well-known/openid-configuration`,
  );
  for (const url of metaCandidates) {
    if (!isSafeOAuthEndpoint(url, allowLoopback)) continue;
    try {
      const res = await fetchSafeOAuth(url, {}, allowLoopback);
      if (!res.ok) continue;
      const data = (await res.json()) as {
        authorization_endpoint?: string;
        token_endpoint?: string;
        registration_endpoint?: string;
      };
      if (
        data.authorization_endpoint &&
        data.token_endpoint &&
        isSafeOAuthEndpoint(data.authorization_endpoint, allowLoopback) &&
        isSafeOAuthEndpoint(data.token_endpoint, allowLoopback) &&
        (!data.registration_endpoint || isSafeOAuthEndpoint(data.registration_endpoint, allowLoopback))
      ) {
        return {
          authorizationEndpoint: data.authorization_endpoint,
          tokenEndpoint: data.token_endpoint,
          registrationEndpoint: data.registration_endpoint,
        };
      }
    } catch {
      // continue
    }
  }

  throw new Error("This MCP server does not advertise valid HTTPS OAuth 2.1 discovery metadata.");
}

const OAUTH_LOOPBACK_SCRIPT = `import http from "node:http";
import crypto from "node:crypto";

const verifier = crypto.randomBytes(32).toString("base64url");
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
const state = crypto.randomBytes(16).toString("hex");

let boundPort = 0;
const server = http.createServer((req, res) => {
  const host = String(req.headers.host || "").toLowerCase();
  if (!boundPort || (host !== "127.0.0.1:" + boundPort && host !== "localhost:" + boundPort)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden host");
    return;
  }
  if ((req.method || "").toUpperCase() !== "GET") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET" });
    res.end("Method not allowed");
    return;
  }
  const u = new URL(req.url || "/", "http://127.0.0.1:" + boundPort);
  if (u.pathname !== "/callback") {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const code = u.searchParams.get("code") || "";
  const gotState = u.searchParams.get("state") || "";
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
      ? "<!doctype html><html><body style='font-family:-apple-system,sans-serif;padding:48px;text-align:center'><h2>Authorization Cancelled</h2><p>You can close this tab and return to Stoa.</p></body></html>"
      : "<!doctype html><html><body style='font-family:-apple-system,sans-serif;padding:48px;text-align:center'><h2>Authorized with Stoa</h2><p>You can close this tab and return to Stoa.</p></body></html>"
  );
  console.log(JSON.stringify({ event: "callback", code, state: gotState, error: err }));
  setTimeout(() => { server.close(); process.exit(0); }, 150);
});

server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  boundPort = port;
  console.log(JSON.stringify({ event: "ready", port, verifier, challenge, state }));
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

/** Sends a token request and reads the answer. It carries secrets, so a redirect is not followed. */
async function requestToken(
  tokenEndpoint: string,
  form: Record<string, string>,
  allowLoopback = false,
): Promise<{ accessToken: string; refreshToken?: string; expiresAt?: number }> {
  if (!isSafeOAuthEndpoint(tokenEndpoint, allowLoopback)) {
    throw new Error(`Blocked unsafe OAuth token endpoint: ${tokenEndpoint}`);
  }
  const res = await fetch(tokenEndpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    redirect: "manual",
    signal: AbortSignal.timeout(OAUTH_FETCH_TIMEOUT_MS),
    body: new URLSearchParams(form).toString(),
  });
  if (!res.ok) throw new Error(`OAuth token exchange failed (HTTP ${res.status})`);
  const tok = (await res.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };
  if (!tok.access_token) throw new Error("OAuth response missing access_token");
  const lifetime = Number(tok.expires_in);
  return {
    accessToken: tok.access_token,
    ...(tok.refresh_token ? { refreshToken: tok.refresh_token } : {}),
    expiresAt: lifetime > 0 ? Date.now() + lifetime * 1000 : undefined,
  };
}

/** Trades a refresh token for a new access token. Servers may replace the refresh token as well. */
export function refreshMcpToken(
  grant: Required<Pick<OAuthTokenResult, "refreshToken" | "clientId" | "tokenEndpoint">> & {
    allowLoopback?: boolean;
  },
): Promise<{ accessToken: string; refreshToken?: string; expiresAt?: number }> {
  return requestToken(
    grant.tokenEndpoint,
    {
      grant_type: "refresh_token",
      refresh_token: grant.refreshToken,
      client_id: grant.clientId,
    },
    Boolean(grant.allowLoopback),
  );
}

/**
 * Executes a full standard MCP OAuth 2.1 + PKCE + Dynamic Client Registration
 * browser sign-in flow using an ephemeral local 127.0.0.1 callback server.
 */
export async function runMcpOAuthFlow(
  mcpUrl: string,
  onStatus?: (msg: string) => void,
): Promise<OAuthTokenResult> {
  onStatus?.("Discovering OAuth server…");
  let allowLoopback = false;
  try {
    allowLoopback = isLoopbackHost(new URL(mcpUrl).hostname);
  } catch {
    // handled by discoverMcpOAuthMetadata
  }
  const meta = await discoverMcpOAuthMetadata(mcpUrl);
  if (!meta.registrationEndpoint) {
    throw new Error("OAuth server does not support Dynamic Client Registration (DCR).");
  }

  const child = await spawnJsRuntime(OAUTH_LOOPBACK_SCRIPT);

  return await new Promise<OAuthTokenResult>((resolve, reject) => {
    let verifier = "";
    let expectedState = "";
    let redirectUri = "";
    let clientId = "";
    let callbackReceived = false;
    let settled = false;

    const fail = (err: Error) => {
      if (settled) return;
      settled = true;
      try {
        child.kill();
      } catch {
        // ignore
      }
      reject(err);
    };

    child.on("stdout", (line) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(line) as Record<string, unknown>;
      } catch {
        return;
      }

      if (msg.event === "ready") {
        const port = Number(msg.port || 0);
        verifier = String(msg.verifier || "");
        const challenge = String(msg.challenge || "");
        expectedState = String(msg.state || "");
        redirectUri = `http://127.0.0.1:${port}/callback`;

        void (async () => {
          try {
            onStatus?.("Registering OAuth client…");
            const regRes = await fetchSafeOAuth(
              meta.registrationEndpoint!,
              {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  client_name: "Stoa",
                  redirect_uris: [redirectUri],
                  grant_types: ["authorization_code", "refresh_token"],
                  response_types: ["code"],
                  token_endpoint_auth_method: "none",
                }),
              },
              allowLoopback,
              0,
            );
            if (!regRes.ok) {
              throw new Error(`OAuth client registration failed (HTTP ${regRes.status})`);
            }
            const reg = (await regRes.json()) as { client_id?: string };
            if (!reg.client_id) throw new Error("OAuth registration returned no client_id");
            clientId = reg.client_id;

            const authUrl = new URL(meta.authorizationEndpoint);
            authUrl.searchParams.set("response_type", "code");
            authUrl.searchParams.set("client_id", clientId);
            authUrl.searchParams.set("redirect_uri", redirectUri);
            authUrl.searchParams.set("code_challenge", challenge);
            authUrl.searchParams.set("code_challenge_method", "S256");
            authUrl.searchParams.set("state", expectedState);

            onStatus?.("Waiting for browser authorization…");
            await openBrowserUrl(authUrl.toString());
          } catch (e) {
            fail(e instanceof Error ? e : new Error(String(e)));
          }
        })();
        return;
      }

      if (msg.event === "callback") {
        callbackReceived = true;
        const err = String(msg.error || "");
        const code = String(msg.code || "");
        const gotState = String(msg.state || "");
        if (err) {
          fail(new Error(`OAuth cancelled: ${err}`));
          return;
        }
        if (!code || gotState !== expectedState) {
          fail(new Error("Invalid OAuth callback state or missing authorization code"));
          return;
        }
        void (async () => {
          try {
            onStatus?.("Exchanging OAuth token…");
            const token = await requestToken(
              meta.tokenEndpoint,
              {
                grant_type: "authorization_code",
                code,
                redirect_uri: redirectUri,
                client_id: clientId,
                code_verifier: verifier,
              },
              allowLoopback,
            );
            settled = true;
            resolve({ ...token, clientId, tokenEndpoint: meta.tokenEndpoint });
          } catch (e) {
            fail(e instanceof Error ? e : new Error(String(e)));
          }
        })();
        return;
      }

      if (msg.event === "timeout") {
        fail(new Error("Browser OAuth timed out after 2 minutes"));
      }
    });

    child.on("exit", () => {
      if (!settled && !callbackReceived) fail(new Error("OAuth callback server exited unexpectedly"));
    });
  });
}
