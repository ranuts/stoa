import {
  buildOpenRouterAuthUrl,
  exchangeOpenRouterPkceCode,
} from "@stoa/inference/openrouter-oauth";
import { runOAuthLoopbackFlow } from "./oauth-loopback";

/**
 * Official compliant OpenRouter OAuth PKCE browser sign-in flow.
 * Uses the shared loopback OAuth server (`oauth-loopback.ts`) and shared PKCE
 * exchange helper (`@stoa/inference/openrouter-oauth`).
 */
export async function connectOpenRouterOAuthPkce(
  onStatus?: (msg: string) => void,
): Promise<{ apiKey: string }> {
  const { ready, callback } = await runOAuthLoopbackFlow({
    providerName: "OpenRouter",
    onStatus,
    buildAuthUrl: ({ port, state, challenge }) => {
      const callbackUrl = `http://127.0.0.1:${port}/callback?state=${encodeURIComponent(state)}`;
      return buildOpenRouterAuthUrl(callbackUrl, challenge);
    },
  });
  const code = callback.params.code || "";
  if (!code) {
    throw new Error("OpenRouter authorization cancelled");
  }
  onStatus?.("Exchanging OpenRouter PKCE code…");
  const apiKey = await exchangeOpenRouterPkceCode(code, ready.verifier);
  return { apiKey };
}
