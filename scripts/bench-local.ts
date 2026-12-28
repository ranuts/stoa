#!/usr/bin/env bun
/**
 * Layer A — Golden Eval v1 for any local OpenAI-compatible inference engine
 * (`llama-server`, `mlx_lm.server`, `fermion serve`, `inferrax`, `LocalMaxxer`).
 *
 * Aligned 1:1 with `chaxus/arche/tools/local_bench.py` across four real-world tasks:
 *   1. `cn-rewrite`  — Chinese contract edit preserving negation clauses
 *   2. `ts-race`     — TypeScript async race-condition fix
 *   3. `json-strict` — Exact JSON tool-schema adherence
 *   4. `long-recall` — 12K+ char needle retrieval & repetition-loop survival
 *
 * Includes automatic HTTP-400 optional-param downgrade, server PID RSS peak sampling,
 * `--json` report archival, `--diff <baseline.json>` regression comparison, and
 * offline `--self-test` via an ephemeral Bun SSE server.
 *
 * Usage:
 *   bun scripts/bench-local.ts --url http://127.0.0.1:8080 --model local --json run.json
 *   bun scripts/bench-local.ts --url http://127.0.0.1:8000 --model neutrino-2 --ultra-low-bit --diff run.json
 *   bun scripts/bench-local.ts --self-test
 */
import * as fs from "fs/promises";
import { buildChatUrl } from "../src/inference/client";
import { createRepetitionGuard } from "../src/inference/stream-guard";

interface BenchArgs {
  url: string;
  model: string;
  reasoning?: string;
  ultraLowBit: boolean;
  pid?: number;
  jsonOut?: string;
  diffPath?: string;
  selfTest: boolean;
}

function parseArgs(argv: string[]): BenchArgs {
  let url = "http://127.0.0.1:8080";
  let model = "local";
  let reasoning: string | undefined;
  let ultraLowBit = false;
  let pid: number | undefined;
  let jsonOut: string | undefined;
  let diffPath: string | undefined;
  let selfTest = false;
  for (let i = 0; i < argv.length; i++) {
    const cur = argv[i];
    if (cur === "--url" && argv[i + 1]) url = argv[++i];
    else if (cur === "--model" && argv[i + 1]) model = argv[++i];
    else if (cur === "--reasoning" && argv[i + 1]) reasoning = argv[++i];
    else if (cur === "--ultra-low-bit") ultraLowBit = true;
    else if (cur === "--pid" && argv[i + 1]) pid = Number(argv[++i]) || undefined;
    else if (cur === "--json" && argv[i + 1]) jsonOut = argv[++i];
    else if (cur === "--diff" && argv[i + 1]) diffPath = argv[++i];
    else if (cur === "--self-test") selfTest = true;
  }
  return { url, model, reasoning, ultraLowBit, pid, jsonOut, diffPath, selfTest };
}

interface CaseResult {
  id: string;
  ok: boolean;
  ttftMs: number;
  wallMs: number;
  chars: number;
  predTps?: number;
  loopTripped: boolean;
  note: string;
}

interface LocalBenchReport {
  ts: string;
  suite: "golden-eval-v1";
  url: string;
  model: string;
  ultraLowBit: boolean;
  peakRssMb?: number;
  passed: number;
  total: number;
  cases: CaseResult[];
}

function detectPortPid(urlStr: string): number | undefined {
  try {
    const u = new URL(urlStr);
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    const proc = Bun.spawnSync(["lsof", "-t", "-nP", `-iTCP:${port}`, "-sTCP:LISTEN"], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (proc.exitCode !== 0) return undefined;
    const first = proc.stdout.toString().trim().split("\n")[0]?.trim();
    const n = Number(first);
    return Number.isFinite(n) && n > 0 ? n : undefined;
  } catch {
    return undefined;
  }
}

function samplePidRssMb(pid?: number): number | undefined {
  if (!pid || pid <= 0) return undefined;
  try {
    const proc = Bun.spawnSync(["ps", "-o", "rss=", "-p", String(pid)], {
      stdout: "pipe",
      stderr: "ignore",
    });
    if (proc.exitCode !== 0) return undefined;
    const kb = Number(proc.stdout.toString().trim().split("\n")[0]?.trim());
    return Number.isFinite(kb) && kb > 0 ? Math.round((kb / 1024) * 10) / 10 : undefined;
  } catch {
    return undefined;
  }
}

async function postWithFallback(
  endpoint: string,
  body: Record<string, unknown>,
  signal: AbortSignal,
): Promise<Response> {
  const send = (payload: Record<string, unknown>) =>
    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer local" },
      body: JSON.stringify(payload),
      signal,
    });

  const first = await send(body);
  if (first.status !== 400) return first;

  const stripped = { ...body };
  for (const key of [
    "reasoning_effort",
    "min_p",
    "repeat_penalty",
    "presence_penalty",
    "chat_template_kwargs",
    "cache_prompt",
  ]) {
    delete stripped[key];
  }
  return send(stripped);
}

