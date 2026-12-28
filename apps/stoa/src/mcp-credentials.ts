import { sha256Hex } from "./gateway-credentials";
import { readSecret, saveCloudApiKeySecure } from "./keychain";
import type { McpTokenSource } from "./mcp";
import { type OAuthTokenResult, refreshMcpToken } from "./mcp-oauth";

/** What the user signed in with or typed for one server. A pasted token has only `accessToken`. */
export interface McpCredentials extends Partial<OAuthTokenResult> {
  env?: Record<string, string>;
}

export interface McpCredentialOwner {
  name: string;
  url?: string;
  command?: string;
  args?: string[];
}

const RENEW_BEFORE_MS = 60_000;

/** The name is what mcp.json keeps; the id is rebuilt from it at every start. */
const slotOf = async (owner: McpCredentialOwner) =>
  `mcp-server-${(await sha256Hex(owner.name)).slice(0, 32)}`;

/** mcp.json can be edited by hand, so secrets only go to the address or command they were saved for. */
const targetOf = (owner: McpCredentialOwner) =>
  owner.url ?? JSON.stringify([owner.command, ...(owner.args ?? [])]);

/** One at a time, so that deleting credentials also deletes what was still being written. */
let lastWrite: Promise<unknown> = Promise.resolve();

/** Replaces what is saved for a server; empty credentials delete it. Resolves with whether it was kept. */
export function saveMcpCredentials(
  owner: McpCredentialOwner,
  credentials: McpCredentials,
  store = saveCloudApiKeySecure,
): Promise<boolean> {
  const write = lastWrite.then(async () => {
    const slot = await slotOf(owner);
    const isEmpty = !credentials.accessToken && Object.keys(credentials.env ?? {}).length === 0;
    if (isEmpty) return store("", slot);
    if (await store(encodeMcpCredentials(owner, credentials), slot)) return true;
    // Some stores take only short values: signing in again later beats signing in at every start
    if (!credentials.refreshToken) return false;
    return store(encodeMcpCredentials(owner, { ...credentials, refreshToken: undefined }), slot);
  });
  lastWrite = write.catch(() => undefined);
  return write;
}

/** The secret store did not answer: there may be credentials, so nobody may act as if there were none. */
export class McpCredentialsUnreadableError extends Error {
  constructor(detail: string) {
    super(`The saved credentials of this service could not be read (${detail})`);
    this.name = "McpCredentialsUnreadableError";
  }
}

export async function loadMcpCredentials(
  owner: McpCredentialOwner,
  read = readSecret,
): Promise<McpCredentials> {
  const secret = await read(await slotOf(owner));
  if (secret.status === "failed") throw new McpCredentialsUnreadableError(secret.error);
  return secret.status === "found" ? decodeMcpCredentials(owner, secret.value) : {};
}

export function encodeMcpCredentials(owner: McpCredentialOwner, credentials: McpCredentials): string {
  // The macOS tool prints anything beyond ASCII as hex digits
  return JSON.stringify({ target: targetOf(owner), ...credentials }).replace(
    /[^\x20-\x7e]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export function decodeMcpCredentials(owner: McpCredentialOwner, raw: string): McpCredentials {
  if (!raw) return {};
  try {
    const { target, ...credentials } = JSON.parse(raw) as McpCredentials & { target?: string };
    return target === targetOf(owner) ? credentials : {};
  } catch {
    // The parser's message may quote a part of the secret
    console.warn("The saved MCP credentials of a server are not readable");
    return {};
  }
}

/** Gives a server's token and renews it shortly before it ends, or when the server refuses it. */
export function mcpTokenSource(
  owner: McpCredentialOwner,
  credentials: McpCredentials,
  save = saveMcpCredentials,
): McpTokenSource {
  let current = credentials;
  let renewal: Promise<void> | null = null;
  let isClosed = false;

  const renew = async () => {
    const { refreshToken, clientId, tokenEndpoint } = current;
    if (!refreshToken || !clientId || !tokenEndpoint) return;
    let allowLoopback = false;
    if (owner.url) {
      try {
        const h = new URL(owner.url).hostname.toLowerCase().replace(/^\[|\]$/g, "");
        allowLoopback = h === "127.0.0.1" || h === "localhost" || h === "::1" || h.startsWith("127.");
      } catch {
        allowLoopback = false;
      }
    }
    try {
      const renewed = await refreshMcpToken({
        refreshToken,
        clientId,
        tokenEndpoint,
        allowLoopback,
      });
      if (isClosed) return;
      current = { ...current, ...renewed };
      await save(owner, current);
    } catch (err) {
      // The request goes out with the old token, and the server's answer tells the user
      console.warn("Could not renew an MCP token:", err instanceof Error ? err.message : err);
    }
  };

  const source: McpTokenSource = async (refused) => {
    if (isClosed) return undefined;
    const isEnding = current.expiresAt !== undefined && current.expiresAt - Date.now() < RENEW_BEFORE_MS;
    if (isEnding || (refused !== undefined && refused === current.accessToken)) {
      renewal ??= renew().finally(() => {
        renewal = null;
      });
      await renewal;
    }
    return isClosed ? undefined : current.accessToken;
  };
  source.close = () => {
    isClosed = true;
  };
  return source;
}
