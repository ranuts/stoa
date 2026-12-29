import type { ServerResponse } from "node:http";
import { maskSecretsInPayload } from "@stoa/core/secret-mask";
import { buildChatUrl, type DeclinedParam, sendAccepted } from "@stoa/inference/client";
import { resolveProviderCapabilities } from "@stoa/inference/cloud-presets";
import { LOCAL_UPSTREAM, router, trimSlash } from "./settings.ts";

export interface Target {
  baseUrl: string;
  apiKey: string;
  model: string;
  route: "local" | "cloud" | "cloud-failover";
}

export const localTarget = (model: string): Target => ({
  baseUrl: LOCAL_UPSTREAM,
  apiKey: "",
  model,
  route: "local",
});

export function failoverTargets(): Target[] {
  return router.failoverCandidates
    .filter((c) => c.baseUrl && !c.baseUrl.toLowerCase().startsWith("cli://"))
    .map((c) => ({
      baseUrl: trimSlash(c.baseUrl),
      apiKey: c.apiKey || "",
      model: c.model || router.cloudModel,
      route: "cloud-failover",
    }));
}

export const cloudTargets = (model: string): Target[] => [
  { baseUrl: router.cloudUpstream, apiKey: router.cloudKey, model, route: "cloud" },
  ...failoverTargets(),
];

export const isAnthropicBaseUrl = (baseUrl: string): boolean =>
  resolveProviderCapabilities(baseUrl).protocol === "anthropic";

export const isAnthropicUpstream = () => isAnthropicBaseUrl(router.cloudUpstream);

export const isRetryableStatus = (status: number) =>
  [402, 429, 500, 502, 503, 504, 529].includes(status);

export function measureMessageChars(content: unknown): number {
  if (typeof content === "string") return content.length;
  if (Array.isArray(content)) {
    let total = 0;
    for (const part of content) {
      if (typeof part === "string") total += part.length;
      else if (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string") {
        total += (part as { text: string }).text.length;
      }
    }
    return total;
  }
  return 0;
}

export const sourceOf = (t: Target): string => `${t.baseUrl}|${t.model}`;

const UNSUPPORTED =
  /unsupported|not supported|(?:does|do) not support|deprecated|unrecognized|not permitted|only the default|only [\d.]+ is (?:allowed|supported)|use\W+max_completion_tokens/i;
const BAD_VALUE = /\brange\b|between|(?:less|greater|lower|higher) than|above max|below min|too (?:large|high|low|small)/i;

/**
 * Only a setting the model never takes may go. A value or combination the client got wrong is its own error,
 * and forgetting the setting for it would change everybody else's requests.
 */
const mayDrop = (name: DeclinedParam, errorBody: string): boolean =>
  (name === "max_tokens" || (name === "temperature" && !errorBody.includes("top_p"))) &&
  UNSUPPORTED.test(errorBody) &&
  !BAD_VALUE.test(errorBody);

/** Sends a chat request without the settings this model turns down. Only a local model gets it unmasked. */
export async function postChat(t: Target, payload: object, signal: AbortSignal): Promise<Response> {
  const { response, errorBody } = await sendAccepted(
    sourceOf(t),
    (t.route === "local" ? payload : maskOutboundPayload(payload)) as Record<string, unknown>,
    (body) =>
      fetch(buildChatUrl(t.baseUrl), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(t.apiKey ? { Authorization: `Bearer ${t.apiKey}` } : {}),
        },
        body,
        signal,
      }),
    mayDrop,
  );
  if (response.ok) return response;
  return new Response(errorBody || null, {
    status: response.status,
    headers: { "Content-Type": response.headers.get("content-type") || "application/json" },
  });
}

/** Cancels upstream work when the client disconnects. The request's own "close" fires as soon as its body is read. */
export function abortWhenClientLeaves(res: ServerResponse): AbortController {
  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) ac.abort();
  });
  return ac;
}

/** Copies an upstream body to the client as it arrives, respecting backpressure, then ends the response. */
export async function pipeBody(upstream: Response, res: ServerResponse): Promise<void> {
  if (upstream.body) {
    for await (const chunk of upstream.body) {
      if (res.destroyed || res.writableEnded) break;
      if (!res.write(chunk)) {
        await new Promise<void>((resolve) => {
          const done = () => {
            res.off("drain", done);
            res.off("close", done);
            res.off("error", done);
            resolve();
          };
          res.once("drain", done);
          res.once("close", done);
          res.once("error", done);
        });
      }
    }
  }
  if (!res.destroyed && !res.writableEnded) res.end();
}

/** A copy of a request body without the credentials somebody pasted into it. */
export function maskOutboundPayload(val: unknown): unknown {
  return maskSecretsInPayload(val);
}
