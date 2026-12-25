/**
 * Self-contained Node.js HTTP proxy script launched via `node --input-type=module -e`
 * with runtime configuration (including Cloud API key & auth token) passed over stdin
 * so secrets never appear in `ps` args or predictable temp files.
 */
export const BLACK_FRAME_MAX_CH = 10;
export const BLACK_FRAME_MAX_AVG = 1.5;

/**
 * Classifies a downsampled 24-bit BGR or 32-bit BGRA BMP buffer as a solid-black
 * capture (asleep/locked macOS display or missing Screen Recording permission).
 * Uses AND semantics so dark fullscreen terminals with sparse bright text are never blocked.
 */
export function isBlackBmpBytes(bmp: Uint8Array): boolean {
  if (!bmp || bmp.byteLength < 70) return false;
  const view = new DataView(bmp.buffer, bmp.byteOffset, bmp.byteLength);
  const offset = view.getUint32(10, true);
  const width = Math.abs(view.getInt32(18, true));
  const height = Math.abs(view.getInt32(22, true));
  const bpp = view.getUint16(28, true);
  if (offset >= bmp.byteLength || width <= 0 || height <= 0 || (bpp !== 24 && bpp !== 32)) {
    return false;
  }
  const bytesPerPixel = bpp / 8;
  const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4;
  let maxCh = 0;
  let sum = 0;
  let count = 0;
  for (let row = 0; row < height; row++) {
    const rowStart = offset + row * rowStride;
    if (rowStart + width * bytesPerPixel > bmp.byteLength) break;
    for (let col = 0; col < width; col++) {
      const px = rowStart + col * bytesPerPixel;
      const b = bmp[px] ?? 0;
      const g = bmp[px + 1] ?? 0;
      const r = bmp[px + 2] ?? 0;
      if (b > maxCh) maxCh = b;
      if (g > maxCh) maxCh = g;
      if (r > maxCh) maxCh = r;
      sum += b + g + r;
      count += 3;
    }
  }
  if (count === 0) return false;
  const avg = sum / count;
  return maxCh < BLACK_FRAME_MAX_CH && avg < BLACK_FRAME_MAX_AVG;
}

