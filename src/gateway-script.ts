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
// Names this run: a phone repeats it in every command, so nothing recorded before a restart is accepted after it
const stateEpoch = crypto.randomUUID().slice(0, 13);
const startedAt = Date.now();
let stateCount = 0;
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
      ip: info.ip || "",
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
      stateCount += 1;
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
let PAIR_PIN = String(cfg.pairPin || "").replace(/\\D/g, "").slice(0, 6);
const pinAttemptsByIp = new Map();
// Across all addresses, for the life of one code
const MAX_PIN_ATTEMPTS = 30;
let pinAttempts = 0;
// Across all codes until phone access is turned on again: new codes alone would let somebody guess for months
const MAX_WRONG_PINS = 300;
let wrongPins = 0;
const PIN_LIFETIME_MS = 10 * 60_000;
const PIN_SESSION_MS = 60_000;
const MAX_PIN_SESSIONS = 60;
const MAX_PIN_SESSIONS_PER_IP = 3;
const pinSessions = new Map();
/** A new code after every use and every ten minutes, so one that was worked out late is worth nothing. */
function renewPairPin() {
  PAIR_PIN = String(crypto.randomInt(100000, 1000000));
  pinAttempts = 0;
  pinSessions.clear();
  console.log(JSON.stringify({ __stoa_pin: PAIR_PIN }));
}
if (PAIR_PIN) setInterval(renewPairPin, PIN_LIFETIME_MS).unref?.();

// Desktop side of src/pin-pairing.ts, which explains the scheme and its limits.
const PIN_AAD = new TextEncoder().encode("stoa-pair-v2");
/** Null when too many phones are at it. One address only ever pushes out its own sessions. */
async function openPinSession(phonePub, ip) {
  const { subtle } = globalThis.crypto;
  const curve = { name: "ECDH", namedCurve: "P-256" };
  const peer = await subtle.importKey("raw", phonePub, curve, false, []);
  const pair = await subtle.generateKey(curve, false, ["deriveBits"]);
  const pub = new Uint8Array(await subtle.exportKey("raw", pair.publicKey));
  const shared = Buffer.from(await subtle.deriveBits({ name: "ECDH", public: peer }, pair.privateKey, 256));
  const salt = crypto.createHash("sha256").update(PIN_AAD).update(phonePub).update(pub).digest();
  const id = crypto.randomUUID();
  const now = Date.now();
  for (const [key, s] of pinSessions) {
    if (now - s.at > PIN_SESSION_MS) pinSessions.delete(key);
  }
  const own = [...pinSessions].filter(([, s]) => s.ip === ip);
  if (own.length >= MAX_PIN_SESSIONS_PER_IP) pinSessions.delete(own[0][0]);
  if (pinSessions.size >= MAX_PIN_SESSIONS) return null;
  pinSessions.set(id, { shared, salt, ip, at: now });
  return { v: 2, id, pub: Buffer.from(pub).toString("base64") };
}
/** The encrypted credentials for a phone that proved it knows the code, else null. A session is good for one try. */
async function redeemPinSession(id, proof, secrets) {
  const session = pinSessions.get(id);
  pinSessions.delete(id);
  if (!session) return null;
  const pin = PAIR_PIN;
  const { subtle } = globalThis.crypto;
  const pinKey = await subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const slowPin = await subtle.deriveBits(
    { name: "PBKDF2", hash: "SHA-256", salt: session.salt, iterations: 600000 }, pinKey, 256);
  const root = await subtle.importKey(
    "raw", Buffer.concat([session.shared, Buffer.from(slowPin)]), "HKDF", false, ["deriveBits"]);
  const expand = async (info) => Buffer.from(await subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: session.salt, info: new TextEncoder().encode(info) }, root, 256));
  if (!safeEqualStr(proof, (await expand("proof")).toString("base64"))) return null;
  const key = await subtle.importKey("raw", await expand("secrets"), { name: "AES-GCM" }, false, ["encrypt"]);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const ct = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: PIN_AAD }, key, new TextEncoder().encode(JSON.stringify(secrets)));
  // Two phones may have proved the same code at the same time: the first one gets it
  if (PAIR_PIN !== pin) return null;
  renewPairPin();
  return { v: 2, iv: Buffer.from(iv).toString("base64"), ct: Buffer.from(ct).toString("base64") };
}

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
// Wire format shared with src/e2ee.ts: kind and delta are authenticated, so a relay cannot relabel an envelope.
const E2EE_WINDOW_MS = 180_000;
const e2eeAad = (kind, delta) => new TextEncoder().encode("stoa-e2ee-v2|" + kind + "|" + (delta ? "1" : "0"));
async function encryptE2eeEnvelope(payload, kind, delta = false) {
  const key = await getE2eeKeyObj();
  if (!key) return null;
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const plain = new TextEncoder().encode(JSON.stringify({ ...payload, _ts: Date.now(), _epoch: stateEpoch }));
  const ct = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: e2eeAad(kind, delta) },
    key,
    plain,
  );
  return {
    type: "e2ee",
    kind,
    iv: Buffer.from(iv).toString("base64"),
    ct: Buffer.from(new Uint8Array(ct)).toString("base64"),
    ...(delta ? { delta: true } : {}),
  };
}
const seenCommandIvs = new Map();
// The phone resends once with the current run's name
const STALE_RUN = { stale: true, error: "The desktop restarted. Try again." };
/** Opens a phone command: null for a wrong key, a stale timestamp or an envelope seen before, STALE_RUN for one meant for an earlier run. */
async function decryptCommandEnvelope(env) {
  const key = await getE2eeKeyObj();
  if (!key || typeof env?.iv !== "string" || typeof env?.ct !== "string") return null;
  try {
    const iv = b64ToU8(env.iv);
    const plain = await globalThis.crypto.subtle.decrypt(
      { name: "AES-GCM", iv, additionalData: e2eeAad("command", false) },
      key,
      b64ToU8(env.ct),
    );
    const parsed = JSON.parse(new TextDecoder().decode(plain));
    const now = Date.now();
    if (!parsed || typeof parsed !== "object" || typeof parsed._ts !== "number") return null;
    if (Math.abs(now - parsed._ts) > E2EE_WINDOW_MS) return null;
    for (const [seenIv, at] of seenCommandIvs) {
      if (now - at > E2EE_WINDOW_MS * 2) seenCommandIvs.delete(seenIv);
    }
    // Phones from before the run's name existed are judged by their clock
    if (typeof parsed._epoch === "string" ? parsed._epoch !== stateEpoch : parsed._ts < startedAt) return STALE_RUN;
    const ivKey = Buffer.from(iv).toString("base64");
    if (seenCommandIvs.has(ivKey)) return null;
    seenCommandIvs.set(ivKey, now);
    return parsed;
  } catch {
    return null;
  }
}

