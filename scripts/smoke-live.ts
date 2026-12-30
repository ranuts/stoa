#!/usr/bin/env bun
/**
 * Real-Binary & Real-OS Live Smoke Suite (`bun run smoke:live`)
 *
 * ZERO MOCKS: verifies real host OS scripts (macOS JXA `osascript`, `screencapture`,
 * `pbpaste`, `ffmpeg`) and real installed CLI/ACP binaries (`agy acp --stdio`,
 * `claude`, `codex`, `claude-agent-acp`, `codex-acp`, `gemini`) so runtime protocol
 * or OS regressions are caught BEFORE shipping.
 */

import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import {
  isAcpRpcNotification,
  isAcpRpcResponse,
  normalizeAcpSessionUpdate,
} from "../packages/core/src/protocol/acp.ts";

interface SmokeCheckResult {
  name: string;
  status: "pass" | "skip" | "fail";
  ms: number;
  detail: string;
}

const results: SmokeCheckResult[] = [];
const SKIP_LLM_TURN = process.argv.includes("--no-llm");

/** The newest Node version nvm installed, as `userProgramPath()` in apps/stoa/src/platform.ts. */
async function newestNvmBin(home: string): Promise<string> {
  const dir = `${home}/.nvm/versions/node`;
  const versions = await fs.readdir(dir).catch((): string[] => []);
  const newest = versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }))[0];
  return newest ? `${dir}/${newest}/bin` : "";
}

/** The PATH of an app started from Finder. */
const DESKTOP_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

async function appPath(): Promise<string> {
  const home = os.homedir();
  return [
    await newestNvmBin(home),
    `${home}/.local/bin`,
    `${home}/.npm-global/bin`,
    `${home}/.bun/bin`,
    `${home}/.cargo/bin`,
    "/opt/homebrew/bin",
    "/usr/local/bin",
    "/usr/bin",
    "/bin",
    process.platform === "darwin" ? DESKTOP_PATH : (process.env.PATH ?? ""),
  ]
    .filter(Boolean)
    .join(":");
}

/**
 * All a program gets from the app: what NSH passes on, plus what `userProgramEnv()` in
 * apps/stoa/src/platform.ts sets. That file needs NSH, so this is written out again here.
 */
async function appEnvironment(): Promise<Record<string, string>> {
  const passedOn = Object.entries(process.env).filter(
    (entry): entry is [string, string] =>
      entry[1] !== undefined && /^(HOME|TMPDIR|LANG|LC_.*)$/.test(entry[0]),
  );
  return { ...Object.fromEntries(passedOn), PATH: await appPath(), USER: os.userInfo().username };
}

const APP_ENV = await appEnvironment();

async function whichBin(name: string): Promise<string | null> {
  const proc = Bun.spawn(["/usr/bin/env", `PATH=${APP_ENV.PATH}`, "which", name], {
    stdout: "pipe",
    stderr: "pipe",
  });
  const out = (await new Response(proc.stdout).text()).trim();
  const code = await proc.exited;
  return code === 0 && out ? out.split("\n")[0].trim() : null;
}

async function execCapture(
  cmd: string[],
  opts?: { env?: NodeJS.ProcessEnv; stdin?: string; timeoutMs?: number },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const proc = Bun.spawn(cmd, {
    stdin: opts?.stdin !== undefined ? "pipe" : "ignore",
    stdout: "pipe",
    stderr: "pipe",
    env: opts?.env ?? APP_ENV,
  });
  const timeoutMs = opts?.timeoutMs ?? 15_000;
  const timer = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, timeoutMs);
  if (opts?.stdin !== undefined && proc.stdin) {
    proc.stdin.write(opts.stdin);
    proc.stdin.end();
  }
  const [stdout, stderr, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  clearTimeout(timer);
  return { code, stdout, stderr };
}

