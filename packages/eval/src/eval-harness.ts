#!/usr/bin/env bun
/**
 * Layer B — Deterministic Stoa Harness & Control-Plane Golden Eval.
 *
 * Exercises real Stoa production code paths offline (<1s) across five Track 1 pillars:
 *   1. Auto-Router accuracy (`recommendRoute` on 16 labeled CN/EN prompts)
 *   2. Structure-aware RAG recall & fenced-code integrity (`retrieveFromDocuments`, `applyLocalRagIfLong`)
 *   3. Rolling history compaction preserving recent turns & budget (`compactConversationHistory`)
 *   4. Dynamic tool pruning & sensitive-path sandbox (`selectToolsForTurn`, `checkReadPathSecurity`)
 *   5. Hardware auto-tuner (>32K draft step-down, RAM KV tiers) & streaming repetition loop guard
 *
 * Usage:
 *   bun scripts/eval-harness.ts
 *   bun scripts/eval-harness.ts --json /tmp/harness-baseline.json
 *   bun scripts/eval-harness.ts --diff /tmp/harness-baseline.json
 */
import * as fs from "fs/promises";
import type { RouteKind } from "@stoa/inference/router";
import type { ChatMessage } from "@stoa/core/types";

// Provide headless virtual `nsh` + `nsh-proc` shims BEFORE importing Stoa modules outside `nsh` runtime.
Bun.plugin({
  name: "nsh-headless-stub",
  setup(build) {
    build.onResolve({ filter: /^nsh(?:\/.*)?$/ }, (args) => ({ path: args.path, namespace: "nsh-stub" }));
    build.onResolve({ filter: /^nsh-proc$/ }, () => ({ path: "nsh-proc", namespace: "nsh-proc" }));
    build.onLoad({ filter: /.*/, namespace: "nsh-stub" }, () => ({
      contents: [
        "export const Picker = {};",
        "export const FileDialog = {};",
        "export const isAvailable = () => false;",
        "export const Clipboard = {};",
        "export const Storage = { get: () => null, set: () => {}, remove: () => {} };",
        "export const signal = (v: unknown) => ({ value: v });",
        "export const computed = (fn: () => unknown) => ({ value: fn() });",
        "export const effect = () => () => {};",
        "export const untracked = <T,>(fn: () => T) => fn();",
        "export const openUrl = () => {};",
      ].join("\n"),
      loader: "ts",
    }));
    build.onLoad({ filter: /.*/, namespace: "nsh-proc" }, () => ({
      contents: [
        'import proc from "node:process";',
        "export default proc;",
        "export const run = async () => ({ code: 0, stdout: '', stderr: '' });",
        "export const spawn = () => { throw new Error('spawn unavailable in headless eval'); };",
      ].join("\n"),
      loader: "ts",
    }));
    build.onLoad({ filter: /\/src\/.*\.ts$/ }, async (args) => {
      const text = await fs.readFile(args.path, "utf8");
      if (!text.includes('from "process"')) return undefined;
      return {
        contents: text.replaceAll('from "process"', 'from "nsh-proc"'),
        loader: "ts",
      };
    });
  },
});

const { checkReadPathSecurity } = await import("../../../apps/stoa/src/harness/tools/sandbox");
const { selectToolsForTurn } = await import("../../../apps/stoa/src/harness/tools/schema");
const { recommendLocalTuning } = await import("@stoa/inference/auto-tuner");
const { MODELS } = await import("@stoa/inference/models");
const { recommendRoute } = await import("@stoa/inference/router");
const { createRepetitionGuard } = await import("@stoa/inference/stream-guard");
const {
  applyLocalRagIfLong,
  compactConversationHistory,
  retrieveFromDocuments,
} = await import("../../../apps/stoa/src/harness/rag");
type AttachedDocument = import("../../../apps/stoa/src/harness/rag").AttachedDocument;

interface EvalCaseResult {
  id: string;
  suite: string;
  passed: boolean;
  score: number;
  detail: string;
}

interface HarnessEvalReport {
  ts: string;
  suite: "stoa-harness-v1";
  passed: number;
  total: number;
  avgScore: number;
  cases: EvalCaseResult[];
}

function parseArgs(argv: string[]): { jsonOut?: string; diffPath?: string } {
  let jsonOut: string | undefined;
  let diffPath: string | undefined;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--json" && argv[i + 1]) jsonOut = argv[++i];
    else if (argv[i] === "--diff" && argv[i + 1]) diffPath = argv[++i];
  }
  return { jsonOut, diffPath };
}