export const EMBEDDED_GATEWAY_SCRIPT = `import { execFile as execFileCb, spawn as spawnChild } from "node:child_process";
import crypto from "node:crypto";
import http from "node:http";
import { promisify } from "node:util";
const execFileAsync = promisify(execFileCb);
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let cfgResolve;
const cfgPromise = new Promise((r) => { cfgResolve = r; });
let latestDesktopState = null;
let latestWireSnapshot = null;
const connectedPeers = new Map();
const relayPeers = new Map();
const revokedClientIds = new Set();
let lastPeerEmitAt = 0;
let forwardRevokeToRelay = null;

function emitPeers(force = false) {
  const now = Date.now();
  if (!force && now - lastPeerEmitAt < 4000) return;
  lastPeerEmitAt = now;
  const list = [];
  const seen = new Set();
  for (const [id, info] of relayPeers.entries()) {
    seen.add(id);
    list.push({
      id: info.id,
      name: info.name,
      platform: info.platform,
      transport: "relay",
      ip: info.ip || "5G",
      lastSeenAt: info.lastSeenAt || now,
    });
  }
  for (const [id, info] of connectedPeers.entries()) {
    if (now - info.lastSeenAt > 90000) {
      connectedPeers.delete(id);
      continue;
    }
    if (seen.has(id)) continue;
    list.push({
      id: info.id,
      name: info.name,
      platform: info.platform,
      transport: info.transport,
      ip: info.ip,
      lastSeenAt: info.lastSeenAt,
    });
  }
  console.log(JSON.stringify({ __stoa_peers: list }));
}

const peerPruneTimer = setInterval(() => {
  if (connectedPeers.size === 0) return;
  const before = connectedPeers.size;
  const now = Date.now();
  for (const [id, info] of connectedPeers.entries()) {
    if (now - info.lastSeenAt > 90000) connectedPeers.delete(id);
  }
  if (connectedPeers.size !== before) emitPeers(true);
}, 15000);
if (peerPruneTimer && typeof peerPruneTimer.unref === "function") peerPruneTimer.unref();

// Exit cleanly if parent desktop process closes stdin (prevents orphan gateway + caffeinate)
let shutdownCleanup = null;
const cleanExit = () => {
  try { if (typeof shutdownCleanup === "function") shutdownCleanup(); } catch {}
  process.exit(0);
};
rl.on("close", cleanExit);
process.on("SIGTERM", cleanExit);
process.on("SIGINT", cleanExit);

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const msg = JSON.parse(trimmed);
    if (cfgResolve) {
      const r = cfgResolve;
      cfgResolve = null;
      r(msg);
    } else if (msg && msg.type === "state" && msg.snapshot) {
      latestWireSnapshot = msg.snapshot;
      latestDesktopState = {
        ...msg.snapshot,
        sessions: Array.isArray(msg.snapshot.sessions)
          ? msg.snapshot.sessions
          : (latestDesktopState && Array.isArray(latestDesktopState.sessions)
              ? latestDesktopState.sessions
              : []),
      };
      if (typeof onDesktopStateChanged === "function") onDesktopStateChanged();
    } else if (msg && msg.type === "router_config") {
      if (typeof msg.cloudUpstream === "string") CLOUD_UPSTREAM = trimSlash(msg.cloudUpstream);
      if (typeof msg.cloudApiKey === "string") CLOUD_KEY = msg.cloudApiKey;
      if (typeof msg.cloudModel === "string" && msg.cloudModel.trim()) CLOUD_MODEL = msg.cloudModel.trim();
      if (typeof msg.autoRoute === "boolean") AUTO_ROUTE = msg.autoRoute;
      if (Array.isArray(msg.failoverCandidates)) FAILOVER_CANDIDATES = msg.failoverCandidates;
      CLOUD_HTTP_READY = Boolean(CLOUD_UPSTREAM && CLOUD_KEY && !CLOUD_UPSTREAM.toLowerCase().startsWith("cli://"));
    } else if (msg && msg.type === "revoke_peer" && typeof msg.clientId === "string" && msg.clientId) {
      revokedClientIds.add(msg.clientId);
      connectedPeers.delete(msg.clientId);
      relayPeers.delete(msg.clientId);
      if (typeof forwardRevokeToRelay === "function") forwardRevokeToRelay(msg.clientId);
      emitPeers(true);
    }
  } catch {
    // ignore malformed IPC line
  }
});

let onDesktopStateChanged = null;

const cfg = await cfgPromise;
const PORT = Number(cfg.port || process.env.STOA_GATEWAY_PORT || 11435);
const ALLOW_LAN = Boolean(cfg.allowLan) && Boolean(cfg.authToken);
const HOST = ALLOW_LAN ? "0.0.0.0" : "127.0.0.1";
const DATA_DIR = String(cfg.dataDir || process.env.STOA_DATA_DIR || "");
const trimSlash = (s) => { let r = s; while (r.endsWith("/")) r = r.slice(0, -1); return r; };
const LOCAL_UPSTREAM = trimSlash(String(cfg.localUpstream || process.env.STOA_LOCAL_UPSTREAM || "http://127.0.0.1:8080"));
let CLOUD_UPSTREAM = trimSlash(String(cfg.cloudUpstream || process.env.STOA_CLOUD_UPSTREAM || ""));
let CLOUD_KEY = String(cfg.cloudApiKey || "");
let CLOUD_HTTP_READY = Boolean(CLOUD_UPSTREAM && CLOUD_KEY && !CLOUD_UPSTREAM.toLowerCase().startsWith("cli://"));
let CLOUD_MODEL = String(cfg.cloudModel || process.env.STOA_CLOUD_MODEL || "gpt-4o-mini");
let AUTO_ROUTE = true;
let FAILOVER_CANDIDATES = [];
const AUTH_TOKEN = String(cfg.authToken || "");
const COMPANION_TOKEN = String(cfg.companionToken || AUTH_TOKEN);
const E2EE_KEY = String(cfg.e2eeKey || "");
const PAIR_PIN = String(cfg.pairPin || "").replace(/\D/g, "").slice(0, 6);
const pinAttemptsByIp = new Map();

let e2eeCryptoKeyPromise = null;
function b64ToU8(b64) {
  const norm = String(b64 || "").replace(/-/g, "+").replace(/_/g, "/");
  const pad = norm.length % 4 === 0 ? "" : "=".repeat(4 - (norm.length % 4));
  return new Uint8Array(Buffer.from(norm + pad, "base64"));
}
function getE2eeKeyObj() {
  if (!E2EE_KEY || !globalThis.crypto?.subtle) return null;
  if (!e2eeCryptoKeyPromise) {
    const raw = b64ToU8(E2EE_KEY);
    if (raw.byteLength !== 32) return null;
    e2eeCryptoKeyPromise = globalThis.crypto.subtle.importKey(
      "raw",
      raw,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
  }
  return e2eeCryptoKeyPromise;
}
async function encryptE2eeEnvelope(payload, kind) {
  const key = await getE2eeKeyObj();
  if (!key) return null;
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const plain = new TextEncoder().encode(JSON.stringify(payload));
  const ct = await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain);
  return {
    type: "e2ee",
    kind,
    iv: Buffer.from(iv).toString("base64"),
    ct: Buffer.from(new Uint8Array(ct)).toString("base64"),
  };
}
async function decryptE2eeEnvelope(env) {
  const key = await getE2eeKeyObj();
  if (!key || !env?.iv || !env?.ct) return null;
  try {
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv: b64ToU8(env.iv) },
      key,
      b64ToU8(env.ct),
    );
    const parsed = JSON.parse(new TextDecoder().decode(plain));
    // Replay protection for incoming mobile commands (3-minute window)
    if (
      parsed &&
      typeof parsed === "object" &&
      typeof parsed._ts === "number" &&
      Math.abs(Date.now() - parsed._ts) > 180_000
    ) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}
const RELAY_ORIGIN = trimSlash(String(cfg.relayOrigin || ""));
const RELAY_SECRET = String(cfg.relaySecret || "");
const RELAY_ROOM_ID = String(cfg.relayRoomId || "");
const KEEP_AWAKE = cfg.keepAwake !== false;
const MAX_BODY_BYTES = 10 * 1024 * 1024;
let tmpSeq = 0;

// Prevent macOS idle/AC system sleep while Gateway & Mobile Bridge are active (display can still sleep; auto-releases on exit)
if (KEEP_AWAKE && process.platform === "darwin") {
  try {
    const caff = spawnChild("/usr/bin/caffeinate", ["-i", "-s", "-w", String(process.pid)], {
      stdio: "ignore",
      detached: false,
    });
    caff.on("error", () => {});
  } catch {
    // non-fatal if caffeinate unavailable
  }
}

// Remote Desktop screen capture & input synthesis (macOS native, zero external deps)
let cachedScreenSize = { w: 1440, h: 900, at: 0 };
let lastDisplayWakeAt = 0;
function wakeMacDisplay(seconds = 20) {
  if (process.platform !== "darwin") return;
  const now = Date.now();
  if (now - lastDisplayWakeAt < 8000) return;
  lastDisplayWakeAt = now;
  try {
    const child = spawnChild("/usr/bin/caffeinate", ["-u", "-t", String(Math.max(5, Math.min(60, seconds)))], {
      stdio: "ignore",
      detached: false,
    });
    child.on("error", () => {});
  } catch {}
}

async function isMacDisplayAsleep() {
  if (process.platform !== "darwin") return false;
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", [
      "-l", "JavaScript", "-e",
      'ObjC.import("CoreGraphics"); JSON.stringify({ asleep: Boolean($.CGDisplayIsAsleep($.CGMainDisplayID())) });',
    ], { timeout: 2000 });
    return Boolean(JSON.parse(stdout.trim())?.asleep);
  } catch {
    return false;
  }
}

function isBlackBmpBuffer(bmp) {
  if (!bmp || bmp.length < 70) return false;
  const offset = bmp.readUInt32LE(10);
  const width = Math.abs(bmp.readInt32LE(18));
  const height = Math.abs(bmp.readInt32LE(22));
  const bpp = bmp.readUInt16LE(28);
  if (offset >= bmp.length || width <= 0 || height <= 0 || (bpp !== 24 && bpp !== 32)) return false;
  const bytesPerPixel = bpp / 8;
  const rowStride = Math.ceil((width * bytesPerPixel) / 4) * 4;
  let maxCh = 0;
  let sum = 0;
  let count = 0;
  for (let row = 0; row < height; row++) {
    const rowStart = offset + row * rowStride;
    if (rowStart + width * bytesPerPixel > bmp.length) break;
    for (let col = 0; col < width; col++) {
      const px = rowStart + col * bytesPerPixel;
      const b = bmp[px];
      const g = bmp[px + 1];
      const r = bmp[px + 2];
      if (b > maxCh) maxCh = b;
      if (g > maxCh) maxCh = g;
      if (r > maxCh) maxCh = r;
      sum += b + g + r;
      count += 3;
    }
  }
  if (count === 0) return false;
  const avg = sum / count;
  return maxCh < ${BLACK_FRAME_MAX_CH} && avg < ${BLACK_FRAME_MAX_AVG};
}

async function isMostlyBlackJpeg(jpgPath, jpgBytes) {
  // Normal 1280px desktop screenshots are 40KB-250KB; solid-black captures are tiny (<24KB).
  if (jpgBytes >= 24000) return false;
  const bmpPath = jpgPath + ".luma.bmp";
  try {
    await execFileAsync("/usr/bin/sips", ["-z", "8", "12", "-s", "format", "bmp", jpgPath, "--out", bmpPath], { timeout: 2500 });
    const bmp = await fs.readFile(bmpPath);
    return isBlackBmpBuffer(bmp);
  } catch {
    return false;
  } finally {
    await fs.unlink(bmpPath).catch(() => {});
  }
}

async function getMacScreenSize() {
  if (Date.now() - cachedScreenSize.at < 30000 && cachedScreenSize.w > 0) {
    return { w: cachedScreenSize.w, h: cachedScreenSize.h };
  }
  if (process.platform !== "darwin") return { w: 1440, h: 900 };
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", [
      "-l", "JavaScript", "-e",
      'ObjC.import("CoreGraphics"); const m = $.CGMainDisplayID(); JSON.stringify({ w: Number($.CGDisplayPixelsWide(m)), h: Number($.CGDisplayPixelsHigh(m)) });',
    ], { timeout: 3000 });
    const parsed = JSON.parse(stdout.trim());
    if (parsed.w > 0 && parsed.h > 0) {
      cachedScreenSize = { w: parsed.w, h: parsed.h, at: Date.now() };
      return { w: parsed.w, h: parsed.h };
    }
  } catch {}
  return { w: cachedScreenSize.w, h: cachedScreenSize.h };
}

let captureInFlight = false;
async function captureScreenFrame(previousHash = "") {
  if (process.platform !== "darwin") {
    return { dataUrl: "", width: 0, height: 0, ts: Date.now(), error: "Remote Screen is currently supported on macOS desktop." };
  }
  if (captureInFlight) return null;
  captureInFlight = true;
  const screenDir = DATA_DIR ? path.join(DATA_DIR, "screen-tmp") : path.join(os.tmpdir(), \`stoa-screen-\${process.pid}\`);
  const randHex = crypto.randomBytes(8).toString("hex");
  const tmpFile = path.join(screenDir, \`frame-\${++tmpSeq}-\${randHex}.jpg\`);
  try {
    await fs.mkdir(screenDir, { recursive: true, mode: 0o700 });
    const needsSleepCheck = Date.now() - lastDisplayWakeAt >= 8000;
    const wasAsleep = needsSleepCheck ? await isMacDisplayAsleep() : false;
    wakeMacDisplay(25);
    if (wasAsleep) {
      await new Promise((r) => setTimeout(r, 550));
    }
    const { w, h } = await getMacScreenSize();
    const runCapture = async () => {
      await execFileAsync("/usr/sbin/screencapture", ["-x", "-t", "jpg", "-C", tmpFile], { timeout: 4000 });
      await execFileAsync("/usr/bin/sips", ["-Z", "1280", "-s", "formatOptions", "58", tmpFile, "--out", tmpFile], { timeout: 4000 });
      return fs.readFile(tmpFile);
    };
    let buf = await runCapture();
    if (await isMostlyBlackJpeg(tmpFile, buf.length)) {
      // Display may still be waking from sleep — force wake once and retry capture
      lastDisplayWakeAt = 0;
      wakeMacDisplay(30);
      await new Promise((r) => setTimeout(r, 700));
      buf = await runCapture();
      if (await isMostlyBlackJpeg(tmpFile, buf.length)) {
        return {
          dataUrl: "",
          width: w,
          height: h,
          ts: Date.now(),
          error: "Mac screen captured black — display may be locked/asleep, or re-enable Screen Recording for Stoa in macOS System Settings → Privacy & Security.",
        };
      }
    }
    const hash = crypto.createHash("sha1").update(buf).digest("hex");
    if (previousHash && hash === previousHash) {
      return { unchanged: true, hash, width: w, height: h, ts: Date.now() };
    }
    return {
      dataUrl: \`data:image/jpeg;base64,\${buf.toString("base64")}\`,
      hash,
      width: w,
      height: h,
      ts: Date.now(),
    };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err || "Capture failed");
    const permErr = msg.includes("could not create image")
      ? "Screen Recording permission required on Mac (Settings → Privacy & Access)"
      : msg.slice(0, 180);
    return { dataUrl: "", width: 0, height: 0, ts: Date.now(), error: permErr };
  } finally {
    captureInFlight = false;
    await fs.unlink(tmpFile).catch(() => {});
  }
}

const MAC_KEY_CODES = {
  Enter: 36,
  Return: 36,
  Escape: 53,
  Tab: 48,
  Backspace: 51,
  Delete: 117,
  Space: 49,
  ArrowUp: 126,
  ArrowDown: 125,
  ArrowLeft: 123,
  ArrowRight: 124,
};

async function executeScreenInput(cmd) {
  if (process.platform !== "darwin") {
    return { ok: false, error: "Remote control is currently supported on macOS desktop." };
  }
  try {
    const action = String(cmd.action || "");
    if (action === "wake") {
      lastDisplayWakeAt = 0;
      wakeMacDisplay(30);
      await new Promise((r) => setTimeout(r, 500));
      return { ok: true };
    }
    wakeMacDisplay(25);
    if (action === "click" || action === "double_click" || action === "right_click") {
      const { w, h } = await getMacScreenSize();
      const nx = Math.max(0, Math.min(1, Number(cmd.x ?? 0.5)));
      const ny = Math.max(0, Math.min(1, Number(cmd.y ?? 0.5)));
      const px = Math.round(nx * w);
      const py = Math.round(ny * h);
      const jxa = \`
ObjC.import("CoreGraphics");
const env = ObjC.unwrap($.NSProcessInfo.processInfo.environment);
const x = Number(ObjC.unwrap(env.objectForKey("STOA_X")));
const y = Number(ObjC.unwrap(env.objectForKey("STOA_Y")));
const act = ObjC.unwrap(env.objectForKey("STOA_ACT"));
const pt = $.CGPointMake(x, y);
const move = $.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, pt, $.kCGMouseButtonLeft);
$.CGEventPost($.kCGHIDEventTap, move);
if (act === "right_click") {
  const d = $.CGEventCreateMouseEvent(null, $.kCGEventRightMouseDown, pt, $.kCGMouseButtonRight);
  const u = $.CGEventCreateMouseEvent(null, $.kCGEventRightMouseUp, pt, $.kCGMouseButtonRight);
  $.CGEventPost($.kCGHIDEventTap, d);
  $.CGEventPost($.kCGHIDEventTap, u);
} else {
  const clicks = act === "double_click" ? 2 : 1;
  for (let i = 1; i <= clicks; i++) {
    const d = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseDown, pt, $.kCGMouseButtonLeft);
    const u = $.CGEventCreateMouseEvent(null, $.kCGEventLeftMouseUp, pt, $.kCGMouseButtonLeft);
    $.CGEventSetIntegerValueField(d, $.kCGMouseEventClickState, i);
    $.CGEventSetIntegerValueField(u, $.kCGMouseEventClickState, i);
    $.CGEventPost($.kCGHIDEventTap, d);
    $.CGEventPost($.kCGHIDEventTap, u);
  }
}
\`;
      await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], {
        env: { ...process.env, STOA_X: String(px), STOA_Y: String(py), STOA_ACT: action },
        timeout: 4000,
      });
      return { ok: true };
    }

    if (action === "scroll") {
      const dy = Math.max(-30, Math.min(30, Math.round(Number(cmd.dy ?? 0))));
      const jxa = \`
ObjC.import("CoreGraphics");
const env = ObjC.unwrap($.NSProcessInfo.processInfo.environment);
const dy = Number(ObjC.unwrap(env.objectForKey("STOA_DY")));
const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitLine, 1, dy);
$.CGEventPost($.kCGHIDEventTap, ev);
\`;
      await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], {
        env: { ...process.env, STOA_DY: String(dy) },
        timeout: 4000,
      });
      return { ok: true };
    }

    if (action === "type") {
      const text = String(cmd.text ?? "").slice(0, 2000);
      if (!text) return { ok: true };
      // Use pbcopy + Cmd+V so CJK, Emoji, and multi-line text input work reliably everywhere on macOS
      await new Promise((resolve, reject) => {
        const pb = spawnChild("/usr/bin/pbcopy", [], { stdio: ["pipe", "ignore", "ignore"] });
        pb.on("error", reject);
        pb.on("close", (code) => (code === 0 ? resolve() : reject(new Error("pbcopy failed"))));
        pb.stdin.end(text, "utf8");
      });
      await execFileAsync("/usr/bin/osascript", [
        "-e", 'tell application "System Events" to keystroke "v" using command down',
      ], { timeout: 4000 });
      return { ok: true };
    }

    if (action === "key") {
      const key = String(cmd.key ?? "");
      const mods = Array.isArray(cmd.modifiers) ? cmd.modifiers : [];
      const usingParts = [];
      if (mods.includes("cmd") || mods.includes("meta")) usingParts.push("command down");
      if (mods.includes("ctrl")) usingParts.push("control down");
      if (mods.includes("alt")) usingParts.push("option down");
      if (mods.includes("shift")) usingParts.push("shift down");
      const usingClause = usingParts.length > 0 ? \` using {\${usingParts.join(", ")}}\` : "";
      if (Object.hasOwn(MAC_KEY_CODES, key)) {
        const code = MAC_KEY_CODES[key];
        await execFileAsync("/usr/bin/osascript", [
          "-e", \`tell application "System Events" to key code \${code}\${usingClause}\`,
        ], { timeout: 4000 });
        return { ok: true };
      }
      if (key.length === 1) {
        const ch = key.charCodeAt(0);
        const isAlnum = (ch >= 48 && ch <= 57) || (ch >= 65 && ch <= 90) || (ch >= 97 && ch <= 122);
        if (isAlnum) {
          await execFileAsync("/usr/bin/osascript", [
            "-e", \`tell application "System Events" to keystroke "\${key.toLowerCase()}"\${usingClause}\`,
          ], { timeout: 4000 });
          return { ok: true };
        }
      }
      return { ok: false, error: \`Unsupported key: \${key}\` };
    }
    return { ok: false, error: "Unknown screen input action" };
  } catch (err) {
    const msg = String(err?.stderr || err?.message || err || "Input failed");
    return {
      ok: false,
      error: msg.includes("1002") || msg.includes("not allowed")
        ? "Accessibility permission required on Mac (Settings → Privacy & Access)"
        : msg.slice(0, 180),
    };
  }
}

if (RELAY_ORIGIN && RELAY_ROOM_ID && COMPANION_TOKEN) {
  const emitRemoteCmd = (cmd) => {
    if (cmd && cmd.type) {
      console.log(JSON.stringify({
        __stoa_remote: cmd.type,
        sessionId: cmd.sessionId,
        text: cmd.text,
        modelId: cmd.modelId,
        mode: cmd.mode,
        enabled: cmd.enabled,
        webSearchEnabled: cmd.webSearchEnabled,
        enableThinking: cmd.enableThinking,
        decision: cmd.decision,
        feedback: cmd.feedback,
      }));
    }
  };

  const registerRelayPin = () => {
    if (!PAIR_PIN || !RELAY_ORIGIN || !RELAY_ROOM_ID) return;
    const headers = { "Content-Type": "application/json" };
    if (RELAY_SECRET) headers["X-Relay-Secret"] = RELAY_SECRET;
    void fetch(\`\${RELAY_ORIGIN}/pair/register\`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        code: PAIR_PIN,
        roomId: RELAY_ROOM_ID,
        token: COMPANION_TOKEN,
        name: String(os.hostname() || "").trim().replace(/\.local$/, "") || "Desktop",
        e2eeKey: E2EE_KEY,
      }),
    }).catch(() => {});
  };
  registerRelayPin();
  const pinRefreshTimer = setInterval(registerRelayPin, 8 * 60 * 1000);
  if (pinRefreshTimer && typeof pinRefreshTimer.unref === "function") pinRefreshTimer.unref();

  if (typeof globalThis.WebSocket === "function") {
    const wsScheme = RELAY_ORIGIN.startsWith("https://")
      ? "wss://" + RELAY_ORIGIN.slice("https://".length)
      : RELAY_ORIGIN.startsWith("http://")
        ? "ws://" + RELAY_ORIGIN.slice("http://".length)
        : RELAY_ORIGIN;
    const keyParam = RELAY_SECRET ? \`&key=\${encodeURIComponent(RELAY_SECRET)}\` : "";
    const wsUrl = \`\${wsScheme}/room/\${RELAY_ROOM_ID}/stoa/v1/ws?role=desktop&token=\${encodeURIComponent(COMPANION_TOKEN)}\${keyParam}\`;
    let ws = null;
    let backoffMs = 2000;
    let pingTimer = null;
    let screenStreaming = false;
    let screenTimer = null;
    let screenIdleStopTimer = null;
    let lastScreenHash = "";
    let lastScreenInputAt = 0;
    let unchangedStreak = 0;

    const sendScreenFrameNow = async (force = false) => {
      if (!ws || ws.readyState !== 1) return;
      const frame = await captureScreenFrame(force ? "" : lastScreenHash);
      if (!frame || !ws || ws.readyState !== 1) return;
      if (frame.unchanged) {
        unchangedStreak++;
        return;
      }
      unchangedStreak = 0;
      if (frame.hash) lastScreenHash = frame.hash;
      try {
        const frameObj = {
          type: "screen_frame",
          dataUrl: frame.dataUrl || "",
          width: frame.width || 0,
          height: frame.height || 0,
          error: frame.error,
          ts: frame.ts || Date.now(),
        };
        const enc = await encryptE2eeEnvelope(frameObj, "screen_frame");
        ws.send(JSON.stringify(enc || frameObj));
      } catch {}
    };

    const stopScreenStream = () => {
      screenStreaming = false;
      lastScreenHash = "";
      unchangedStreak = 0;
      if (screenTimer) { clearTimeout(screenTimer); screenTimer = null; }
      if (screenIdleStopTimer) { clearTimeout(screenIdleStopTimer); screenIdleStopTimer = null; }
    };

    shutdownCleanup = () => {
      stopScreenStream();
      if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
      try { if (ws && ws.readyState <= 1) ws.close(1000, "shutdown"); } catch {}
    };

    const scheduleNextFrame = () => {
      if (!screenStreaming || !ws || ws.readyState !== 1) return;
      // Adaptive FPS: ~3 FPS right after user input, 0.5 FPS when screen is static, 1.3 FPS normal
      const sinceInput = Date.now() - lastScreenInputAt;
      const intervalMs = sinceInput < 3500 ? 350 : unchangedStreak >= 3 ? 2000 : 750;
      screenTimer = setTimeout(async () => {
        await sendScreenFrameNow(false);
        scheduleNextFrame();
      }, intervalMs);
    };

    const startScreenStream = () => {
      if (screenIdleStopTimer) clearTimeout(screenIdleStopTimer);
      // Auto-stop after 3 minutes of no control/refresh activity as a safety cap
      screenIdleStopTimer = setTimeout(stopScreenStream, 180000);
      if (screenStreaming) return;
      screenStreaming = true;
      lastScreenHash = "";
      unchangedStreak = 0;
      void sendScreenFrameNow(true).then(() => scheduleNextFrame());
    };

    const sendStateNow = (full = false) => {
      if (ws && ws.readyState === 1) {
        const snap = full ? latestDesktopState : (latestWireSnapshot || latestDesktopState);
        if (!snap) return;
        const isDelta = !full && !Array.isArray(snap.sessions);
        void (async () => {
          try {
            const enc = await encryptE2eeEnvelope(snap, "state");
            if (ws && ws.readyState === 1) {
              const out = enc
                ? { ...enc, ...(isDelta ? { delta: true } : {}) }
                : { type: "state", state: snap };
              ws.send(JSON.stringify(out));
            }
          } catch {
            // reconnect will sync state
          }
        })();
      }
    };
    onDesktopStateChanged = () => sendStateNow(false);
    forwardRevokeToRelay = (clientId) => {
      if (ws && ws.readyState === 1) {
        try {
          ws.send(JSON.stringify({ type: "revoke_peer", clientId }));
        } catch {}
      }
    };

    let reconnectTimer = null;
    let pongTimer = null;
    const connectRelayWs = () => {
      reconnectTimer = null;
      try {
        const sock = new globalThis.WebSocket(wsUrl);
        ws = sock;
        sock.addEventListener("open", () => {
          backoffMs = 2000;
          sendStateNow(true);
          registerRelayPin();
          if (pingTimer) clearInterval(pingTimer);
          if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
          // "ping" is answered at Cloudflare edge without waking Durable Object from hibernation
          pingTimer = setInterval(() => {
            if (sock.readyState === 1) {
              try {
                sock.send("ping");
                if (pongTimer) clearTimeout(pongTimer);
                pongTimer = setTimeout(() => {
                  try { sock.close(); } catch {}
                }, 10000);
              } catch {}
            }
          }, 30000);
        });
        sock.addEventListener("message", (ev) => {
          if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
          const raw = typeof ev.data === "string" ? ev.data : "";
          if (!raw || raw === "pong") return;
          try {
            const msg = JSON.parse(raw);
            if (msg && msg.type === "request_state") {
              sendStateNow(true);
              return;
            }
            if (msg && msg.type === "peers" && Array.isArray(msg.peers)) {
              relayPeers.clear();
              for (const p of msg.peers) {
                if (p && typeof p.id === "string" && !revokedClientIds.has(p.id)) {
                  relayPeers.set(p.id, p);
                }
              }
              emitPeers(true);
              return;
            }
            if (msg && msg.type === "e2ee" && msg.iv && msg.ct) {
              void decryptE2eeEnvelope(msg).then((cmd) => {
                if (!cmd || typeof cmd !== "object") return;
                if (cmd.type === "screen_control") {
                  if (cmd.action === "start") startScreenStream();
                  else if (cmd.action === "stop") stopScreenStream();
                  else if (cmd.action === "snapshot") void sendScreenFrameNow(true);
                } else if (cmd.type === "screen_input") {
                  lastScreenInputAt = Date.now();
                  unchangedStreak = 0;
                  if (screenIdleStopTimer) {
                    clearTimeout(screenIdleStopTimer);
                    screenIdleStopTimer = setTimeout(stopScreenStream, 180000);
                  }
                  void executeScreenInput(cmd).then(() => {
                    setTimeout(() => void sendScreenFrameNow(true), 260);
                  });
                } else {
                  emitRemoteCmd(cmd);
                }
              });
              return;
            }
            if (msg && msg.type === "command" && msg.command) {
              // Strict E2EE: reject unencrypted commands when E2EE_KEY is configured
              if (E2EE_KEY) return;
              const cmd = msg.command;
              if (cmd.type === "screen_control") {
                if (cmd.action === "start") startScreenStream();
                else if (cmd.action === "stop") stopScreenStream();
                else if (cmd.action === "snapshot") void sendScreenFrameNow(true);
              } else if (cmd.type === "screen_input") {
                lastScreenInputAt = Date.now();
                unchangedStreak = 0;
                if (screenIdleStopTimer) {
                  clearTimeout(screenIdleStopTimer);
                  screenIdleStopTimer = setTimeout(stopScreenStream, 180000);
                }
                void executeScreenInput(cmd).then(() => {
                  setTimeout(() => void sendScreenFrameNow(true), 260);
                });
              } else {
                emitRemoteCmd(cmd);
              }
            }
          } catch {}
        });
        const scheduleReconnect = () => {
          stopScreenStream();
          if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
          if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
          if (ws === sock) ws = null;
          if (reconnectTimer) return;
          const wait = backoffMs;
          backoffMs = Math.min(backoffMs * 2, 30000);
          reconnectTimer = setTimeout(connectRelayWs, wait);
        };
        sock.addEventListener("close", scheduleReconnect);
        sock.addEventListener("error", () => {
          try { sock.close(); } catch {}
        });
      } catch {
        if (!reconnectTimer) {
          const wait = backoffMs;
          backoffMs = Math.min(backoffMs * 2, 30000);
          reconnectTimer = setTimeout(connectRelayWs, wait);
        }
      }
    };
    connectRelayWs();
  } else {
    // Fallback for Node runtimes without global WebSocket: adaptive push-on-change
    const pushUrl = \`\${RELAY_ORIGIN}/room/\${RELAY_ROOM_ID}/stoa/v1/desktop/push\`;
    let relayBusy = false;
    const pushOnce = async () => {
      if (relayBusy) return;
      relayBusy = true;
      try {
        const enc = E2EE_KEY ? await encryptE2eeEnvelope(latestDesktopState, "state") : null;
        const statePayload = enc || latestDesktopState;
        const r = await fetch(pushUrl, {
          method: "POST",
          headers: {
            Authorization: \`Bearer \${COMPANION_TOKEN}\`,
            ...(RELAY_SECRET ? { "X-Relay-Secret": RELAY_SECRET } : {}),
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ state: statePayload }),
        });
        if (r.ok) {
          const data = await r.json();
          if (Array.isArray(data?.commands) && !E2EE_KEY) {
            for (const cmd of data.commands) emitRemoteCmd(cmd);
          }
        }
      } catch {
        // retry next tick
      } finally {
        relayBusy = false;
      }
    };
    onDesktopStateChanged = () => { void pushOnce(); };
    void pushOnce();
    setInterval(() => { void pushOnce(); }, 10000);
  }
}

function detectLanIpv4() {
  const nets = os.networkInterfaces();
  const candidates = [];
  for (const [iface, list] of Object.entries(nets)) {
    if (!list) continue;
    const lower = String(iface || "").toLowerCase();
    const isVirtual =
      lower.startsWith("utun") ||
      lower.startsWith("tun") ||
      lower.startsWith("tap") ||
      lower.startsWith("bridge") ||
      lower.startsWith("docker") ||
      lower.startsWith("veth") ||
      lower.startsWith("vmnet") ||
      lower.startsWith("llw") ||
      lower.startsWith("awdl");
    const isPrimaryPhysical =
      lower === "en0" ||
      lower === "en1" ||
      lower.startsWith("wlan") ||
      lower.startsWith("eth") ||
      lower.includes("wi-fi") ||
      lower.includes("ethernet");
    for (const item of list) {
      if (item.family !== "IPv4" || item.internal) continue;
      const addr = String(item.address || "");
      // Skip link-local (169.254.*) and Clash/Surge fake-IP TUN ranges (198.18.*)
      if (addr.startsWith("169.254.") || addr.startsWith("198.18.") || addr.startsWith("198.19.")) {
        continue;
      }
      const isPrivateLan =
        addr.startsWith("192.168.") ||
        addr.startsWith("10.") ||
        /^172\.(1[6-9]|2\d|3[01])\./.test(addr);
      let score = 0;
      if (isPrivateLan) score += 100;
      if (isPrimaryPhysical) score += 50;
      if (isVirtual) score -= 80;
      candidates.push({ addr, score });
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates[0]?.addr || "";
}
const lanIp = detectLanIpv4();
const rawHostName = String(os.hostname() || "").trim();
const cleanHostName = rawHostName.endsWith(".local") ? rawHostName.slice(0, -".local".length) : rawHostName;
if (lanIp || cleanHostName) {
  console.log(JSON.stringify({ __stoa_lan: lanIp, __stoa_host: cleanHostName }));
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on("data", (c) => {
      if (settled) return;
      total += c.length;
      if (total > MAX_BODY_BYTES) {
        settled = true;
        req.destroy();
        reject(Object.assign(new Error("Request body too large"), { statusCode: 413 }));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (!settled) {
        settled = true;
        resolve(Buffer.concat(chunks));
      }
    });
    req.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
  });
}

async function atomicWriteFile(filePath, content) {
  const tmpPath = \`\${filePath}.gw-\${Date.now().toString(36)}-\${(++tmpSeq).toString(36)}\`;
  try {
    await fs.writeFile(tmpPath, content, "utf8");
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function safeEqualStr(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

const OUTBOUND_SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\\s\\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\\bsk-(?:proj-|ant-api\\d{2}-|or-v1-|live-|test-)?[A-Za-z0-9_-]{20,}\\b/g,
  /\\b(?:rk|pk)_(?:live|test)_[A-Za-z0-9]{20,}\\b/g,
  /\\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\\b/g,
  /\\bgithub_pat_[A-Za-z0-9_]{20,}\\b/g,
  /\\bxox[baprs]-[A-Za-z0-9-]{10,}\\b/g,
  /\\bAKIA[0-9A-Z]{16}\\b/g,
  /\\bAIza[0-9A-Za-z_-]{25,}\\b/g,
  /\\bBearer\\s+[A-Za-z0-9._~+/=-]{20,}/gi,
  /(\\b(?:postgres(?:ql)?|mysql|mongodb(?:\\+srv)?|redis|amqp):\\/\\/[^:\\s/]+:)[^@\\s/]+(@)/gi,
  /\\beyJ[A-Za-z0-9_-]{10,}\\.eyJ[A-Za-z0-9_-]{10,}\\.[A-Za-z0-9_-]{10,}\\b/g,
  /\\b([A-Za-z0-9_]*(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|SECRET_ACCESS_KEY|PASSWORD)\\s*[:=]\\s*)(["']?)[^\\s"',}]{12,}\\2/gi,
];

function maskOutboundText(text) {
  let out = text;
  for (const re of OUTBOUND_SECRET_PATTERNS) {
    out = out.replace(re, "[REDACTED_SECRET]");
  }
  return out;
}

function maskOutboundPayload(val) {
  if (typeof val === "string") return maskOutboundText(val);
  if (Array.isArray(val)) return val.map(maskOutboundPayload);
  if (val && typeof val === "object") {
    const out = {};
    for (const [k, v] of Object.entries(val)) out[k] = maskOutboundPayload(v);
    return out;
  }
  return val;
}

function isAllowedHost(hostHeader) {
  if (!hostHeader) return false;
  const h = String(hostHeader).toLowerCase().trim();
  let hostOnly = h;
  if (h.startsWith("[")) {
    const closeIdx = h.indexOf("]");
    hostOnly = closeIdx > 0 ? h.slice(0, closeIdx + 1) : h;
  } else if (h.includes(":")) {
    hostOnly = h.slice(0, h.lastIndexOf(":"));
  }
  if (hostOnly === "127.0.0.1" || hostOnly === "localhost" || hostOnly === "[::1]") return true;
  if (!ALLOW_LAN) return false;
  if (hostOnly.endsWith(".local")) return true;
  const octets = hostOnly.split(".").map((n) => Number(n));
  if (octets.length === 4 && octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
    const [a, b] = octets;
    if (a === 10) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

function isAuthorized(req) {
  if (!AUTH_TOKEN) return true;
  const auth = String(req.headers.authorization || "");
  const xKey = String(req.headers["x-api-key"] || "");
  return safeEqualStr(auth, \`Bearer \${AUTH_TOKEN}\`) || safeEqualStr(xKey, AUTH_TOKEN);
}

function isCompanionAuthorized(req) {
  if (!COMPANION_TOKEN) return true;
  const auth = String(req.headers.authorization || "");
  const xKey = String(req.headers["x-api-key"] || "");
  return safeEqualStr(auth, \`Bearer \${COMPANION_TOKEN}\`) || safeEqualStr(xKey, COMPANION_TOKEN);
}

async function handleRequest(req, res) {
  let url = "/";
  try {
    url = new URL(req.url || "/", "http://127.0.0.1").pathname;
  } catch {
    url = (req.url || "/").split("?")[0] || "/";
  }
  if (!isAllowedHost(req.headers.host)) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Forbidden host" } }));
    return;
  }

  // Reject cross-origin browser requests to prevent drive-by localhost exfiltration.
  if (req.headers.origin) {
    res.writeHead(403, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Cross-origin browser requests are blocked" } }));
    return;
  }

  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  if (url === "/health") {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({
      status: "ok",
      gateway: "stoa",
      port: PORT,
      authRequired: Boolean(AUTH_TOKEN),
      cloudConfigured: CLOUD_HTTP_READY,
    }));
    return;
  }

  if (url === "/stoa/v1/pair-pin" && req.method === "POST") {
    if (!ALLOW_LAN || !PAIR_PIN || !COMPANION_TOKEN) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "PIN pairing is not enabled" } }));
      return;
    }
    const rawIp = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "") || "lan";
    const now = Date.now();
    const bucket = (pinAttemptsByIp.get(rawIp) || []).filter((ts) => now - ts < 60000);
    if (bucket.length >= 6) {
      res.writeHead(429, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Too many PIN attempts. Wait 1 minute." } }));
      return;
    }
    let body = {};
    try {
      body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }
    const candidate = String(body.pin || "").replace(/\D/g, "").slice(0, 6);
    if (!candidate || !safeEqualStr(candidate, PAIR_PIN)) {
      bucket.push(now);
      pinAttemptsByIp.set(rawIp, bucket);
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid 6-digit pairing code" } }));
      return;
    }
    pinAttemptsByIp.delete(rawIp);
    const headerId = String(req.headers["x-stoa-client-id"] || "").trim().slice(0, 64);
    if (headerId) revokedClientIds.delete(headerId);
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({
      ok: true,
      token: COMPANION_TOKEN,
      name: cleanHostName || "Desktop",
      lanIp: lanIp || null,
      ...(E2EE_KEY ? { e2eeKey: E2EE_KEY } : {}),
    }));
    return;
  }

  if (url.startsWith("/stoa/v1/")) {
    if (!isCompanionAuthorized(req)) {
      res.writeHead(401, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Unauthorized: valid Companion token required" } }));
      return;
    }
    const rawIp = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "");
    const headerId = String(req.headers["x-stoa-client-id"] || "").trim().slice(0, 64);
    const clientId = headerId || \`lan-\${rawIp || "mobile"}\`;
    if (revokedClientIds.has(clientId)) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Device disconnected by desktop" } }));
      return;
    }
    const rawName = String(req.headers["x-stoa-device-name"] || "").trim().slice(0, 48);
    const rawPlatform = String(req.headers["x-stoa-platform"] || "mobile").trim().slice(0, 24);
    const isNew = !connectedPeers.has(clientId);
    connectedPeers.set(clientId, {
      id: clientId,
      name: rawName || "Stoa Mobile",
      platform: rawPlatform || "mobile",
      transport: "lan",
      ip: rawIp || "LAN",
      lastSeenAt: Date.now(),
    });
    emitPeers(isNew);
  } else if (!isAuthorized(req)) {
    res.writeHead(401, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ error: { message: "Unauthorized: valid Bearer token required" } }));
    return;
  }

  // Mobile Companion Remote Execution APIs (/stoa/v1/*)
  if (url === "/stoa/v1/status" && req.method === "GET") {
    const enc =
      E2EE_KEY && latestDesktopState
        ? await encryptE2eeEnvelope(latestDesktopState, "state")
        : null;
    res.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify({ ok: true, lanIp: lanIp || null, state: enc || latestDesktopState }));
    return;
  }
  if (url === "/stoa/v1/prompt" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }
    const text = String(body.text || "").trim().slice(0, 32000);
    if (!text) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "text is required" } }));
      return;
    }
    console.log(JSON.stringify({
      __stoa_remote: "prompt",
      sessionId: typeof body.sessionId === "string" ? body.sessionId.slice(0, 128) : undefined,
      text,
    }));
    res.writeHead(202, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true, accepted: true }));
    return;
  }
  if (url === "/stoa/v1/approval" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }
    const decision = body.decision;
    if (decision !== "allow-once" && decision !== "allow-session" && decision !== "deny") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "invalid decision" } }));
      return;
    }
    console.log(JSON.stringify({
      __stoa_remote: "approval",
      decision,
      feedback: typeof body.feedback === "string" ? body.feedback.slice(0, 2000) : undefined,
    }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url === "/stoa/v1/abort" && req.method === "POST") {
    console.log(JSON.stringify({ __stoa_remote: "abort" }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url === "/stoa/v1/select-model" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }
    const modelId = String(body.modelId || "").trim().slice(0, 160);
    if (!modelId) {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "modelId is required" } }));
      return;
    }
    console.log(JSON.stringify({ __stoa_remote: "select_model", modelId }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url === "/stoa/v1/set-permission" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }
    const mode = String(body.mode || "").trim();
    if (mode !== "readonly" && mode !== "ask" && mode !== "auto") {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "mode must be readonly, ask, or auto" } }));
      return;
    }
    console.log(JSON.stringify({ __stoa_remote: "set_permission", mode }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url === "/stoa/v1/set-auto-route" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }
    console.log(JSON.stringify({ __stoa_remote: "set_auto_route", enabled: Boolean(body.enabled) }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url === "/stoa/v1/set-turn-options" && req.method === "POST") {
    let body = {};
    try {
      body = JSON.parse((await readBody(req)).toString("utf8") || "{}");
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }
    console.log(JSON.stringify({
      __stoa_remote: "set_turn_options",
      ...(typeof body.webSearchEnabled === "boolean" ? { webSearchEnabled: body.webSearchEnabled } : {}),
      ...(typeof body.enableThinking === "boolean" ? { enableThinking: body.enableThinking } : {}),
    }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }
  if (url === "/stoa/v1/new-session" && req.method === "POST") {
    console.log(JSON.stringify({ __stoa_remote: "new_session" }));
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  if (url === "/stoa/v1/screen/frame" && req.method === "GET") {
    const frame = await captureScreenFrame();
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ ok: Boolean(frame && frame.dataUrl), ...(frame || { dataUrl: "", width: 0, height: 0, ts: Date.now() }) }));
    return;
  }

  if (url === "/stoa/v1/screen/input" && req.method === "POST") {
    const rawBody = await readBody(req);
    let parsed = {};
    try { parsed = JSON.parse(rawBody.toString("utf8")); } catch {}
    const result = await executeScreenInput(parsed);
    res.writeHead(result.ok ? 200 : 400, { "Content-Type": "application/json" });
    res.end(JSON.stringify(result));
    return;
  }

  if (url === "/v1/models" && req.method === "GET") {
    const models = [
      { id: "stoa/auto", object: "model", owned_by: "stoa-router" },
      { id: "stoa/fast", object: "model", owned_by: "stoa-router" },
      { id: "stoa/code", object: "model", owned_by: "stoa-router" },
      { id: "stoa/reasoning", object: "model", owned_by: "stoa-router" },
      { id: "stoa-local", object: "model", owned_by: "stoa-local" },
      ...(CLOUD_HTTP_READY ? [{ id: "stoa-cloud", object: "model", owned_by: "stoa-cloud" }] : []),
    ];
    try {
      const upstream = await fetch(\`\${LOCAL_UPSTREAM}/v1/models\`);
      if (upstream.ok) {
        const data = await upstream.json();
        if (Array.isArray(data?.data)) {
          for (const m of data.data) {
            if (m?.id && !models.some((x) => x.id === m.id)) models.push(m);
          }
        }
      }
    } catch {}
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ object: "list", data: models }));
    return;
  }

  if (url.startsWith("/v1/chat/completions") && req.method === "POST") {
    const rawBody = await readBody(req);
    let parsed = {};
    try {
      parsed = JSON.parse(rawBody.toString("utf8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Invalid JSON body" } }));
      return;
    }

    const rawModel = String(parsed.model || "").trim();
    const lowerModel = rawModel.toLowerCase();
    const isVirtualAuto = lowerModel === "stoa/auto" || lowerModel === "auto";
    const isVirtualCloudTier = lowerModel === "stoa/code" || lowerModel === "stoa/reasoning";
    const isVirtualFast = lowerModel === "stoa/fast" || lowerModel === "stoa-local";
    const promptChars = Array.isArray(parsed.messages)
      ? parsed.messages.reduce((acc, m) => acc + String(m?.content || "").length, 0)
      : 0;
    const autoWantsCloud = (isVirtualAuto || (AUTO_ROUTE && !isVirtualFast && !rawModel)) && promptChars > 6000;
    const forceCloud =
      req.headers["x-stoa-route"] === "cloud" ||
      lowerModel === "stoa-cloud" ||
      lowerModel === "cloud" ||
      isVirtualCloudTier ||
      autoWantsCloud ||
      lowerModel.startsWith("claude-") ||
      lowerModel.startsWith("gpt-");

    const useCloud = forceCloud && CLOUD_HTTP_READY;
    const toChatUrl = (base) =>
      base.endsWith("/chat/completions")
        ? base
        : base.endsWith("/v1")
          ? \`\${base}/chat/completions\`
          : \`\${base}/v1/chat/completions\`;
    const isAliasModel =
      !rawModel ||
      lowerModel.startsWith("stoa/") ||
      lowerModel === "stoa-cloud" ||
      lowerModel === "cloud" ||
      lowerModel === "auto" ||
      (lowerModel.startsWith("claude-") && !CLOUD_UPSTREAM.toLowerCase().includes("anthropic.com"));

    const ac = new AbortController();
    req.on("close", () => ac.abort());
    const targets = useCloud
      ? [
          { baseUrl: CLOUD_UPSTREAM, apiKey: CLOUD_KEY, model: isAliasModel ? CLOUD_MODEL : rawModel, route: "cloud" },
          ...FAILOVER_CANDIDATES.filter((c) => c && c.baseUrl && !String(c.baseUrl).startsWith("cli://")).map((c) => ({
            baseUrl: trimSlash(String(c.baseUrl)),
            apiKey: String(c.apiKey || ""),
            model: String(c.model || CLOUD_MODEL),
            route: "cloud-failover",
          })),
        ]
      : [{ baseUrl: LOCAL_UPSTREAM, apiKey: "", model: rawModel, route: "local" }];

    let lastErr = null;
    for (let idx = 0; idx < targets.length; idx++) {
      const t = targets[idx];
      const payload = { ...parsed };
      if (t.route !== "local" && t.model) payload.model = t.model;
      const bodyToSend = t.route !== "local" ? maskOutboundPayload(payload) : payload;
      const headers = { "Content-Type": "application/json" };
      if (t.route !== "local" && t.apiKey) headers.Authorization = \`Bearer \${t.apiKey}\`;
      try {
        const upstream = await fetch(toChatUrl(t.baseUrl), {
          method: "POST",
          headers,
          body: JSON.stringify(bodyToSend),
          signal: ac.signal,
        });
        if (
          idx < targets.length - 1 &&
          (upstream.status === 429 || upstream.status === 502 || upstream.status === 503 || upstream.status === 504)
        ) {
          continue;
        }
        res.writeHead(upstream.status, {
          "Content-Type": upstream.headers.get("content-type") || "application/json",
          "X-Stoa-Route": t.route,
          "X-Stoa-Model": t.model || rawModel || "local",
        });
        if (!upstream.body) { res.end(); return; }
        const reader = upstream.body.getReader();
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) res.write(Buffer.from(value));
        }
        res.end();
        return;
      } catch (err) {
        lastErr = err;
        if (idx < targets.length - 1 && !ac.signal.aborted) continue;
      }
    }
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: \`Stoa gateway upstream error: \${lastErr?.message || lastErr}\` } }));
    } else {
      res.end();
    }
    return;
  }

  // Anthropic Messages API compatibility (/v1/messages) for Claude Code / Anthropic SDK clients
  if (url.startsWith("/v1/messages") && req.method === "POST") {
    const rawBody = await readBody(req);
    let parsed = {};
    try {
      parsed = JSON.parse(rawBody.toString("utf8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Invalid JSON body" } }));
      return;
    }

    const rawAnthModel = String(parsed.model || "").trim();
    const lowerAnthModel = rawAnthModel.toLowerCase();
    const forceCloud =
      req.headers["x-stoa-route"] === "cloud" ||
      lowerAnthModel === "stoa-cloud" ||
      lowerAnthModel === "cloud" ||
      lowerAnthModel === "stoa/auto" ||
      lowerAnthModel === "stoa/code" ||
      lowerAnthModel === "stoa/reasoning" ||
      lowerAnthModel.startsWith("claude-");
    const useCloud = forceCloud && CLOUD_HTTP_READY;
    if (
      useCloud &&
      !CLOUD_UPSTREAM.toLowerCase().includes("anthropic.com") &&
      (lowerAnthModel.startsWith("claude-") ||
        lowerAnthModel.startsWith("stoa/") ||
        lowerAnthModel === "stoa-cloud" ||
        lowerAnthModel === "cloud")
    ) {
      parsed.model = CLOUD_MODEL;
    }

    // Direct passthrough when cloud upstream is itself Anthropic
    if (useCloud && CLOUD_UPSTREAM.toLowerCase().includes("anthropic.com")) {
      const anthUrl = CLOUD_UPSTREAM.endsWith("/messages")
        ? CLOUD_UPSTREAM
        : CLOUD_UPSTREAM.endsWith("/v1")
          ? \`\${CLOUD_UPSTREAM}/messages\`
          : \`\${CLOUD_UPSTREAM}/v1/messages\`;
      if (
        lowerAnthModel === "stoa-cloud" ||
        lowerAnthModel === "cloud" ||
        lowerAnthModel.startsWith("stoa/") ||
        lowerAnthModel === "auto"
      ) {
        parsed.model = CLOUD_MODEL;
      }
      const ac = new AbortController();
      req.on("close", () => ac.abort());
      try {
        const upstream = await fetch(anthUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-api-key": CLOUD_KEY,
            "anthropic-version": String(req.headers["anthropic-version"] || "2023-06-01"),
          },
          body: JSON.stringify(maskOutboundPayload(parsed)),
          signal: ac.signal,
        });
        res.writeHead(upstream.status, {
          "Content-Type": upstream.headers.get("content-type") || "application/json",
          "X-Stoa-Route": "cloud",
        });
        if (!upstream.body) { res.end(); return; }
        const reader = upstream.body.getReader();
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) res.write(Buffer.from(value));
        }
        res.end();
      } catch (err) {
        if (!res.headersSent) {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: String(err?.message || err) } }));
        } else {
          res.end();
        }
      }
      return;
    }

    // Translate Anthropic Messages -> OpenAI Chat Completions for local llama-server or OpenAI-compatible cloud
    const oaiMsgs = [];
    if (typeof parsed.system === "string" && parsed.system.trim()) {
      oaiMsgs.push({ role: "system", content: parsed.system });
    } else if (Array.isArray(parsed.system)) {
      const sysText = parsed.system.map((b) => (typeof b?.text === "string" ? b.text : "")).filter(Boolean).join("\\n");
      if (sysText) oaiMsgs.push({ role: "system", content: sysText });
    }
    for (const m of Array.isArray(parsed.messages) ? parsed.messages : []) {
      if (typeof m.content === "string") {
        oaiMsgs.push({ role: m.role, content: m.content });
      } else if (Array.isArray(m.content)) {
        const textParts = [];
        const toolCalls = [];
        for (const blk of m.content) {
          if (blk?.type === "text" && typeof blk.text === "string") textParts.push(blk.text);
          else if (blk?.type === "tool_use") {
            toolCalls.push({
              id: blk.id || \`call_\${toolCalls.length}\`,
              type: "function",
              function: { name: blk.name || "", arguments: JSON.stringify(blk.input || {}) },
            });
          } else if (blk?.type === "tool_result") {
            oaiMsgs.push({
              role: "tool",
              tool_call_id: blk.tool_use_id || "call_0",
              content: typeof blk.content === "string" ? blk.content : JSON.stringify(blk.content ?? ""),
            });
          }
        }
        if (toolCalls.length > 0) {
          oaiMsgs.push({ role: "assistant", content: textParts.join("\\n") || null, tool_calls: toolCalls });
        } else if (textParts.length > 0) {
          oaiMsgs.push({ role: m.role, content: textParts.join("\\n") });
        }
      }
    }

    const oaiPayload = {
      model: useCloud ? (parsed.model === "stoa-cloud" || parsed.model === "cloud" ? CLOUD_MODEL : parsed.model) : "local",
      messages: oaiMsgs,
      max_tokens: Number(parsed.max_tokens || 4096),
      temperature: typeof parsed.temperature === "number" ? parsed.temperature : 0.7,
      stream: Boolean(parsed.stream),
    };
    if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
      oaiPayload.tools = parsed.tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description || "", parameters: t.input_schema || { type: "object" } },
      }));
    }

    const cloudEndpoint = CLOUD_UPSTREAM.endsWith("/chat/completions")
      ? CLOUD_UPSTREAM
      : CLOUD_UPSTREAM.endsWith("/v1")
        ? \`\${CLOUD_UPSTREAM}/chat/completions\`
        : \`\${CLOUD_UPSTREAM}/v1/chat/completions\`;
    const targetUrl = useCloud ? cloudEndpoint : \`\${LOCAL_UPSTREAM}/v1/chat/completions\`;
    const headers = { "Content-Type": "application/json" };
    if (useCloud) headers.Authorization = \`Bearer \${CLOUD_KEY}\`;

    const ac = new AbortController();
    req.on("close", () => ac.abort());
    try {
      const payloadToSend = useCloud ? maskOutboundPayload(oaiPayload) : oaiPayload;
      const upstream = await fetch(targetUrl, {
        method: "POST",
        headers,
        body: JSON.stringify(payloadToSend),
        signal: ac.signal,
      });
      if (!upstream.ok) {
        const errTxt = await upstream.text().catch(() => "");
        res.writeHead(upstream.status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: errTxt || \`HTTP \${upstream.status}\` } }));
        return;
      }

      const msgId = \`msg_\${Date.now().toString(36)}\`;
      if (!oaiPayload.stream) {
        const data = await upstream.json();
        const choice = data?.choices?.[0];
        const blocks = [];
        if (choice?.message?.content) blocks.push({ type: "text", text: choice.message.content });
        if (Array.isArray(choice?.message?.tool_calls)) {
          for (const tc of choice.message.tool_calls) {
            let inputObj = {};
            try { inputObj = JSON.parse(tc?.function?.arguments || "{}"); } catch {}
            blocks.push({ type: "tool_use", id: tc.id || "call_0", name: tc?.function?.name || "", input: inputObj });
          }
        }
        res.writeHead(200, { "Content-Type": "application/json", "X-Stoa-Route": useCloud ? "cloud" : "local" });
        res.end(JSON.stringify({
          id: msgId,
          type: "message",
          role: "assistant",
          model: parsed.model || oaiPayload.model,
          content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }],
          stop_reason: choice?.finish_reason === "tool_calls" ? "tool_use" : "end_turn",
          usage: { input_tokens: data?.usage?.prompt_tokens || 0, output_tokens: data?.usage?.completion_tokens || 0 },
        }));
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Stoa-Route": useCloud ? "cloud" : "local",
      });
      const emit = (ev, obj) => res.write(\`event: \${ev}\\ndata: \${JSON.stringify(obj)}\\n\\n\`);
      emit("message_start", {
        type: "message_start",
        message: { id: msgId, type: "message", role: "assistant", model: parsed.model || oaiPayload.model, content: [], usage: { input_tokens: 0, output_tokens: 0 } },
      });

      const reader = upstream.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      let stopReason = "end_turn";
      let nextBlockIndex = 0;
      let textBlockIndex = -1;
      const toolBlockMap = new Map();
      const ensureTextBlock = () => {
        if (textBlockIndex === -1) {
          textBlockIndex = nextBlockIndex++;
          emit("content_block_start", { type: "content_block_start", index: textBlockIndex, content_block: { type: "text", text: "" } });
        }
        return textBlockIndex;
      };
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split("\\n");
        buf = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payloadStr = line.slice(5).trim();
          if (!payloadStr || payloadStr === "[DONE]") continue;
          try {
            const chunk = JSON.parse(payloadStr);
            const delta = chunk?.choices?.[0]?.delta;
            if (delta?.content) {
              const idx = ensureTextBlock();
              emit("content_block_delta", { type: "content_block_delta", index: idx, delta: { type: "text_delta", text: delta.content } });
            }
            if (Array.isArray(delta?.tool_calls)) {
              for (const tc of delta.tool_calls) {
                const tcKey = Number(tc.index ?? 0);
                let entry = toolBlockMap.get(tcKey);
                if (!entry) {
                  if (textBlockIndex !== -1) {
                    emit("content_block_stop", { type: "content_block_stop", index: textBlockIndex });
                    textBlockIndex = -1;
                  }
                  const blockIdx = nextBlockIndex++;
                  entry = { blockIdx, id: tc.id || \`call_\${blockIdx}\`, name: tc.function?.name || "tool" };
                  toolBlockMap.set(tcKey, entry);
                  emit("content_block_start", {
                    type: "content_block_start",
                    index: blockIdx,
                    content_block: { type: "tool_use", id: entry.id, name: entry.name, input: {} },
                  });
                }
                if (typeof tc.function?.arguments === "string" && tc.function.arguments.length > 0) {
                  emit("content_block_delta", {
                    type: "content_block_delta",
                    index: entry.blockIdx,
                    delta: { type: "input_json_delta", partial_json: tc.function.arguments },
                  });
                }
              }
            }
            if (chunk?.choices?.[0]?.finish_reason === "tool_calls") stopReason = "tool_use";
          } catch {}
        }
      }
      if (textBlockIndex !== -1) {
        emit("content_block_stop", { type: "content_block_stop", index: textBlockIndex });
      }
      for (const entry of toolBlockMap.values()) {
        emit("content_block_stop", { type: "content_block_stop", index: entry.blockIdx });
      }
      emit("message_delta", { type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 0 } });
      emit("message_stop", { type: "message_stop" });
      res.end();
    } catch (err) {
      if (!res.headersSent) res.writeHead(502, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: String(err?.message || err) } }));
    }
    return;
  }

  if (url === "/mcp" && req.method === "POST") {
    const rawBody = await readBody(req);
    let rpc = {};
    try {
      rpc = JSON.parse(rawBody.toString("utf8"));
    } catch {
      res.writeHead(400, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON" } }));
      return;
    }
    const id = rpc.id ?? null;
    const method = rpc.method || "";
    const reply = (result) => {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    };

    if (method === "initialize") {
      reply({
        protocolVersion: "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "stoa-memory-mcp", version: "0.1.5" },
      });
      return;
    }
    if (method === "notifications/initialized") {
      res.writeHead(204);
      res.end();
      return;
    }
    if (method === "tools/list") {
      reply({
        tools: [
          {
            name: "stoa_list_memories",
            description: "List durable user preferences and project memories stored in Stoa.",
            inputSchema: { type: "object", properties: { query: { type: "string" } } },
          },
          {
            name: "stoa_add_memory",
            description: "Save a durable preference or project fact into Stoa long-term memory.",
            inputSchema: {
              type: "object",
              properties: { content: { type: "string" }, scope: { type: "string" } },
              required: ["content"],
            },
          },
          {
            name: "stoa_search_threads",
            description: "Search recent local Stoa conversation threads by keyword.",
            inputSchema: {
              type: "object",
              properties: { query: { type: "string" } },
              required: ["query"],
            },
          },
        ],
      });
      return;
    }
    if (method === "tools/call") {
      const name = rpc.params?.name || "";
      const args = rpc.params?.arguments || {};
      const idxPath = DATA_DIR ? path.join(DATA_DIR, "index.json") : "";
      if (!idxPath) {
        reply({ content: [{ type: "text", text: "Stoa data directory not configured." }] });
        return;
      }
      try {
        const rawIdx = await fs.readFile(idxPath, "utf8");
        const parsedIdx = JSON.parse(rawIdx);
        if (name === "stoa_list_memories") {
          const q = String(args.query || "").trim().toLowerCase();
          const mems = Array.isArray(parsedIdx?.settings?.memories) ? parsedIdx.settings.memories : [];
          const matched = mems
            .filter((m) => m.enabled && (!q || String(m.content || "").toLowerCase().includes(q)))
            .map((m) => \`- [\${m.scope || "global"}] \${m.content}\`);
          reply({ content: [{ type: "text", text: matched.join("\\n") || "(no matching memories)" }] });
          return;
        }
        if (name === "stoa_add_memory") {
          const content = String(args.content || "").trim().slice(0, 500);
          if (!content) {
            reply({ content: [{ type: "text", text: "Error: content is required" }] });
            return;
          }
          parsedIdx.settings = parsedIdx.settings || {};
          parsedIdx.settings.memories = Array.isArray(parsedIdx.settings.memories)
            ? parsedIdx.settings.memories
            : [];
          const newMem = {
            id: \`mem-\${Date.now().toString(36)}\`,
            content,
            enabled: true,
            createdAt: Date.now(),
            scope: String(args.scope || "global").slice(0, 128),
          };
          parsedIdx.settings.memories.unshift(newMem);
          if (parsedIdx.settings.memories.length > 200) {
            parsedIdx.settings.memories = parsedIdx.settings.memories.slice(0, 200);
          }
          await atomicWriteFile(idxPath, JSON.stringify(parsedIdx, null, 2));
          // Sync with parent Desktop store via stdout IPC so the next desktop save never overwrites this memory
          console.log(JSON.stringify({
            __stoa_remote: "add_memory",
            id: newMem.id,
            content: newMem.content,
            scope: newMem.scope,
            createdAt: newMem.createdAt,
          }));
          reply({ content: [{ type: "text", text: \`Saved memory: \${content}\` }] });
          return;
        }
        if (name === "stoa_search_threads") {
          const q = String(args.query || "").trim().toLowerCase();
          const threads = Array.isArray(parsedIdx?.threads) ? parsedIdx.threads : [];
          const hits = threads
            .filter((t) => String(t.title || "").toLowerCase().includes(q))
            .slice(0, 10)
            .map((t) => \`- \${t.title} (\${t.id})\`);
          reply({ content: [{ type: "text", text: hits.join("\\n") || "(no matching threads)" }] });
          return;
        }
      } catch (e) {
        reply({ content: [{ type: "text", text: \`Error: \${e?.message || e}\` }] });
        return;
      }
      reply({ content: [{ type: "text", text: \`Unknown Stoa MCP tool: \${name}\` }] });
      return;
    }
    res.writeHead(400, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32601, message: \`Method not found: \${method}\` } }));
    return;
  }

  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ error: { message: \`Unknown route: \${url}\` } }));
}

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err) => {
    const code = Number(err?.statusCode) || 500;
    if (!res.headersSent) {
      res.writeHead(code, { "Content-Type": "application/json" });
    }
    res.end(JSON.stringify({ error: { message: String(err?.message || err) } }));
  });
});
server.on("error", (err) => {
  console.log(JSON.stringify({ __stoa_error: String(err?.code || err?.message || err) }));
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log(JSON.stringify({ __stoa_ready: true, port: PORT }));
});
`;