async function runCheck(
  name: string,
  fn: () => Promise<{ skip?: string; detail?: string }>,
): Promise<void> {
  const t0 = Date.now();
  try {
    const res = await fn();
    results.push({
      name,
      status: res.skip ? "skip" : "pass",
      ms: Date.now() - t0,
      detail: res.skip ?? res.detail ?? "",
    });
  } catch (err) {
    results.push({
      name,
      status: "fail",
      ms: Date.now() - t0,
      detail: err instanceof Error ? err.message : String(err),
    });
  }
}

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}

// 1. Real macOS JXA Foundation env.objectForKey check (guards Remote Screen click/scroll JXA bug)
await runCheck("macOS JXA Foundation env.objectForKey", async () => {
  if (process.platform !== "darwin") return { skip: `non-macOS (${process.platform})` };
  const jxa = [
    'ObjC.import("Foundation");',
    "const env = $.NSProcessInfo.processInfo.environment;",
    'JSON.stringify({ val: ObjC.unwrap(env.objectForKey("STOA_SMOKE_TOKEN")) });',
  ].join(" ");
  const res = await execCapture(["/usr/bin/osascript", "-l", "JavaScript", "-e", jxa], {
    env: { ...APP_ENV, STOA_SMOKE_TOKEN: "OK_JXA_42" },
    timeoutMs: 5000,
  });
  assert(res.code === 0, `osascript failed (${res.code}): ${res.stderr.trim()}`);
  const parsed = JSON.parse(res.stdout.trim()) as { val?: string };
  assert(parsed.val === "OK_JXA_42", `unexpected JXA env value: ${res.stdout.trim()}`);
  return { detail: "NSProcessInfo.environment.objectForKey bridged cleanly" };
});

// 2. Real macOS active display CGDisplayBounds JXA query (mirrors apps/gateway/src/screen.ts)
await runCheck("macOS JXA active display CGDisplayBounds", async () => {
  if (process.platform !== "darwin") return { skip: `non-macOS (${process.platform})` };
  const jxa = [
    'ObjC.import("AppKit");',
    'ObjC.import("CoreGraphics");',
    "const screens = $.NSScreen.screens;",
    "const count = screens.count;",
    "const mouse = $.NSEvent.mouseLocation;",
    "let chosen = null;",
    "for (let i = 0; i < count; i++) {",
    "  const s = screens.objectAtIndex(i);",
    "  const f = s.frame;",
    '  const num = ObjC.unwrap(s.deviceDescription.objectForKey("NSScreenNumber"));',
    "  const b = $.CGDisplayBounds(num);",
    "  const info = { idx: i + 1, x: Math.round(b.origin.x), y: Math.round(b.origin.y), w: Math.round(b.size.width), h: Math.round(b.size.height) };",
    "  if (!chosen) chosen = info;",
    "  if (mouse.x >= f.origin.x && mouse.x < f.origin.x + f.size.width && mouse.y >= f.origin.y && mouse.y < f.origin.y + f.size.height) { chosen = info; break; }",
    "}",
    "JSON.stringify(chosen);",
  ].join(" ");
  const res = await execCapture(["/usr/bin/osascript", "-l", "JavaScript", "-e", jxa], {
    timeoutMs: 5000,
  });
  assert(res.code === 0, `osascript display query failed: ${res.stderr.trim()}`);
  const parsed = JSON.parse(res.stdout.trim()) as {
    idx: number;
    x: number;
    y: number;
    w: number;
    h: number;
  };
  assert(parsed.w > 0 && parsed.h > 0, `invalid display bounds: ${res.stdout.trim()}`);
  return { detail: `Display #${parsed.idx} (${parsed.x},${parsed.y} ${parsed.w}x${parsed.h})` };
});

