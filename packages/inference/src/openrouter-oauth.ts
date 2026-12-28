/**
 * Shared OpenRouter OAuth PKCE S256 helpers for Desktop (`apps/stoa`) and Web (`apps/site`).
 * Uses pure Web Crypto (`crypto.getRandomValues` + `crypto.subtle.digest`) with zero Node/nsh deps.
 */

export const OPENROUTER_AUTH_URL = "https://openrouter.ai/auth";
export const OPENROUTER_EXCHANGE_URL = "https://openrouter.ai/api/v1/auth/keys";

export function base64UrlEncode(bytes: Uint8Array): string {
  let str = "";
  for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
  return btoa(str).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export interface OpenRouterPkceChallenge {
  verifier: string;
  challenge: string;
  state: string;
}

export async function createOpenRouterPkceChallenge(): Promise<OpenRouterPkceChallenge> {
  const verifier = base64UrlEncode(crypto.getRandomValues(new Uint8Array(32)));
  const state = base64UrlEncode(crypto.getRandomValues(new Uint8Array(16)));
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = base64UrlEncode(new Uint8Array(digest));
  return { verifier, challenge, state };
}

export function buildOpenRouterAuthUrl(callbackUrl: string, challenge: string): string {
  const authUrl = new URL(OPENROUTER_AUTH_URL);
  authUrl.searchParams.set("callback_url", callbackUrl);
  authUrl.searchParams.set("code_challenge", challenge);
  authUrl.searchParams.set("code_challenge_method", "S256");
  return authUrl.toString();
}

export async function exchangeOpenRouterPkceCode(
  code: string,
  verifier: string,
  opts?: { timeoutMs?: number },
): Promise<string> {
  const timeoutMs = opts?.timeoutMs ?? 10_000;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(OPENROUTER_EXCHANGE_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "manual",
      signal: ctrl.signal,
      body: JSON.stringify({
        code,
        code_verifier: verifier,
        code_challenge_method: "S256",
      }),
    });
    if (!res.ok) {
      throw new Error(`OpenRouter OAuth exchange failed (${res.status})`);
    }
    const data = (await res.json()) as { key?: string };
    if (!data.key) {
      throw new Error("OpenRouter did not return an API key");
    }
    return data.key;
  } finally {
    clearTimeout(timer);
  }
}