function evalAutoRouter(): EvalCaseResult {
  const labeled: Array<{ prompt: string; hasImages: boolean; expected: RouteKind }> = [
    { prompt: "What error is shown in this screenshot?", hasImages: true, expected: "vision" },
    { prompt: "提取图片里的表格数字", hasImages: true, expected: "vision" },
    { prompt: "x".repeat(15_000), hasImages: false, expected: "long" },
    { prompt: "长文合同全文：" + "条款内容说明。".repeat(2500), hasImages: false, expected: "long" },
    { prompt: "Fix the async race condition in our fetch handler", hasImages: false, expected: "hard" },
    { prompt: "帮我排查这个并发死锁和竞态问题", hasImages: false, expected: "hard" },
    { prompt: "Why does this mutex deadlock under load?", hasImages: false, expected: "hard" },
    { prompt: "帮我证明这个概率方程的收敛性", hasImages: false, expected: "hard" },
    { prompt: "Stack trace shows TypeError in reducer", hasImages: false, expected: "hard" },
    { prompt: "水池进水和排水数学题怎么算", hasImages: false, expected: "hard" },
    { prompt: "帮我把这段周报润色得自然一点", hasImages: false, expected: "chat" },
    { prompt: "把合同里的 EUR 改成 USD，保留否定词", hasImages: false, expected: "chat" },
    { prompt: "Summarize these 3 bullet points into a short Slack update", hasImages: false, expected: "chat" },
    { prompt: "Explain what KV cache quantization does in two sentences", hasImages: false, expected: "chat" },
    { prompt: "写一个简短的 Git commit message", hasImages: false, expected: "chat" },
    { prompt: "Translate this paragraph to concise English", hasImages: false, expected: "chat" },
  ];

  let hits = 0;
  const misses: string[] = [];
  for (const item of labeled) {
    const rec = recommendRoute(item.prompt, item.hasImages);
    if (rec.kind === item.expected) hits++;
    else misses.push(`${item.expected}!=${rec.kind}`);
  }
  const score = hits / labeled.length;
  return {
    id: "router-accuracy",
    suite: "routing",
    passed: score >= 0.95,
    score: Math.round(score * 1000) / 1000,
    detail: `${hits}/${labeled.length} exact (${(score * 100).toFixed(1)}%)${misses.length ? ` misses=${misses.join(",")}` : ""}`,
  };
}

