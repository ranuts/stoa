#!/usr/bin/env bun
/**
 * Local LLM benchmark harness for Stoa (`llama-server`, `mlx_lm.server`, `fermion serve`).
 * Measures real-world Stoa workloads instead of marketing scores:
 *   1. Short coding & Chinese Q&A latency (TTFT + tok/s)
 *   2. Strict JSON tool-calling adherence
 *   3. Long-context (12K+ chars) recall & repetition-loop survival (using Stoa's repetition guard)
 *
 * Usage:
 *   bun scripts/bench-local.ts --url http://127.0.0.1:8080 --model local
 *   bun scripts/bench-local.ts --url http://127.0.0.1:8000 --model neutrino-2 --reasoning low
 */
import { buildChatUrl } from "../src/inference/client";
import { createRepetitionGuard } from "../src/inference/stream-guard";

interface BenchArgs {
  url: string;
  model: string;
  reasoning?: string;
}

function parseArgs(argv: string[]): BenchArgs {
  let url = "http://127.0.0.1:8080";
  let model = "local";
  let reasoning: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur === "--url" && argv[i + 1]) url = argv[++i];
    else if (cur === "--model" && argv[i + 1]) model = argv[++i];
    else if (cur === "--reasoning" && argv[i + 1]) reasoning = argv[++i];
  }
  return { url, model, reasoning };
}

interface CaseResult {
  name: string;
  ok: boolean;
  ttftMs: number;
  wallMs: number;
  chars: number;
  predTps?: number;
  loopTripped: boolean;
  note: string;
}

async function runCase(
  cfg: BenchArgs,
  name: string,
  messages: Array<{ role: string; content: string }>,
  opts: {
    extra?: Record<string, unknown>;
    validate: (text: string, loopTripped: boolean) => { ok: boolean; note: string };
  },
): Promise<CaseResult> {
  const endpoint = buildChatUrl(cfg.url);
  const t0 = performance.now();
  let ttftMs = 0;
  let text = "";
  let predTps: number | undefined;
  let loopTripped = false;
  const guard = createRepetitionGuard();
  const ac = new AbortController();

  const body: Record<string, unknown> = {
    model: cfg.model,
    stream: true,
    temperature: 0.3,
    min_p: 0.05,
    repeat_penalty: 1.06,
    ...(cfg.reasoning ? { reasoning_effort: cfg.reasoning } : {}),
    ...(opts.extra ?? {}),
    messages,
  };

  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer local" },
    body: JSON.stringify(body),
    signal: ac.signal,
  });
  if (!res.ok || !res.body) {
    return {
      name,
      ok: false,
      ttftMs: 0,
      wallMs: Math.round(performance.now() - t0),
      chars: 0,
      loopTripped: false,
      note: `HTTP ${res.status}`,
    };
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const raw of lines) {
        const line = raw.trim();
        if (!line.startsWith("data:")) continue;
        const data = line.slice(5).trim();
        if (!data || data === "[DONE]") continue;
        try {
          const chunk = JSON.parse(data) as {
            choices?: Array<{ delta?: { content?: string; reasoning_content?: string } }>;
            timings?: { predicted_per_second?: number };
          };
          if (chunk.timings?.predicted_per_second) predTps = chunk.timings.predicted_per_second;
          const piece = chunk.choices?.[0]?.delta?.content ?? "";
          if (piece) {
            if (ttftMs === 0) ttftMs = Math.round(performance.now() - t0);
            text += piece;
            if (guard.push(piece)) {
              loopTripped = true;
              ac.abort();
              break;
            }
          }
        } catch {
          // ignore partial SSE chunk
        }
      }
      if (loopTripped) break;
    }
  } catch {
    if (!loopTripped) throw new Error("Stream aborted unexpectedly");
  } finally {
    void reader.cancel().catch(() => {});
  }

  const wallMs = Math.round(performance.now() - t0);
  const verdict = opts.validate(text, loopTripped);
  return {
    name,
    ok: verdict.ok,
    ttftMs,
    wallMs,
    chars: text.length,
    predTps,
    loopTripped,
    note: verdict.note,
  };
}