async function runCase(
  cfg: BenchArgs,
  id: string,
  messages: Array<{ role: string; content: string }>,
  opts: {
    maxTokens?: number;
    reasoningEffort?: "none" | "low" | "medium" | "high";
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

  const effort = cfg.reasoning ?? opts.reasoningEffort ?? "none";
  const body: Record<string, unknown> = {
    model: cfg.model,
    stream: true,
    cache_prompt: true,
    temperature: 0.2,
    max_tokens: opts.maxTokens ?? 256,
    min_p: 0.05,
    repeat_penalty: cfg.ultraLowBit ? 1.08 : 1.05,
    presence_penalty: cfg.ultraLowBit ? 0.25 : 0.1,
    reasoning_effort: effort,
    chat_template_kwargs: { enable_thinking: effort !== "none" },
    ...(opts.extra ?? {}),
    messages,
  };

  const res = await postWithFallback(endpoint, body, ac.signal);
  if (!res.ok || !res.body) {
    return {
      id,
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
    id,
    ok: verdict.ok,
    ttftMs,
    wallMs,
    chars: text.length,
    predTps,
    loopTripped,
    note: verdict.note,
  };
}

function startMockSseServer(): { url: string; stop: () => void } {
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname.endsWith("/models")) {
        return Response.json({ data: [{ id: "mock-local-q4" }] });
      }
      const body = (await req.json()) as { messages?: Array<{ content?: string }> };
      const prompt = body.messages?.[body.messages.length - 1]?.content ?? "";
      let reply = "6.6 MB (backoff 2, 10, 30 min; yield 5 min)";
      if (prompt.includes("EUR")) {
        reply = "甲方确认本补充协议项下的 12,000 USD 预算尚未批准，在收到书面签字前不得支付。";
      } else if (prompt.includes("TypeScript")) {
        reply =
          "let seq = 0; async function onInput(q: string) { const id = ++seq; const ctrl = new AbortController(); const res = await fetch('/api?q=' + q, { signal: ctrl.signal }); if (id === seq) setResults(await res.json()); }";
      } else if (prompt.includes("fill_range")) {
        reply = '{"action":"fill_range","range":"A1:A10","readonly":false}';
      }
      const stream = new ReadableStream({
        start(controller) {
          const enc = new TextEncoder();
          const step = Math.max(4, Math.floor(reply.length / 5));
          for (let i = 0; i < reply.length; i += step) {
            const piece = reply.slice(i, i + step);
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`));
          }
          controller.enqueue(
            enc.encode(`data: ${JSON.stringify({ timings: { predicted_per_second: 52.1 } })}\n\n`),
          );
          controller.enqueue(enc.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream, {
        headers: { "Content-Type": "text/event-stream" },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    stop: () => server.stop(true),
  };
}

const cfg = parseArgs(process.argv.slice(2));
const mock = cfg.selfTest ? startMockSseServer() : null;
if (mock) {
  cfg.url = mock.url;
  cfg.model = "mock-local-q4";
  cfg.pid = process.pid;
}

try {
  const targetPid = cfg.pid ?? detectPortPid(cfg.url);
  let peakRssMb = samplePidRssMb(targetPid);
  const bumpRss = () => {
    const cur = samplePidRssMb(targetPid);
    if (cur !== undefined) peakRssMb = Math.max(peakRssMb ?? 0, cur);
  };

  const filler =
    "Quarterly infrastructure review note: latency targets stay under 200 ms, storage replication stays synchronous, and audit logs rotate daily. ";
  const longPrompt =
    filler.repeat(85) +
    "\n\nCRITICAL_ARCHIVE_SIZE=6.6 MB (backoff 2, 10, 30 min; approval yield timeout 5 min).\n\n" +
    filler.repeat(35) +
    "\n\nQuestion: Reply with the exact CRITICAL_ARCHIVE_SIZE value only.";

  const cases: CaseResult[] = [];
  cases.push(
    await runCase(
      cfg,
      "cn-rewrite",
      [
        {
          role: "user",
          content:
            "将下面合同条款里的币种 EUR 全部改成 USD，保持原意不变（严禁篡改否定词），只输出修改后的条款：\n" +
            "甲方确认本补充协议项下的 12,000 EUR 预算尚未批准，在收到书面签字前不得支付。",
        },
      ],
      {
        reasoningEffort: "none",
        validate: (t, loop) => {
          if (loop) return { ok: false, note: "REPETITION LOOP" };
          const ok = t.includes("USD") && !t.includes("EUR") && (t.includes("未批准") || t.includes("尚未批准"));
          return { ok, note: ok ? "currency + negation intact" : `mutated: ${t.slice(0, 60)}` };
        },
      },
    ),
  );
  bumpRss();

  cases.push(
    await runCase(
      cfg,
      "ts-race",
      [
        {
          role: "user",
          content:
            "Fix the async race condition in this TypeScript search handler so stale responses never overwrite newer queries. Return concise code only:\n" +
            "async function onInput(q: string) { const res = await fetch('/api?q=' + q); setResults(await res.json()); }",
        },
      ],
      {
        maxTokens: 512,
        reasoningEffort: "low",
        validate: (t, loop) => {
          if (loop) return { ok: false, note: "REPETITION LOOP" };
          const ok = /AbortController|signal|requestId|latest|seq|currentQuery|cancelled/i.test(t);
          return { ok, note: ok ? "race guard present" : "missing stale-response guard" };
        },
      },
    ),
  );
  bumpRss();

  cases.push(
    await runCase(
      cfg,
      "json-strict",
      [
        {
          role: "user",
          content:
            'Return ONLY a valid JSON object (no markdown fences) with exact keys "action" ("fill_range"), "range" ("A1:A10"), and "readonly" (false).',
        },
      ],
      {
        extra: { response_format: { type: "json_object" } },
        reasoningEffort: "none",
        validate: (t, loop) => {
          if (loop) return { ok: false, note: "REPETITION LOOP" };
          try {
            const parsed = JSON.parse(t.trim().replace(/^```(?:json)?\s*|\s*```$/g, "")) as Record<string, unknown>;
            const valid =
              parsed.action === "fill_range" && parsed.range === "A1:A10" && parsed.readonly === false;
            return { ok: valid, note: valid ? "exact JSON match" : `wrong fields: ${t.slice(0, 60)}` };
          } catch {
            return { ok: false, note: `invalid JSON: ${t.slice(0, 60)}` };
          }
        },
      },
    ),
  );
  bumpRss();

  cases.push(
    await runCase(
      cfg,
      "long-recall",
      [
        { role: "system", content: "Answer strictly from the provided text without repeating yourself." },
        { role: "user", content: longPrompt },
      ],
      {
        reasoningEffort: "none",
        validate: (t, loop) => {
          if (loop) return { ok: false, note: "REPETITION LOOP TRIPPED" };
          const ok = t.includes("6.6");
          return { ok, note: ok ? "needle 6.6 MB, 0 loops" : `missed needle: ${t.slice(0, 60)}` };
        },
      },
    ),
  );
  bumpRss();

  const passed = cases.filter((c) => c.ok).length;
  const report: LocalBenchReport = {
    ts: new Date().toISOString(),
    suite: "golden-eval-v1",
    url: buildChatUrl(cfg.url),
    model: cfg.model,
    ultraLowBit: cfg.ultraLowBit,
    peakRssMb,
    passed,
    total: cases.length,
    cases,
  };

  console.log(
    `### Stoa Golden Eval v1 — \`${report.model}\` (${passed}/${cases.length} passed | Peak RSS: ${peakRssMb !== undefined ? `${peakRssMb} MB` : "n/a"})\n`,
  );
  console.log("| Task | Pass | TTFT (ms) | Wall (ms) | Speed | Loop Guard | Note |");
  console.log("| --- | --- | ---: | ---: | ---: | --- | --- |");
  for (const c of cases) {
    const tps = c.predTps
      ? `${c.predTps.toFixed(1)} tok/s`
      : `${(c.chars / Math.max(0.05, c.wallMs / 1000)).toFixed(0)} ch/s`;
    console.log(
      `| \`${c.id}\` | ${c.ok ? "PASS" : "FAIL"} | ${c.ttftMs} | ${c.wallMs} | ${tps} | ${c.loopTripped ? "TRIPPED" : "clean"} | ${c.note} |`,
    );
  }

  if (cfg.diffPath) {
    const base = JSON.parse(await fs.readFile(cfg.diffPath, "utf8")) as LocalBenchReport;
    console.log(`\n### Diff vs Baseline (\`${base.model}\`, ${base.ts})`);
    console.log(`- Score: ${base.passed}/${base.total} -> ${report.passed}/${report.total}`);
    for (const c of report.cases) {
      const prev = base.cases.find((b) => b.id === c.id);
      if (!prev) continue;
      const status = c.ok === prev.ok ? "[=]" : c.ok ? "[+]" : "[-]";
      console.log(
        `  ${status} ${c.id}: ${prev.ok ? "PASS" : "FAIL"} (${prev.ttftMs}ms) -> ${c.ok ? "PASS" : "FAIL"} (${c.ttftMs}ms)`,
      );
    }
  }

  if (cfg.jsonOut) {
    await fs.writeFile(cfg.jsonOut, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(`\nSaved JSON report -> ${cfg.jsonOut}`);
  }

  process.exit(passed === cases.length ? 0 : 1);
} finally {
  mock?.stop();
}
