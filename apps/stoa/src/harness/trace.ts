import * as fs from "fs/promises";
import process from "process";
import type { RouteKind } from "../inference/router";
import { maskSecretsForCloud } from "../secret-mask";
import type { RouteTarget, ToolCallRecord, TurnMetrics } from "../types";

export interface TurnToolTrace {
  name: string;
  ok: boolean;
}

export interface TurnTraceRecord {
  ts: string;
  sessionId: string;
  turnId: string;
  route: RouteTarget;
  model: string;
  routeKind?: RouteKind;
  failoverFrom?: string;
  promptChars: number;
  imageCount: number;
  ragExcerptCount: number;
  recalledMemoryCount: number;
  steps: number;
  toolCalls: TurnToolTrace[];
  wallMs: number;
  promptMs?: number;
  promptN?: number;
  cacheN?: number;
  cacheHitRatio?: number;
  predictedN?: number;
  predTps?: number;
  draftN?: number;
  draftAccepted?: number;
  finishReason?: string;
  repetitionLoop: boolean;
  truncated: boolean;
  interrupted: boolean;
  isRegenerate: boolean;
  error?: string;
}

export interface TurnTraceSummary {
  totalTurns: number;
  localTurns: number;
  cloudTurns: number;
  errorTurns: number;
  interruptedTurns: number;
  truncatedTurns: number;
  repetitionLoops: number;
  regenerateTurns: number;
  regenerateRate: number;
  avgWallMs: number;
  avgPredTps?: number;
  avgCacheHitRatio?: number;
  totalToolCalls: number;
  failedToolCalls: number;
  byModel: Record<string, { turns: number; errors: number; loops: number; avgTps?: number }>;
}

const MAX_TRACE_FILE_BYTES = 2 * 1024 * 1024;
const KEEP_LINES_ON_ROTATE = 1000;

export function traceFilePath(dataDir = process.dataDir): string | null {
  return dataDir ? `${dataDir}/traces/turns.jsonl` : null;
}

export function computeCacheHitRatio(promptN?: number, cacheN?: number): number | undefined {
  if (typeof cacheN !== "number" || cacheN < 0) return undefined;
  const total = cacheN + (typeof promptN === "number" && promptN > 0 ? promptN : 0);
  if (total <= 0) return undefined;
  return Math.round((cacheN / total) * 1000) / 1000;
}

export function buildTurnTrace(input: {
  sessionId: string;
  turnId: string;
  route: RouteTarget;
  model: string;
  routeKind?: RouteKind;
  failoverFrom?: string;
  promptChars: number;
  imageCount: number;
  ragExcerptCount: number;
  recalledMemoryCount: number;
  steps: number;
  toolCalls: ToolCallRecord[];
  wallMs: number;
  metrics?: TurnMetrics;
  finishReason?: string;
  truncated?: boolean;
  interrupted?: boolean;
  isRegenerate?: boolean;
  error?: string;
}): TurnTraceRecord {
  const m = input.metrics;
  const cacheHitRatio = computeCacheHitRatio(m?.promptN, m?.cacheN);
  const safeError = input.error ? maskSecretsForCloud(input.error).text.slice(0, 320) : undefined;
  return {
    ts: new Date().toISOString(),
    sessionId: input.sessionId,
    turnId: input.turnId,
    route: input.route,
    model: input.model,
    routeKind: input.routeKind,
    failoverFrom: input.failoverFrom,
    promptChars: input.promptChars,
    imageCount: input.imageCount,
    ragExcerptCount: input.ragExcerptCount,
    recalledMemoryCount: input.recalledMemoryCount,
    steps: Math.max(1, input.steps),
    toolCalls: input.toolCalls.map((tc) => ({
      name: tc.name,
      ok:
        typeof tc.result === "string" &&
        tc.result.length > 0 &&
        !/^(?:Error|Denied|Blocked|Timed out|Failed)\b/i.test(tc.result.trim()),
    })),
    wallMs: Math.max(0, Math.round(input.wallMs)),
    promptMs: m?.promptMs !== undefined ? Math.round(m.promptMs) : undefined,
    promptN: m?.promptN,
    cacheN: m?.cacheN,
    cacheHitRatio,
    predictedN: m?.predictedN,
    predTps: m?.predTps !== undefined ? Math.round(m.predTps * 10) / 10 : undefined,
    draftN: m?.draftN,
    draftAccepted: m?.draftAccepted,
    finishReason: input.finishReason,
    repetitionLoop: input.finishReason === "repetition_loop",
    truncated: Boolean(input.truncated),
    interrupted: Boolean(input.interrupted),
    isRegenerate: Boolean(input.isRegenerate),
    error: safeError,
  };
}

const traceWriteQueues = new Map<string, Promise<void>>();
const traceTextCache = new Map<string, { text: string; size: number }>();

/**
 * Appends a single privacy-safe JSONL trace line under `${dataDir}/traces/turns.jsonl`.
 * Serializes concurrent writes per file so overlapping turns never clobber each other;
 * compacts when the file grows past 2 MB; never throws into caller.
 */