/** Turns a decrypted phone command into the event the desktop app reads, or null when it is not allowed. */
function toRemoteEvent(cmd) {
  const type = cmd?.type;
  // The desktop names a thread's file after its id
  const sessionId = /^[A-Za-z0-9_-]{1,128}$/.test(String(cmd?.sessionId ?? "")) ? cmd.sessionId : undefined;
  if (cmd?.sessionId && !sessionId) return null;
  if (type === "prompt") {
    const text = String(cmd.text || "").trim().slice(0, 32000);
    return text ? { __stoa_remote: type, sessionId, text } : null;
  }
  if (type === "answer") {
    const text = String(cmd.text || "").trim().slice(0, 8000);
    const questionId = typeof cmd.questionId === "string" ? cmd.questionId.slice(0, 64) : "";
    return text && questionId ? { __stoa_remote: type, questionId, text } : null;
  }
  if (type === "abort") return { __stoa_remote: type, sessionId };
  if (type === "load_session") return sessionId ? { __stoa_remote: type, sessionId } : null;
  if (type === "load_work") {
    const messageId = typeof cmd.messageId === "string" ? cmd.messageId.slice(0, 128) : "";
    return sessionId && messageId ? { __stoa_remote: type, sessionId, messageId } : null;
  }
  if (type === "approval") {
    const { decision, approvalId } = cmd;
    if (decision !== "allow-once" && decision !== "allow-session" && decision !== "deny") return null;
    if (typeof approvalId !== "string" || !approvalId) return null;
    const feedback = typeof cmd.feedback === "string" ? cmd.feedback.slice(0, 2000) : undefined;
    return { __stoa_remote: type, approvalId: approvalId.slice(0, 64), decision, feedback };
  }
  if (type === "select_model") {
    const modelId = String(cmd.modelId || "").trim().slice(0, 160);
    return modelId ? { __stoa_remote: type, modelId } : null;
  }
  // Auto mode skips confirmations, so it can only be turned on at the desktop itself.
  if (type === "set_permission") {
    return cmd.mode === "readonly" || cmd.mode === "ask" ? { __stoa_remote: type, mode: cmd.mode } : null;
  }
  if (type === "set_auto_route") {
    return typeof cmd.enabled === "boolean" ? { __stoa_remote: type, enabled: cmd.enabled } : null;
  }
  if (type === "set_turn_options") {
    return {
      __stoa_remote: type,
      ...(typeof cmd.webSearchEnabled === "boolean" ? { webSearchEnabled: cmd.webSearchEnabled } : {}),
      ...(typeof cmd.enableThinking === "boolean" ? { enableThinking: cmd.enableThinking } : {}),
    };
  }
  return null;
}
function emitRemoteCmd(cmd) {
  const event = toRemoteEvent(cmd);
  if (event) console.log(JSON.stringify(event));
  return Boolean(event);
}
const RELAY_ORIGIN = trimSlash(String(cfg.relayOrigin || ""));
const RELAY_SECRET = String(cfg.relaySecret || "");
const RELAY_ROOM_ID = String(cfg.relayRoomId || "");
const DESKTOP_SECRET = String(cfg.desktopSecret || "");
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

