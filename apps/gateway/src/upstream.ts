import type { ServerResponse } from "node:http";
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
    .filter((c) => c.baseUrl && !c.baseUrl.startsWith("cli://"))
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

export const isAnthropicUpstream = () => router.cloudUpstream.toLowerCase().includes("anthropic.com");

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

export const toChatUrl = (base: string) =>
  base.endsWith("/chat/completions") ? base : `${base}${base.endsWith("/v1") ? "" : "/v1"}/chat/completions`;

/** Cancels upstream work when the client disconnects. The request's own "close" fires as soon as its body is read. */
export function abortWhenClientLeaves(res: ServerResponse): AbortController {
  const ac = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) ac.abort();
  });
  return ac;
}

/** Copies an upstream body to the client as it arrives, then ends the response. */
export async function pipeBody(upstream: Response, res: ServerResponse): Promise<void> {
  if (upstream.body) {
    for await (const chunk of upstream.body) res.write(chunk);
  }
  res.end();
}

const OUTBOUND_SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bsk-(?:proj-|ant-api\d{2}-|or-v1-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  /\b(?:rk|pk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{25,}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/gi,
  /(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:)[^@\s/]+(@)/gi,
  /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b([A-Za-z0-9_]*(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|SECRET_ACCESS_KEY|PASSWORD)\s*[:=]\s*)(["']?)[^\s"',}]{12,}\2/gi,
];

function maskText(text: string): string {
  if (text.startsWith("data:image/")) return text;
  return OUTBOUND_SECRET_PATTERNS.reduce((out, re) => out.replace(re, "[REDACTED_SECRET]"), text);
}

/** A copy of a request body without the credentials somebody pasted into it. */
export function maskOutboundPayload(val: unknown): unknown {
  if (typeof val === "string") return maskText(val);
  if (Array.isArray(val)) return val.map(maskOutboundPayload);
  if (val && typeof val === "object") {
    return Object.fromEntries(Object.entries(val).map(([k, v]) => [k, maskOutboundPayload(v)]));
  }
  return val;
}