const cfg = parseArgs(process.argv.slice(2));
console.log(`Stoa Local Bench -> ${buildChatUrl(cfg.url)} (model=${cfg.model})`);

const fillerParagraph =
  "Stoa routes local inference through llama-server, Apple MLX, or Fermion while keeping tools sandboxed inside the active workspace. ";
const longContextPrompt =
  fillerParagraph.repeat(95) +
  "\n\nCRITICAL RECORD: The fallback retry backoff sequence is 2, 10, and 30 minutes, and the approval yield timeout is 5 minutes.\n\n" +
  fillerParagraph.repeat(40) +
  "\n\nQuestion: What are the exact retry backoff minutes and approval yield timeout from the CRITICAL RECORD? Reply in 2 concise sentences in Chinese.";

const cases: CaseResult[] = [
  await runCase(
    cfg,
    "1. Short Chinese + Code Fix",
    [
      { role: "system", content: "You are a concise engineering assistant." },
      {
        role: "user",
        content:
          "用三句话解释为什么在 Apple Silicon 上把 KV Cache 设为 K=Q8_0、V=Q4_0 比默认 FP16 更快更省内存。",
      },
    ],
    {
      validate: (t, loop) => ({
        ok: !loop && t.trim().length > 30,
        note: loop ? "REPETITION LOOP" : `${t.trim().length} chars`,
      }),
    },
  ),
  await runCase(
    cfg,
    "2. Strict JSON Tool Schema",
    [
      {
        role: "system",
        content: 'Return ONLY valid JSON: {"tool":"read_file","path":string,"startLine":number,"endLine":number}',
      },
      { role: "user", content: "Read lines 10 to 45 of src/inference/engine.ts" },
    ],
    {
      extra: { response_format: { type: "json_object" } },
      validate: (t, loop) => {
        if (loop) return { ok: false, note: "REPETITION LOOP" };
        try {
          const parsed = JSON.parse(t.trim().replace(/^```json\s*|\s*```$/g, "")) as Record<string, unknown>;
          const valid =
            parsed.tool === "read_file" &&
            parsed.path === "src/inference/engine.ts" &&
            parsed.startLine === 10 &&
            parsed.endLine === 45;
          return { ok: valid, note: valid ? "exact JSON match" : `wrong fields: ${t.slice(0, 80)}` };
        } catch {
          return { ok: false, note: `invalid JSON: ${t.slice(0, 80)}` };
        }
      },
    },
  ),
  await runCase(
    cfg,
    "3. Long-Context Recall & Loop Survival",
    [
      { role: "system", content: "Answer strictly from the provided text without repeating yourself." },
      { role: "user", content: longContextPrompt },
    ],
    {
      validate: (t, loop) => {
        if (loop) return { ok: false, note: "REPETITION LOOP TRIPPED" };
        const hasNumbers = t.includes("2") && t.includes("10") && t.includes("30") && t.includes("5");
        return { ok: hasNumbers, note: hasNumbers ? "exact recall, 0 loops" : `missed facts: ${t.slice(0, 80)}` };
      },
    },
  ),
];

console.log("");
for (const c of cases) {
  const tps = c.predTps ? `${c.predTps.toFixed(1)} tok/s` : `${(c.chars / Math.max(0.05, c.wallMs / 1000)).toFixed(0)} ch/s`;
  console.log(
    `${c.ok ? "✓" : "✗"} ${c.name.padEnd(40)} TTFT ${String(c.ttftMs).padStart(5)}ms | Wall ${String(c.wallMs).padStart(5)}ms | ${tps.padStart(10)} | ${c.note}`,
  );
}
const passed = cases.filter((c) => c.ok).length;
console.log(`\nSummary: ${passed}/${cases.length} passed`);
process.exit(passed === cases.length ? 0 : 1);