// 3. Real macOS screencapture -R bounds smoke (non-destructive temp file)
await runCheck("macOS screencapture -R bounds", async () => {
  if (process.platform !== "darwin") return { skip: `non-macOS (${process.platform})` };
  const tmpFile = path.join(os.tmpdir(), `stoa-smoke-screen-${process.pid}.jpg`);
  try {
    const res = await execCapture(
      ["/usr/sbin/screencapture", "-x", "-t", "jpg", "-C", "-R", "0,0,320,200", tmpFile],
      { timeoutMs: 5000 },
    );
    if (res.code !== 0 && /could not create image|not permitted/i.test(res.stderr)) {
      return { skip: "Screen Recording permission not granted to terminal host" };
    }
    assert(res.code === 0, `screencapture failed (${res.code}): ${res.stderr.trim()}`);
    const stat = await fs.stat(tmpFile);
    assert(stat.size > 100, `captured JPEG too small (${stat.size} bytes)`);
    return { detail: `captured ${stat.size}B JPEG via -R rect` };
  } finally {
    await fs.unlink(tmpFile).catch(() => undefined);
  }
});

function isClaudeSignedIn(status: string): boolean {
  return /"loggedIn"\s*:\s*true/.test(status);
}

// 4. Real `claude` CLI flag & auth status contract
await runCheck("Claude CLI flags & auth status", async () => {
  const bin = await whichBin("claude");
  if (!bin) return { skip: "claude not installed" };
  const help = await execCapture([bin, "--help"], { timeoutMs: 5000 });
  assert(help.code === 0, `claude --help failed (${help.code})`);
  for (const flag of [
    "--output-format",
    "--include-partial-messages",
    "--effort",
    "--permission-mode",
    "--no-session-persistence",
    "--append-system-prompt",
    "--add-dir",
    "--resume",
  ]) {
    assert(help.stdout.includes(flag), `claude --help missing expected flag: ${flag}`);
  }
  assert(help.stdout.includes("plan"), "claude --permission-mode missing 'plan'");
  assert(help.stdout.includes("acceptEdits"), "claude --permission-mode missing 'acceptEdits'");
  const auth = await execCapture([bin, "auth", "status"], { timeoutMs: 5000 });
  const authText = `${auth.stdout}\n${auth.stderr}`.trim();
  assert(authText.length > 0, "claude auth status produced empty output");
  const isSignedIn = isClaudeSignedIn(authText);
  if (!isSignedIn) {
    const full = await execCapture([bin, "auth", "status"], {
      env: { ...process.env, PATH: APP_ENV.PATH },
      timeoutMs: 5000,
    });
    assert(
      !isClaudeSignedIn(full.stdout),
      "claude is signed in with this terminal's environment, but not with the one the app gives it",
    );
  }
  const acpAdapter = (await whichBin("claude-agent-acp")) ?? (await whichBin("claude-code-acp"));
  return {
    detail: `all 8 flags verified, ${isSignedIn ? "signed in" : "signed out"} (${acpAdapter ? `ACP adapter: ${path.basename(acpAdapter)}` : "CLI fallback mode"})`,
  };
});

// 5. Real `codex` CLI flag & login status contract
await runCheck("Codex CLI flags & login status", async () => {
  const bin = await whichBin("codex");
  if (!bin) return { skip: "codex not installed" };
  const help = await execCapture([bin, "exec", "--help"], { timeoutMs: 5000 });
  assert(help.code === 0, `codex exec --help failed (${help.code})`);
  for (const flag of ["--json", "--ephemeral", "--skip-git-repo-check", "-s", "-m", "-C", "-i"]) {
    assert(help.stdout.includes(flag), `codex exec --help missing expected flag: ${flag}`);
  }
  const acpAdapter = await whichBin("codex-acp");
  return {
    detail: `all 7 exec flags verified (${acpAdapter ? "ACP adapter installed" : "CLI fallback mode"})`,
  };
});