export async function appendTurnTrace(
  record: TurnTraceRecord,
  dataDir = process.dataDir,
): Promise<boolean> {
  const file = traceFilePath(dataDir);
  if (!file || !dataDir) return false;
  const prev = traceWriteQueues.get(file) ?? Promise.resolve();
  let ok = false;
  const next = prev
    .catch(() => undefined)
    .then(async () => {
      try {
        await fs.mkdir(`${dataDir}/traces`, { recursive: true });
        const line = `${JSON.stringify(record)}\n`;
        const st = await fs.stat(file).catch(() => null);
        const cached = traceTextCache.get(file);
        let existing = "";
        if (!st) {
          existing = "";
        } else if (cached && cached.size === st.size) {
          existing = cached.text;
        } else {
          existing = await fs.readFile(file, "utf8").catch(() => "");
        }
        const nextBody =
          existing.length + line.length > MAX_TRACE_FILE_BYTES
            ? `${[...existing.trimEnd().split("\n").slice(-KEEP_LINES_ON_ROTATE), JSON.stringify(record)].join("\n")}\n`
            : existing + line;
        await fs.writeFile(file, nextBody);
        const afterStat = await fs.stat(file).catch(() => null);
        if (afterStat) traceTextCache.set(file, { text: nextBody, size: afterStat.size });
        ok = true;
      } catch {
        traceTextCache.delete(file);
        ok = false;
      }
    });
  traceWriteQueues.set(file, next);
  await next;
  if (traceWriteQueues.get(file) === next) traceWriteQueues.delete(file);
  return ok;
}

export async function readTurnTraces(opts?: {
  dataDir?: string;
  filePath?: string;
  limit?: number;
}): Promise<TurnTraceRecord[]> {
  const file = opts?.filePath ?? traceFilePath(opts?.dataDir ?? process.dataDir);
  if (!file) return [];
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch {
    return [];
  }
  const lines = raw
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean);
  const sliced = opts?.limit && opts.limit > 0 ? lines.slice(-opts.limit) : lines;
  const out: TurnTraceRecord[] = [];
  for (const line of sliced) {
    try {
      const parsed = JSON.parse(line) as TurnTraceRecord;
      if (parsed && typeof parsed.model === "string" && typeof parsed.wallMs === "number") {
        out.push(parsed);
      }
    } catch {
      // Ignore malformed line
    }
  }
  return out;
}

export function summarizeTurnTraces(records: TurnTraceRecord[]): TurnTraceSummary {
  const totalTurns = records.length;
  let localTurns = 0;
  let cloudTurns = 0;
  let errorTurns = 0;
  let interruptedTurns = 0;
  let truncatedTurns = 0;
  let repetitionLoops = 0;
  let regenerateTurns = 0;
  let wallSum = 0;
  let tpsSum = 0;
  let tpsCount = 0;
  let cacheSum = 0;
  let cacheCount = 0;
  let totalToolCalls = 0;
  let failedToolCalls = 0;
  const modelAgg: Record<string, { turns: number; errors: number; loops: number; tpsSum: number; tpsCount: number }> = {};

  for (const r of records) {
    if (r.route === "local") localTurns++;
    else cloudTurns++;
    if (r.error) errorTurns++;
    if (r.interrupted) interruptedTurns++;
    if (r.truncated) truncatedTurns++;
    if (r.repetitionLoop) repetitionLoops++;
    if (r.isRegenerate) regenerateTurns++;
    wallSum += r.wallMs;
    if (typeof r.predTps === "number" && r.predTps > 0) {
      tpsSum += r.predTps;
      tpsCount++;
    }
    if (typeof r.cacheHitRatio === "number") {
      cacheSum += r.cacheHitRatio;
      cacheCount++;
    }
    for (const tc of r.toolCalls) {
      totalToolCalls++;
      if (!tc.ok) failedToolCalls++;
    }
    const bucket = modelAgg[r.model] ?? { turns: 0, errors: 0, loops: 0, tpsSum: 0, tpsCount: 0 };
    bucket.turns++;
    if (r.error) bucket.errors++;
    if (r.repetitionLoop) bucket.loops++;
    if (typeof r.predTps === "number" && r.predTps > 0) {
      bucket.tpsSum += r.predTps;
      bucket.tpsCount++;
    }
    modelAgg[r.model] = bucket;
  }

  const byModel: TurnTraceSummary["byModel"] = {};
  for (const [model, agg] of Object.entries(modelAgg)) {
    byModel[model] = {
      turns: agg.turns,
      errors: agg.errors,
      loops: agg.loops,
      avgTps: agg.tpsCount > 0 ? Math.round((agg.tpsSum / agg.tpsCount) * 10) / 10 : undefined,
    };
  }

  return {
    totalTurns,
    localTurns,
    cloudTurns,
    errorTurns,
    interruptedTurns,
    truncatedTurns,
    repetitionLoops,
    regenerateTurns,
    regenerateRate: totalTurns > 0 ? Math.round((regenerateTurns / totalTurns) * 1000) / 1000 : 0,
    avgWallMs: totalTurns > 0 ? Math.round(wallSum / totalTurns) : 0,
    avgPredTps: tpsCount > 0 ? Math.round((tpsSum / tpsCount) * 10) / 10 : undefined,
    avgCacheHitRatio: cacheCount > 0 ? Math.round((cacheSum / cacheCount) * 1000) / 1000 : undefined,
    totalToolCalls,
    failedToolCalls,
    byModel,
  };
}
