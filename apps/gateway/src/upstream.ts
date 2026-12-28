import type { ServerResponse } from "node:http";
import { maskSecretsInPayload } from "@stoa/core/secret-mask";
import { buildChatUrl } from "@stoa/inference/client";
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

export const toChatUrl = (base: string) => buildChatUrl(base);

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