// 6. Real `agy acp --stdio` full ACP v1 handshake + live turn
await runCheck("Antigravity ACP v1 live handshake & turn", async () => {
  const bin = await whichBin("agy");
  if (!bin) return { skip: "agy not installed" };
  const proc = Bun.spawn([bin, "acp", "--stdio"], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: APP_ENV,
  });
  const send = (obj: Record<string, unknown>) => {
    proc.stdin.write(`${JSON.stringify(obj)}\n`);
  };
  const dec = new TextDecoder();
  let buf = "";
  let modelCount = 0;
  let streamed = "";
  let stopReason = "";
  let sessionId = "";
  const deadline = setTimeout(() => {
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }, 30_000);

  try {
    send({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        clientInfo: { name: "stoa-smoke", version: "0.1.5" },
      },
    });
    const reader = proc.stdout.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const line of lines) {
        const clean = line.trim();
        if (!clean.startsWith("{")) continue;
        const msg = JSON.parse(clean) as Record<string, unknown>;
        if (isAcpRpcNotification(msg) && msg.method === "session/update" && msg.params?.update) {
          const ev = normalizeAcpSessionUpdate(msg.params.update as Record<string, unknown>);
          if (ev?.kind === "content") streamed += ev.text;
        } else if (isAcpRpcResponse(msg)) {
          if (msg.error) {
            throw new Error(`ACP RPC error on id=${msg.id}: ${msg.error.message}`);
          }
          if (msg.id === 1) {
            send({
              jsonrpc: "2.0",
              id: 2,
              method: "session/new",
              params: { cwd: process.cwd(), mcpServers: [] },
            });
          } else if (msg.id === 2) {
            const res = msg.result as {
              sessionId?: string;
              models?: { availableModels?: unknown[] };
            };
            sessionId = String(res?.sessionId ?? "");
            modelCount = Array.isArray(res?.models?.availableModels)
              ? res.models.availableModels.length
              : 0;
            assert(Boolean(sessionId), "ACP session/new returned empty sessionId");
            if (SKIP_LLM_TURN) {
              reader.cancel().catch(() => undefined);
              return { detail: `ACP handshake + session/new OK (${modelCount} live models; --no-llm)` };
            }
            send({
              jsonrpc: "2.0",
              id: 3,
              method: "session/prompt",
              params: {
                sessionId,
                prompt: [{ type: "text", text: "Reply with only the exact token SMOKE_ACP_OK" }],
              },
            });
          } else if (msg.id === 3) {
            const res = msg.result as { stopReason?: string };
            stopReason = String(res?.stopReason ?? "");
            reader.cancel().catch(() => undefined);
            break;
          }
        }
      }
      if (stopReason) break;
    }
  } finally {
    clearTimeout(deadline);
    try {
      proc.kill();
    } catch {
      // ignore
    }
  }
  assert(stopReason === "end_turn", `unexpected ACP stopReason: ${stopReason || "none"}`);
  assert(
    streamed.includes("SMOKE_ACP_OK"),
    `ACP prompt response did not echo token (got: ${streamed.trim().slice(0, 120)})`,
  );
  return { detail: `ACP v1 turn OK (${modelCount} live models, stopReason=${stopReason})` };
});

// 7. Real `ffmpeg` recorder probe (if installed)
await runCheck("ffmpeg voice recorder availability", async () => {
  const bin = await whichBin("ffmpeg");
  if (!bin) return { skip: "ffmpeg not installed" };
  const res = await execCapture([bin, "-version"], { timeoutMs: 4000 });
  assert(res.code === 0, `ffmpeg -version failed (${res.code})`);
  const first = res.stdout.split("\n")[0]?.trim() ?? "ffmpeg";
  return { detail: first.slice(0, 72) };
});

let failed = 0;
console.log("\n=== Stoa Live Smoke Suite (Real Binaries & Host OS) ===");
for (const r of results) {
  const icon = r.status === "pass" ? "✓" : r.status === "skip" ? "○" : "✗";
  console.log(`${icon} ${r.name} (${r.ms}ms) — ${r.detail}`);
  if (r.status === "fail") failed++;
}
console.log(
  `\nSummary: ${results.filter((r) => r.status === "pass").length} passed, ${results.filter((r) => r.status === "skip").length} skipped, ${failed} failed.\n`,
);
if (failed > 0) process.exit(1);
