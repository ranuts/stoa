import crypto from "node:crypto";
import { resolveProviderCapabilities } from "@stoa/inference/cloud-presets";
import type { ReasoningDetail } from "@stoa/inference/client";
import { sourceOf, type Target } from "./upstream.ts";

const MAX_ENTRIES = 4096;
const MAX_CHARS = 32 * 1024 * 1024;

export interface OpenAiMessage {
  role?: string;
  content: unknown;
  tool_calls?: Array<{ id: string; type: "function"; function: { name: string; arguments: string } }>;
  tool_call_id?: string;
}

/** One finished reply that called tools, with what its provider wants back in the next request. */
export interface ToolTurn {
  reasoning?: string;
  reasoningDetails: ReasoningDetail[];
  /** `extra` is Gemini's thought signature. */
  calls: Array<{ id: string; upstreamId?: string; extra?: unknown }>;
}

interface Remembered {
  source: string;
  upstreamId?: string;
  extra?: unknown;
  reasoning?: string;
  reasoningDetails: ReasoningDetail[];
  chars: number;
}

/** Oldest use first. Anthropic clients send back tool ids but none of the rest, so it is kept here under those ids. */
const remembered = new Map<string, Remembered>();
let totalChars = 0;

function forget(id: string): void {
  totalChars -= remembered.get(id)?.chars ?? 0;
  remembered.delete(id);
}

function store(id: string, entry: Omit<Remembered, "chars">): void {
  forget(id);
  const { reasoning, ...rest } = entry;
  const chars = (reasoning?.length ?? 0) + JSON.stringify([id, rest]).length;
  remembered.set(id, { ...entry, chars });
  totalChars += chars;
  for (const oldest of remembered.keys()) {
    if (remembered.size <= MAX_ENTRIES && totalChars <= MAX_CHARS) break;
    forget(oldest);
  }
}

/** Anthropic's own rule for ids. Shorter ones, like `call_0`, are counters that come back in the next conversation. */
const REUSABLE_ID = /^[a-zA-Z0-9_-]{9,}$/;

/**
 * The id a client gets for a call: the provider's own, unless Anthropic clients could not use it or it already names
 * another call. It is taken at once, so that two replies arriving together cannot share one.
 */
export function issueToolId(target: Target, upstreamId: string | undefined, history: OpenAiMessage[]): string {
  const isTaken = (id: string) =>
    remembered.has(id) || history.some((m) => m.tool_calls?.some((call) => call.id === id));
  const id =
    upstreamId && REUSABLE_ID.test(upstreamId) && !isTaken(upstreamId)
      ? upstreamId
      : // OpenAI takes at most 40 characters
        `call_${crypto.randomUUID().replaceAll("-", "")}`;
  store(id, { source: sourceOf(target), upstreamId, reasoningDetails: [] });
  return id;
}

export function rememberTurn(target: Target, turn: ToolTurn): void {
  // A local model gets no reasoning back, as in the app's own chat
  const isLocal = target.route === "local";
  const reasoning = isLocal ? undefined : turn.reasoning;
  const reasoningDetails = isLocal ? [] : turn.reasoningDetails;
  for (const { id, upstreamId, extra } of turn.calls) {
    store(id, { source: sourceOf(target), upstreamId, extra, reasoning, reasoningDetails });
  }
}

function recall(id: string, source: string): Remembered | undefined {
  const entry = remembered.get(id);
  // Another provider or model could not use it, and must not see it
  if (entry?.source !== source) return undefined;
  remembered.delete(id);
  remembered.set(id, entry);
  return entry;
}

/** Mistral's models refuse every other shape of id, here or behind another provider's address. */
const isMistral = (source: string) => /mi(?:s|x|nis)tral|codestral|devstral|magistral|pixtral/i.test(source);
const MISTRAL_ID = /^[a-zA-Z0-9]{9}$/;

/** The messages with what `target` said along with its earlier tool calls. */
export function withReplay(messages: OpenAiMessage[], target: Target, hasTools: boolean): object[] {
  const source = sourceOf(target);
  const needsMistralIds = isMistral(source);
  const wireId = (id: string, entry: Remembered | undefined): string => {
    const known = entry?.upstreamId || id;
    if (!needsMistralIds || MISTRAL_ID.test(known)) return known;
    return crypto.createHash("sha256").update(known).digest("hex").slice(0, 9);
  };
  const needsReasoning =
    target.route !== "local" &&
    hasTools &&
    Boolean(resolveProviderCapabilities(target.baseUrl).requiresReasoningReplay);
  return messages.map((m) => {
    if (m.role === "tool") {
      const id = m.tool_call_id ?? "";
      return { ...m, tool_call_id: wireId(id, recall(id, source)) };
    }
    if (m.role !== "assistant") return m;
    const calls = (m.tool_calls ?? []).map((call) => ({ call, entry: recall(call.id, source) }));
    const turn = calls.find((c) => c.entry)?.entry;
    const reasoning = turn?.reasoning ?? (needsReasoning ? "" : undefined);
    return {
      ...m,
      ...(calls.length > 0
        ? {
            tool_calls: calls.map(({ call, entry }) => ({
              ...call,
              id: wireId(call.id, entry),
              ...(entry?.extra ? { extra_content: entry.extra } : {}),
            })),
          }
        : {}),
      ...(reasoning === undefined ? {} : { reasoning_content: reasoning }),
      ...(turn && turn.reasoningDetails.length > 0 ? { reasoning_details: turn.reasoningDetails } : {}),
    };
  });
}