if (RELAY_ORIGIN && RELAY_ROOM_ID && COMPANION_TOKEN && E2EE_KEY) {
  if (typeof globalThis.WebSocket === "function") {
    const wsScheme = RELAY_ORIGIN.startsWith("https://")
      ? "wss://" + RELAY_ORIGIN.slice("https://".length)
      : RELAY_ORIGIN.startsWith("http://")
        ? "ws://" + RELAY_ORIGIN.slice("http://".length)
        : RELAY_ORIGIN;
    const wsUrl = \`\${wsScheme}/room/\${RELAY_ROOM_ID}/stoa/v1/ws?role=desktop\`;
    // Credentials travel as subprotocols: URLs end up in access logs, headers do not.
    const wsProtocols = [
      "stoa.v2",
      "auth." + Buffer.from(COMPANION_TOKEN).toString("base64url"),
      ...(RELAY_SECRET ? ["key." + Buffer.from(RELAY_SECRET).toString("base64url")] : []),
      // Never part of a pairing link: it keeps phones from connecting as this desktop
      ...(DESKTOP_SECRET ? ["desk." + Buffer.from(DESKTOP_SECRET).toString("base64url")] : []),
    ];
    let reportedRelay = "";
    const reportRelay = (state, reason = "") => {
      const line = JSON.stringify({ __stoa_relay: state, reason });
      if (line === reportedRelay) return;
      reportedRelay = line;
      console.log(line);
    };
    /** A refused WebSocket does not say why, so the same question is asked over HTTP. */
    const explainRelayFailure = async () => {
      try {
        const res = await fetch(\`\${RELAY_ORIGIN}/room/\${RELAY_ROOM_ID}/stoa/v1/status?role=desktop\`, {
          headers: {
            Authorization: "Bearer " + COMPANION_TOKEN,
            ...(RELAY_SECRET ? { "X-Relay-Secret": RELAY_SECRET } : {}),
            ...(DESKTOP_SECRET ? { "X-Stoa-Desktop": DESKTOP_SECRET } : {}),
          },
          signal: AbortSignal.timeout(8000),
        });
        const body = await res.json().catch(() => null);
        const code = body?.error?.code;
        if (typeof code === "string") return code;
        if (res.status === 503) return "not_configured";
        // A relay from before the codes: 403 can only be its own secret here, 401 an unknown token
        if (res.status === 403) return "relay_secret";
        if (res.status === 401) return "credentials";
        return typeof body?.ok === "boolean" ? "interrupted" : "not_relay";
      } catch {
        return "unreachable";
      }
    };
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
        if (enc && ws && ws.readyState === 1) ws.send(JSON.stringify(enc));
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

    let stateSends = Promise.resolve();
    const sendStateNow = (full = false) => {
      if (ws && ws.readyState === 1) {
        const snap = full ? latestDesktopState : (latestWireSnapshot || latestDesktopState);
        if (!snap) return;
        const isDelta = !full && !Array.isArray(snap.sessions);
        // One after another, so a small update cannot overtake the larger one before it
        stateSends = stateSends.then(async () => {
          try {
            const enc = await encryptE2eeEnvelope(snap, "state", isDelta);
            if (enc && ws && ws.readyState === 1) ws.send(JSON.stringify(enc));
          } catch {
            // reconnect will sync state
          }
        });
      }
    };
    // The relay cannot read the state, so tell it only that something happened: it may alert a closed phone app.
    let notifiedAskId = "";
    let runningSessionId = "";
    const notifyRelay = () => {
      const snap = latestWireSnapshot;
      const askId = String(snap?.pendingApproval?.id || snap?.pendingQuestion?.id || "");
      const running = snap?.isGenerating ? String(snap.generatingSessionId || snap.activeSessionId || "") : "";
      const isOpen = Boolean(ws && ws.readyState === 1);
      const event = askId && askId !== notifiedAskId
        ? "approval"
        : runningSessionId && running !== runningSessionId ? "reply" : "";
      if (isOpen && notifiedAskId && askId !== notifiedAskId) {
        try { ws.send(JSON.stringify({ type: "notify_cancel" })); } catch {}
      }
      if (event) {
        // Kept for the next connection: marking it as told now would lose it
        if (!isOpen) return;
        try { ws.send(JSON.stringify({ type: "notify", event })); } catch { return; }
      }
      notifiedAskId = askId;
      runningSessionId = running;
    };
    onDesktopStateChanged = () => {
      sendStateNow(false);
      notifyRelay();
    };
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
        const sock = new globalThis.WebSocket(wsUrl, wsProtocols);
        ws = sock;
        let opened = false;
        sock.addEventListener("open", () => {
          backoffMs = 2000;
          opened = true;
          reportRelay("connected");
          sendStateNow(true);
          notifyRelay();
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
            if (msg && msg.type === "no_viewers") {
              stopScreenStream();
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
              void decryptCommandEnvelope(msg).then((cmd) => {
                // The phone waits for this answer: a socket send alone does not prove that anything arrived
                const answer = (ok, error, stale) => {
                  void encryptE2eeEnvelope({ id: msg.iv, ok, error, stale }, "ack").then((enc) => {
                    if (enc && sock.readyState === 1) sock.send(JSON.stringify(enc));
                  }).catch(() => {});
                };
                if (!cmd || typeof cmd !== "object") {
                  answer(false);
                  return;
                }
                if (cmd === STALE_RUN) {
                  answer(false, cmd.error, true);
                  return;
                }
                if (cmd.type === "screen_control") {
                  answer(true);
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
                  void executeScreenInput(cmd).then((result) => {
                    answer(Boolean(result?.ok), result?.error);
                    setTimeout(() => void sendScreenFrameNow(true), 260);
                  });
                } else {
                  answer(emitRemoteCmd(cmd));
                }
              });
              return;
            }
          } catch {}
        });
        const scheduleReconnect = (ev) => {
          stopScreenStream();
          if (pingTimer) { clearInterval(pingTimer); pingTimer = null; }
          if (pongTimer) { clearTimeout(pongTimer); pongTimer = null; }
          if (ws === sock) ws = null;
          if (reconnectTimer) return;
          // The room is gone for good; only new pairing credentials help
          if (ev?.code === 4001) { reportRelay("failed", "room_closed"); return; }
          if (opened) reportRelay("connecting");
          else void explainRelayFailure().then((reason) => {
            if (ws && ws.readyState === 1) return;
            reportRelay("failed", reason);
            if (reason === "room_closed") clearTimeout(reconnectTimer);
          });
          const wait = backoffMs;
          backoffMs = Math.min(backoffMs * 2, 30000);
          reconnectTimer = setTimeout(connectRelayWs, wait);
        };
        sock.addEventListener("close", scheduleReconnect);
        sock.addEventListener("error", () => {
          try { sock.close(); } catch {}
        });
      } catch {
        reportRelay("failed", "unreachable");
        if (!reconnectTimer) {
          const wait = backoffMs;
          backoffMs = Math.min(backoffMs * 2, 30000);
          reconnectTimer = setTimeout(connectRelayWs, wait);
        }
      }
    };
    reportRelay("connecting");
    connectRelayWs();
  } else {
    // Pushing state over HTTP would look connected while every command from the phone got lost
    console.log(JSON.stringify({ __stoa_error: "phone access through a relay needs Bun, or Node.js 22 or newer" }));
    process.exit(1);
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
        /^172\\.(1[6-9]|2\\d|3[01])\\./.test(addr);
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
  if (text.startsWith("data:image/")) return text;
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

/** Cancels upstream work when the client disconnects. The request's own "close" fires as soon as its body is read. */
function abortWhenClientLeaves(req, res) {
  const ac = new AbortController();
  const onClose = () => { if (!res.writableEnded) ac.abort(); };
  res.on("close", onClose);
  const sock = req?.socket || res?.socket;
  if (sock) sock.on("close", onClose);
  return ac;
}
function bindReaderAbort(reader, ac) {
  const onAbort = () => { void reader.cancel().catch(() => {}); };
  if (ac.signal.aborted) {
    onAbort();
    return () => {};
  }
  ac.signal.addEventListener("abort", onAbort, { once: true });
  return () => ac.signal.removeEventListener("abort", onAbort);
}
const isRetryableStatus = (status) => status === 429 || status === 502 || status === 503 || status === 504;
const toChatUrl = (base) =>
  base.endsWith("/chat/completions") ? base : base + (base.endsWith("/v1") ? "" : "/v1") + "/chat/completions";
function failoverTargets() {
  return FAILOVER_CANDIDATES.filter((c) => c && c.baseUrl && !String(c.baseUrl).startsWith("cli://")).map((c) => ({
    baseUrl: trimSlash(String(c.baseUrl)),
    apiKey: String(c.apiKey || ""),
    model: String(c.model || CLOUD_MODEL),
    route: "cloud-failover",
  }));
}
const cloudTargets = (model) => [
  { baseUrl: CLOUD_UPSTREAM, apiKey: CLOUD_KEY, model, route: "cloud" },
  ...failoverTargets(),
];

function anthropicImageToOpenAi(blk) {
  const src = blk?.source;
  const url = src?.type === "base64" && src.data
    ? "data:" + (src.media_type || "image/png") + ";base64," + src.data
    : src?.type === "url" ? src.url : "";
  return url ? { type: "image_url", image_url: { url } } : null;
}
function anthropicMessagesToOpenAi(messages) {
  const out = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    if (typeof m?.content === "string") {
      out.push({ role: m.role, content: m.content });
      continue;
    }
    const texts = [];
    const images = [];
    const toolCalls = [];
    for (const blk of Array.isArray(m?.content) ? m.content : []) {
      if (blk?.type === "text" && typeof blk.text === "string") texts.push(blk.text);
      else if (blk?.type === "image") images.push(anthropicImageToOpenAi(blk));
      else if (blk?.type === "tool_use") {
        toolCalls.push({
          id: blk.id || "call_" + toolCalls.length,
          type: "function",
          function: { name: blk.name || "", arguments: JSON.stringify(blk.input || {}) },
        });
      } else if (blk?.type === "tool_result") {
        const parts = Array.isArray(blk.content) ? blk.content : [];
        images.push(...parts.filter((p) => p?.type === "image").map(anthropicImageToOpenAi));
        out.push({
          role: "tool",
          tool_call_id: blk.tool_use_id || "call_0",
          content: typeof blk.content === "string"
            ? blk.content
            : parts.filter((p) => p?.type !== "image").map((p) => p?.text ?? JSON.stringify(p)).join("\\n"),
        });
      }
    }
    const text = texts.join("\\n");
    const imageParts = images.filter(Boolean);
    if (toolCalls.length > 0) out.push({ role: "assistant", content: text || null, tool_calls: toolCalls });
    else if (imageParts.length > 0) {
      out.push({ role: m.role, content: [...(text ? [{ type: "text", text }] : []), ...imageParts] });
    } else if (text) out.push({ role: m.role, content: text });
  }
  return out;
}
const toAnthropicStopReason = (finish) =>
  finish === "tool_calls" ? "tool_use" : finish === "length" ? "max_tokens" : "end_turn";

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
    if (!ALLOW_LAN || !PAIR_PIN || !COMPANION_TOKEN || !E2EE_KEY) {
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: { message: "PIN pairing is not enabled" } }));
      return;
    }
    const sendPin = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    let body = null;
    try { body = JSON.parse((await readBody(req)).toString("utf8") || "{}"); } catch {}
    if (!body || typeof body !== "object") {
      sendPin(400, { error: { message: "Invalid JSON body" } });
      return;
    }
    if (body.v !== 2) {
      // Older phones send the code, and expect the credentials, in the clear
      sendPin(426, { error: { code: "update_required", message: "Update Stoa on this phone, or scan the QR code on the computer instead." } });
      return;
    }
    const rawIp = String(req.socket?.remoteAddress || "").replace(/^::ffff:/, "") || "lan";
    if (typeof body.pub === "string") {
      try {
        const opened = await openPinSession(b64ToU8(body.pub), rawIp);
        if (opened) sendPin(200, opened);
        else sendPin(429, { error: { message: "Too many PIN attempts. Wait 1 minute." } });
      } catch {
        sendPin(400, { error: { message: "Invalid public key" } });
      }
      return;
    }
    const session = pinSessions.get(String(body.id || ""));
    if (!session || Date.now() - session.at > PIN_SESSION_MS) {
      // No guess was checked, so it does not use up the code
      sendPin(401, { error: { message: "Invalid 6-digit pairing code" } });
      return;
    }
    const now = Date.now();
    const bucket = (pinAttemptsByIp.get(rawIp) || []).filter((ts) => now - ts < 60000);
    if (wrongPins >= MAX_WRONG_PINS) {
      sendPin(403, { error: { message: "6-digit pairing is off after too many wrong codes. Turn phone access off and on, or scan the QR code." } });
      return;
    }
    if (pinAttempts >= MAX_PIN_ATTEMPTS) {
      sendPin(403, { error: { message: "This pairing code is locked after too many attempts. A new one appears within 10 minutes; the QR code still works." } });
      return;
    }
    if (bucket.length >= 6) {
      sendPin(429, { error: { message: "Too many PIN attempts. Wait 1 minute." } });
      return;
    }
    // Counted before the slow check: guesses sent at the same time must not all pass the test above
    pinAttempts += 1;
    pinAttemptsByIp.set(rawIp, [...bucket, now]);
    const sealed = await redeemPinSession(String(body.id || ""), String(body.proof || ""), {
      token: COMPANION_TOKEN,
      e2eeKey: E2EE_KEY,
      name: cleanHostName || "Desktop",
    });
    if (!sealed) {
      wrongPins += 1;
      sendPin(401, { error: { message: "Invalid 6-digit pairing code" } });
      return;
    }
    pinAttemptsByIp.delete(rawIp);
    console.log(JSON.stringify({ __stoa_paired: String(req.headers["x-stoa-device-name"] || "").trim().slice(0, 48) || "Stoa Mobile" }));
    sendPin(200, sealed);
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
  if (url.startsWith("/stoa/v1/")) {
    const sendJson = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (url === "/stoa/v1/status" && req.method === "GET") {
      const version = stateEpoch + "-" + stateCount;
      const isKnown = req.headers["x-stoa-state"] === version;
      const state = latestDesktopState && !isKnown ? await encryptE2eeEnvelope(latestDesktopState, "state") : null;
      sendJson(200, { ok: true, lanIp: lanIp || null, version, state });
      return;
    }
    if (url === "/stoa/v1/screen/frame" && req.method === "GET") {
      const frame = (await captureScreenFrame()) || { dataUrl: "", width: 0, height: 0, ts: Date.now() };
      const enc = await encryptE2eeEnvelope(frame, "screen_frame");
      sendJson(enc ? 200 : 503, enc || { error: { message: "Encryption key missing" } });
      return;
    }
    // Every phone command arrives here as one encrypted envelope, on LAN as well as through the relay.
    if (url === "/stoa/v1/command" && req.method === "POST") {
      let envelope = null;
      try { envelope = JSON.parse((await readBody(req)).toString("utf8")); } catch {}
      const cmd = await decryptCommandEnvelope(envelope);
      if (!cmd) {
        sendJson(400, { error: { message: "Command rejected: not encrypted for this desktop, expired, or already used" } });
        return;
      }
      if (cmd === STALE_RUN) {
        sendJson(409, await encryptE2eeEnvelope({ id: envelope.iv, ok: false, ...cmd }, "ack"));
        return;
      }
      if (cmd.type === "screen_input") {
        const result = await executeScreenInput(cmd);
        sendJson(result.ok ? 200 : 400, result);
        return;
      }
      if (emitRemoteCmd(cmd)) sendJson(202, { ok: true });
      else sendJson(400, { error: { message: "Command not allowed" } });
      return;
    }
    sendJson(404, { error: { message: "Unknown route" } });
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
    const isAliasModel =
      !rawModel ||
      lowerModel.startsWith("stoa/") ||
      lowerModel === "stoa-cloud" ||
      lowerModel === "cloud" ||
      lowerModel === "auto" ||
      (lowerModel.startsWith("claude-") && !CLOUD_UPSTREAM.toLowerCase().includes("anthropic.com"));

    const ac = abortWhenClientLeaves(req, res);
    const targets = useCloud
      ? cloudTargets(isAliasModel ? CLOUD_MODEL : rawModel)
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
        if (idx < targets.length - 1 && isRetryableStatus(upstream.status)) continue;
        res.writeHead(upstream.status, {
          "Content-Type": upstream.headers.get("content-type") || "application/json",
          "X-Stoa-Route": t.route,
          "X-Stoa-Model": t.model || rawModel || "local",
        });
        if (!upstream.body) { res.end(); return; }
        const reader = upstream.body.getReader();
        const unbind = bindReaderAbort(reader, ac);
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) res.write(Buffer.from(value));
          }
        } finally {
          unbind();
        }
        res.end();
        return;
      } catch (err) {
        lastErr = err;
        if (res.headersSent || ac.signal.aborted) break;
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
      const ac = abortWhenClientLeaves(req, res);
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
        // Fall through to the translated failover providers below
        if (isRetryableStatus(upstream.status) && failoverTargets().length > 0) throw new Error("HTTP " + upstream.status);
        res.writeHead(upstream.status, {
          "Content-Type": upstream.headers.get("content-type") || "application/json",
          "X-Stoa-Route": "cloud",
        });
        if (!upstream.body) { res.end(); return; }
        const reader = upstream.body.getReader();
        const unbind = bindReaderAbort(reader, ac);
        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) res.write(Buffer.from(value));
          }
        } finally {
          unbind();
        }
        res.end();
        return;
      } catch (err) {
        if (res.headersSent || ac.signal.aborted) {
          res.end();
          return;
        }
        if (failoverTargets().length === 0) {
          res.writeHead(502, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: String(err?.message || err) } }));
          return;
        }
      }
    }

    // Translate Anthropic Messages -> OpenAI Chat Completions for local llama-server or OpenAI-compatible cloud
    const oaiMsgs = [];
    if (typeof parsed.system === "string" && parsed.system.trim()) {
      oaiMsgs.push({ role: "system", content: parsed.system });
    } else if (Array.isArray(parsed.system)) {
      const sysText = parsed.system.map((b) => (typeof b?.text === "string" ? b.text : "")).filter(Boolean).join("\\n");
      if (sysText) oaiMsgs.push({ role: "system", content: sysText });
    }
    oaiMsgs.push(...anthropicMessagesToOpenAi(parsed.messages));

    const oaiPayload = {
      model: useCloud ? (parsed.model === "stoa-cloud" || parsed.model === "cloud" ? CLOUD_MODEL : parsed.model) : "local",
      messages: oaiMsgs,
      max_tokens: Number(parsed.max_tokens || 4096),
      temperature: typeof parsed.temperature === "number" ? parsed.temperature : 0.7,
      stream: Boolean(parsed.stream),
      ...(parsed.stream ? { stream_options: { include_usage: true } } : {}),
    };
    if (Array.isArray(parsed.tools) && parsed.tools.length > 0) {
      oaiPayload.tools = parsed.tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description || "", parameters: t.input_schema || { type: "object" } },
      }));
    }

    const targets = !useCloud
      ? [{ baseUrl: LOCAL_UPSTREAM, apiKey: "", model: "local", route: "local" }]
      : CLOUD_UPSTREAM.toLowerCase().includes("anthropic.com") ? failoverTargets() : cloudTargets(oaiPayload.model);
    const ac = abortWhenClientLeaves(req, res);
    let emit = null;
    try {
      let upstream = null;
      let route = "local";
      for (let i = 0; i < targets.length; i++) {
        const t = targets[i];
        const isLast = i === targets.length - 1;
        const payload = { ...oaiPayload, model: t.model };
        route = t.route;
        try {
          upstream = await fetch(toChatUrl(t.baseUrl), {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(t.apiKey ? { Authorization: "Bearer " + t.apiKey } : {}),
            },
            body: JSON.stringify(t.route === "local" ? payload : maskOutboundPayload(payload)),
            signal: ac.signal,
          });
          if (isLast || !isRetryableStatus(upstream.status)) break;
        } catch (err) {
          if (isLast || ac.signal.aborted) throw err;
        }
      }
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
        res.writeHead(200, { "Content-Type": "application/json", "X-Stoa-Route": route });
        res.end(JSON.stringify({
          id: msgId,
          type: "message",
          role: "assistant",
          model: parsed.model || oaiPayload.model,
          content: blocks.length > 0 ? blocks : [{ type: "text", text: "" }],
          stop_reason: toAnthropicStopReason(choice?.finish_reason),
          usage: { input_tokens: data?.usage?.prompt_tokens || 0, output_tokens: data?.usage?.completion_tokens || 0 },
        }));
        return;
      }

      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Stoa-Route": route,
      });
      emit = (ev, obj) => res.write(\`event: \${ev}\\ndata: \${JSON.stringify(obj)}\\n\\n\`);
      emit("message_start", {
        type: "message_start",
        message: { id: msgId, type: "message", role: "assistant", model: parsed.model || oaiPayload.model, content: [], usage: { input_tokens: 0, output_tokens: 0 } },
      });

      const reader = upstream.body.getReader();
      const unbind = bindReaderAbort(reader, ac);
      const decoder = new TextDecoder();
      let buf = "";
      let stopReason = "end_turn";
      let upstreamError = "";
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
      let usage = null;
      let ended = false;
      while (!ended) {
        const { value, done } = await reader.read();
        ended = done;
        // The last event may arrive without a trailing newline
        buf += done ? decoder.decode() + "\\n" : decoder.decode(value, { stream: true });
        const lines = buf.split("\\n");
        buf = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line.startsWith("data:")) continue;
          const payloadStr = line.slice(5).trim();
          if (!payloadStr || payloadStr === "[DONE]") continue;
          try {
            const chunk = JSON.parse(payloadStr);
            if (chunk?.usage) usage = chunk.usage;
            if (chunk?.error) upstreamError = String(chunk.error.message || "Upstream error");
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
            const finish = chunk?.choices?.[0]?.finish_reason;
            if (finish) stopReason = toAnthropicStopReason(finish);
          } catch {}
        }
      }
      unbind();
      if (upstreamError) throw new Error(upstreamError);
      if (textBlockIndex !== -1) {
        emit("content_block_stop", { type: "content_block_stop", index: textBlockIndex });
      }
      for (const entry of toolBlockMap.values()) {
        emit("content_block_stop", { type: "content_block_stop", index: entry.blockIdx });
      }
      emit("message_delta", { type: "message_delta", delta: { stop_reason: stopReason }, usage: { input_tokens: usage?.prompt_tokens || 0, output_tokens: usage?.completion_tokens || 0 } });
      emit("message_stop", { type: "message_stop" });
      res.end();
    } catch (err) {
      const body = { type: "error", error: { type: "api_error", message: String(err?.message || err) } };
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body));
      } else {
        if (emit) emit("error", body);
        res.end();
      }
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