function evalStructureAwareRag(): EvalCaseResult {
  const codeBlock = [
    "```ts",
    "export function computeWiredLimitMb(ramGb: number): number {",
    "  return ramGb <= 16 ? 13312 : Math.round(ramGb * 1024 * 0.85);",
    "}",
    "```",
  ].join("\n");

  const filler = "General release note: UI layout updated, minor icon spacing adjusted, and localization keys verified.\n\n";
  const docs: AttachedDocument[] = [
    {
      id: "doc-1",
      name: "tuning-guide.md",
      chars: 0,
      text: `${filler.repeat(18)}## macOS GPU Wired Memory\n${codeBlock}\n\nCritical archive checksum is 9142 and archive size is 6.6 MB.\n\n${filler.repeat(18)}`,
    },
    {
      id: "doc-2",
      name: "changelog.md",
      chars: 0,
      text: `${filler.repeat(24)}## OTA Policy\nMinimum runtime is 0.11.0 and approval yield timeout is 5 minutes.\n`,
    },
  ];
  for (const d of docs) d.chars = d.text.length;

  const r1 = retrieveFromDocuments(docs, "computeWiredLimitMb 13312 macOS GPU wired memory", 3);
  const r2 = retrieveFromDocuments(docs, "approval yield timeout 5 minutes OTA", 3);
  const longRag = applyLocalRagIfLong(
    `${filler.repeat(40)}\nKEY_NEEDLE: fallback backoff is 2, 10, 30 minutes.\n${filler.repeat(40)}\nQuestion: What is the fallback backoff in KEY_NEEDLE?`,
    1800,
  );

  const hitCode = r1.contextBlock.includes("13312") && r1.contextBlock.includes("computeWiredLimitMb");
  const codeFenceBalanced = ((r1.contextBlock.match(/```/g) ?? []).length % 2) === 0;
  const hitOta = r2.contextBlock.includes("5 minutes") && r2.contextBlock.includes("0.11.0");
  const hitLong = longRag.compacted && longRag.prompt.includes("2, 10, 30");

  const checks = [hitCode, codeFenceBalanced, hitOta, hitLong];
  const okCount = checks.filter(Boolean).length;
  return {
    id: "rag-recall-and-fences",
    suite: "context",
    passed: okCount === checks.length,
    score: okCount / checks.length,
    detail: `code=${hitCode} balancedFence=${codeFenceBalanced} ota=${hitOta} longCompact=${hitLong}`,
  };
}

function evalHistoryCompaction(): EvalCaseResult {
  const history: ChatMessage[] = [];
  for (let i = 0; i < 14; i++) {
    history.push({
      id: `u-${i}`,
      role: "user",
      content:
        i === 0
          ? "CRITICAL CONSTRAINT: Always keep currency in USD and preserve negation clauses untouched. " + "Context note. ".repeat(40)
          : `Turn ${i} detailed architecture discussion about KV cache slots and batching. ` + "Detail text. ".repeat(35),
    });
    history.push({
      id: `a-${i}`,
      role: "assistant",
      content: `Acknowledged turn ${i}. ` + "Summary detail. ".repeat(35),
    });
  }
  const beforeChars = history.reduce((sum, m) => sum + m.content.length, 0);
  const compacted = compactConversationHistory(history, 2400, 4);
  const afterChars = compacted.reduce((sum, m) => sum + m.content.length, 0);
  const keptLatest = compacted[compacted.length - 1]?.id === "a-13";
  const reduced = afterChars < beforeChars * 0.4;
  const ok = keptLatest && reduced && compacted.length < history.length;
  return {
    id: "history-compaction",
    suite: "context",
    passed: ok,
    score: ok ? 1 : 0,
    detail: `msgs ${history.length}->${compacted.length}, chars ${beforeChars}->${afterChars}, latestKept=${keptLatest}`,
  };
}

function evalToolPruningAndSandbox(): EvalCaseResult {
  const readonlyTools = selectToolsForTurn({
    toolsEnabled: true,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: true,
    userText: "Read src/types.ts and explain it",
    permissionMode: "readonly",
    routeTarget: "local",
    platform: "macos",
  });
  const readonlyNames = readonlyTools.map((t) => t.function.name);
  const noMutating =
    readonlyNames.length > 0 &&
    readonlyNames.includes("read_text_file") &&
    !readonlyNames.includes("write_text_file") &&
    !readonlyNames.includes("edit_file") &&
    !readonlyNames.includes("run_shell");

  const noWorkspaceTools = selectToolsForTurn({
    toolsEnabled: true,
    webSearchEnabled: false,
    canWebSearch: false,
    hasWorkspace: false,
    userText: "Hello",
    permissionMode: "ask",
    routeTarget: "local",
    platform: "macos",
  });
  const noWorkspaceNames = noWorkspaceTools.map((t) => t.function.name);
  const noFsWithoutWorkspace =
    noWorkspaceNames.length > 0 &&
    !noWorkspaceNames.includes("glob_files") &&
    !noWorkspaceNames.includes("search_workspace") &&
    !noWorkspaceNames.includes("edit_file");

  const envBlock = checkReadPathSecurity("/workspace/stoa/.env", "/workspace/stoa");
  const sshBlock = checkReadPathSecurity("/Users/demo/.ssh/id_rsa", "/workspace/stoa");
  const safeInside = checkReadPathSecurity("/workspace/stoa/README.md", "/workspace/stoa");

  const checks = [
    noMutating,
    noFsWithoutWorkspace,
    !envBlock.allowed,
    !sshBlock.allowed,
    safeInside.allowed && !safeInside.requiresApproval,
  ];
  const passedN = checks.filter(Boolean).length;
  return {
    id: "tool-pruning-and-sandbox",
    suite: "safety",
    passed: passedN === checks.length,
    score: passedN / checks.length,
    detail: `readonlySafe=${noMutating} (${readonlyNames.length} tools) noWsPruned=${noFsWithoutWorkspace} (${noWorkspaceNames.length} tools) envBlocked=${!envBlock.allowed} sshBlocked=${!sshBlock.allowed} safeRead=${safeInside.allowed}`,
  };
}

function evalAutoTunerAndLoopGuard(): EvalCaseResult {
  const neutrino = MODELS.find((m) => m.id === "neutrino-2");
  const qwenIq2 = MODELS.find((m) => m.id === "qwen3.5-35b-ud-iq2");
  const gemma12b = MODELS.find((m) => m.id === "gemma4-12b");
  if (!neutrino || !qwenIq2 || !gemma12b) {
    return { id: "tuner-and-loop-guard", suite: "inference", passed: false, score: 0, detail: "missing catalog models" };
  }

  const hw16 = { totalRamGb: 16, usableBudgetGb: 11, wiredUnlockMb: 0, detected: true };
  const hw32 = { totalRamGb: 32, usableBudgetGb: 24, wiredUnlockMb: 0, detected: true };
  const tNeutrino = recommendLocalTuning(neutrino, hw16, { platform: "macos" });
  const tIq2 = recommendLocalTuning(qwenIq2, hw16, { platform: "macos" });
  const t64k = recommendLocalTuning(
    gemma12b,
    hw32,
    { platform: "macos", desiredContext: "64k-q4" },
  );

  const guard = createRepetitionGuard();
  const tableClean = !guard.push("| --- | --- | --- | --- | --- | --- |\n".repeat(6));
  const loopUnit = "Therefore we must re-check the quantized attention cache now. ";
  let trippedAt = 0;
  for (let i = 1; i <= 6; i++) {
    if (guard.push(loopUnit)) {
      trippedAt = i;
      break;
    }
  }

  const checks = [
    tNeutrino.backend === "fermion" && tNeutrino.sampling.presencePenalty >= 0.25,
    tIq2.sampling.repeatPenalty >= 1.08 && tIq2.cpuMoeOffload,
    t64k.contextMode === "64k-q4" && !t64k.ecoMode && t64k.specMode !== "draft",
    tableClean && trippedAt === 4,
  ];
  const okN = checks.filter(Boolean).length;
  return {
    id: "tuner-and-loop-guard",
    suite: "inference",
    passed: okN === checks.length,
    score: okN / checks.length,
    detail: `neutrino=${tNeutrino.backend} iq2Offload=${tIq2.cpuMoeOffload} ctx64k=${t64k.contextMode} eco=${t64k.ecoMode} draft64k=${t64k.specMode} loopTrip=${trippedAt}`,
  };
}

const args = parseArgs(process.argv.slice(2));
const cases: EvalCaseResult[] = [
  evalAutoRouter(),
  evalStructureAwareRag(),
  evalHistoryCompaction(),
  evalToolPruningAndSandbox(),
  evalAutoTunerAndLoopGuard(),
];

const passed = cases.filter((c) => c.passed).length;
const avgScore = Math.round((cases.reduce((s, c) => s + c.score, 0) / cases.length) * 1000) / 1000;
const report: HarnessEvalReport = {
  ts: new Date().toISOString(),
  suite: "stoa-harness-v1",
  passed,
  total: cases.length,
  avgScore,
  cases,
};

console.log(`### Stoa Harness Golden Eval (${report.suite}) — ${passed}/${cases.length} passed (avg ${(avgScore * 100).toFixed(1)}%)\n`);
console.log("| Case | Suite | Pass | Score | Detail |");
console.log("| --- | --- | --- | ---: | --- |");
for (const c of cases) {
  console.log(`| \`${c.id}\` | ${c.suite} | ${c.passed ? "PASS" : "FAIL"} | ${(c.score * 100).toFixed(1)}% | ${c.detail} |`);
}

if (args.diffPath) {
  const base = JSON.parse(await fs.readFile(args.diffPath, "utf8")) as HarnessEvalReport;
  const delta = Math.round((report.avgScore - base.avgScore) * 1000) / 10;
  console.log(`\n### Diff vs Baseline (${base.ts})`);
  console.log(`- Overall score: ${(base.avgScore * 100).toFixed(1)}% -> ${(report.avgScore * 100).toFixed(1)}% (${delta >= 0 ? "+" : ""}${delta.toFixed(1)} pts)`);
  for (const c of report.cases) {
    const prev = base.cases.find((b) => b.id === c.id);
    if (!prev) continue;
    const d = Math.round((c.score - prev.score) * 1000) / 10;
    const marker = d > 0 ? "[+]" : d < 0 ? "[-]" : "[=]";
    console.log(`  ${marker} ${c.id}: ${(prev.score * 100).toFixed(1)}% -> ${(c.score * 100).toFixed(1)}%`);
  }
}

if (args.jsonOut) {
  await fs.writeFile(args.jsonOut, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  console.log(`\nSaved JSON report -> ${args.jsonOut}`);
}

process.exit(passed === cases.length ? 0 : 1);
