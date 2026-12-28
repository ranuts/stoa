#!/usr/bin/env bun
/**
 * Inspects Stoa's local Turn Trace JSONL (`turns.jsonl`) and prints a Track 1
 * observability dashboard: route split, avg KV cache hit ratio, tok/s, loop trips,
 * regenerate rate (implicit dissatisfaction), and slowest/failing turns.
 *
 * Usage:
 *   bun scripts/inspect-traces.ts
 *   bun scripts/inspect-traces.ts --file /path/to/turns.jsonl --limit 200
 */
import os from "os";
import * as fs from "fs/promises";
import { readTurnTraces, summarizeTurnTraces } from "../../../apps/stoa/src/harness/trace";

function parseArgs(argv: string[]): { file?: string; limit: number } {
  let file: string | undefined;
  let limit = 500;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--file" && argv[i + 1]) file = argv[++i];
    else if (argv[i] === "--limit" && argv[i + 1]) limit = Math.max(1, Number(argv[++i]) || 500);
  }
  return { file, limit };
}

async function resolveDefaultTraceFile(): Promise<string | null> {
  const home = os.homedir();
  const candidates = [
    `${home}/Library/Application Support/com.chaxus.stoa/traces/turns.jsonl`,
    `${home}/.local/share/com.chaxus.stoa/traces/turns.jsonl`,
    `${home}/.stoa/traces/turns.jsonl`,
  ];
  for (const p of candidates) {
    try {
      await fs.access(p);
      return p;
    } catch {
      // try next
    }
  }
  return null;
}

const args = parseArgs(process.argv.slice(2));
const targetFile = args.file ?? (await resolveDefaultTraceFile());
if (!targetFile) {
  console.log("No turns.jsonl trace file found yet. Run a few turns in Stoa or pass --file <path>.");
  process.exit(0);
}

const records = await readTurnTraces({ filePath: targetFile, limit: args.limit });
if (records.length === 0) {
  console.log(`Trace file exists (${targetFile}) but contains 0 valid records.`);
  process.exit(0);
}

const s = summarizeTurnTraces(records);
console.log(`### Stoa Turn Trace Dashboard (${targetFile})\n`);
console.log(
  `- Turns: **${s.totalTurns}** (local ${s.localTurns} / cloud ${s.cloudTurns}) | ` +
    `Errors: **${s.errorTurns}** | Repetition loops: **${s.repetitionLoops}** | ` +
    `Regenerate rate: **${(s.regenerateRate * 100).toFixed(1)}%**`,
);
console.log(
  `- Avg wall: **${s.avgWallMs} ms** | ` +
    `Avg decode: **${s.avgPredTps !== undefined ? `${s.avgPredTps.toFixed(1)} tok/s` : "n/a"}** | ` +
    `Avg KV cache hit: **${s.avgCacheHitRatio !== undefined ? `${(s.avgCacheHitRatio * 100).toFixed(1)}%` : "n/a"}** | ` +
    `Tools: ${s.totalToolCalls} (${s.failedToolCalls} failed)`,
);
console.log("\n| Model | Turns | Errors | Loops | Avg tok/s |");
console.log("| --- | ---: | ---: | ---: | ---: |");
for (const [model, stat] of Object.entries(s.byModel)) {
  console.log(
    `| \`${model}\` | ${stat.turns} | ${stat.errors} | ${stat.loops} | ${stat.avgTps !== undefined ? stat.avgTps.toFixed(1) : "n/a"} |`,
  );
}
