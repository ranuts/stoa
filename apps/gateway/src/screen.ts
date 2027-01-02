import { execFile, execFileSync, spawn as spawnChild } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import type { CommandAnswer } from "@stoa/core/protocol";
import { isBlackBmpBytes } from "./black-frame.ts";
import { mayControlScreen } from "./desktop-state.ts";
import type { PhoneCommand } from "./envelope.ts";
import { config, onShutdown } from "./host.ts";
import { getDesktopHostCapabilities } from "./platform/host-adapter.ts";
import { buildBmpHeader, LocalRfbClient, RfbError } from "./rfb-client.ts";
import { DATA_DIR, getRfbCredentials, hasRfbCredentials, isScreenShared } from "./settings.ts";
import { errorText } from "./util.ts";

const execFileAsync = promisify(execFile);
const rfbClient = new LocalRfbClient(5900);
let frameSeq = 0;
let lastRfbEncoded: { rev: number; hash: string; dataUrl: string; width: number; height: number } | null = null;
let rfbOwnerVerifiedAt = 0;

export function resetRfbClient(): void {
  rfbClient.disconnect();
  lastRfbEncoded = null;
  rfbOwnerVerifiedAt = 0;
}

export function allowRfbLogin(): void {
  rfbClient.allowLogin();
  lastRfbEncoded = null;
  rfbOwnerVerifiedAt = 0;
}

const ALLOWED_RFB_DAEMON_RE = /^(?:launchd|screensharingd|AppleVNCServer)$/i;

export interface Port5900Listener {
  proto: string;
  localAddr: string;
  pid: number;
}

/**
 * Parses `/usr/sbin/netstat -anv -p tcp` output for LISTEN sockets bound to port 5900
 * on addresses reachable via loopback (`*`, `127.0.0.1`, `0.0.0.0`, `::`, `::1`).
 * Exported for unit testing.
 */
export function parseMacPort5900Listeners(netstatOut: string): Port5900Listener[] {
  const listeners: Port5900Listener[] = [];
  for (const line of netstatOut.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("tcp")) continue;
    const cols = trimmed.split(/\s+/);
    // Proto Recv-Q Send-Q LocalAddress ForeignAddress State rxbytes txbytes rhiwat shiwat process:pid ...
    if (cols.length < 6) continue;
    const proto = cols[0];
    const localAddr = cols[3];
    const state = cols[5];
    if (state !== "LISTEN" || !localAddr.endsWith(".5900")) continue;
    const host = localAddr.slice(0, -".5900".length);
    if (host !== "*" && host !== "127.0.0.1" && host !== "0.0.0.0" && host !== "::1" && host !== "::") continue;
    // Process names on macOS may contain spaces and colons (e.g. "a:1 b:42424"), whereas trailing
    // netstat columns (state/options/gencnt/flags) are numeric/hex and never contain `:`.
    // Scan from column 10 to end and keep the LAST `:<digits>` token; fail closed (`pid = -1`) if none.
    let pid = -1;
    for (let i = 10; i < cols.length; i++) {
      const m = /:(\d+)$/.exec(cols[i]);
      if (m) {
        const parsed = Number.parseInt(m[1], 10);
        pid = Number.isInteger(parsed) && parsed > 0 ? parsed : -1;
      }
    }
    // Fail closed: retain unparseable port-5900 LISTEN lines with pid = -1 so owner verification rejects them.
    listeners.push({ proto, localAddr, pid });
  }
  return listeners;
}

/**
 * Verifies that TCP port 5900 is owned exclusively by root's macOS Screen Sharing / launchd before
 * sending Mac login credentials over RFB, preventing an unprivileged local listener (including a
 * more-specific `127.0.0.1:5900` bind shadowing root's `*:5900`) from stealing passwords.
 * Uses `/usr/sbin/netstat -anv -p tcp` + `/bin/ps` because unprivileged `lsof` cannot see root sockets on macOS.
 */
async function verifyMacScreenSharingOwner(): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  if (Date.now() - rfbOwnerVerifiedAt < 5000) return true;
  try {
    const { stdout } = await execFileAsync("/usr/sbin/netstat", ["-anv", "-p", "tcp"], {
      timeout: 2000,
      maxBuffer: 4 * 1024 * 1024,
    });
    const listeners = parseMacPort5900Listeners(stdout);
    if (listeners.length === 0 || listeners.some((l) => l.pid <= 0)) {
      rfbOwnerVerifiedAt = 0;
      return false;
    }
    const uniquePids = [...new Set(listeners.map((l) => l.pid))];
    const { stdout: psOut } = await execFileAsync(
      "/bin/ps",
      ["-o", "pid=,uid=,comm=", "-p", uniquePids.join(",")],
      { timeout: 1500 },
    );
    const verifiedRootPids = new Set<number>();
    for (const line of psOut.split("\n")) {
      const m = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
      if (!m) continue;
      const pid = Number.parseInt(m[1], 10);
      const uid = Number.parseInt(m[2], 10);
      const commBase = path.basename(m[3].trim());
      if (uid === 0 && ALLOWED_RFB_DAEMON_RE.test(commBase)) {
        verifiedRootPids.add(pid);
      }
    }
    // Every loopback/wildcard port 5900 listener must be a verified root Screen Sharing daemon,
    // and at least one must cover IPv4 (`127.0.0.1:5900`) where LocalRfbClient connects.
    const allTrusted = listeners.every((l) => verifiedRootPids.has(l.pid));
    const hasIpv4 = listeners.some(
      (l) =>
        (l.proto === "tcp4" || l.proto === "tcp46") &&
        (l.localAddr === "*.5900" || l.localAddr === "127.0.0.1.5900" || l.localAddr === "0.0.0.0.5900"),
    );
    if (allTrusted && hasIpv4) {
      rfbOwnerVerifiedAt = Date.now();
      return true;
    }
  } catch {
    // Fall through to false (fail closed)
  }
  rfbOwnerVerifiedAt = 0;
  return false;
}

/** Writes the 54-byte BMP header and BGRA framebuffer directly via scatter-gather I/O (zero full-frame copy). */
async function writeBmpZeroCopy(filePath: string, width: number, height: number, bgra: Buffer): Promise<void> {
  const fh = await fs.open(filePath, "w", 0o600);
  try {
    await fh.writev([buildBmpHeader(width, height, bgra.length), bgra]);
  } finally {
    await fh.close();
  }
}

/** What the failed program printed says more than the exit status. */
const commandError = (err: unknown): string =>
  (err instanceof Error && "stderr" in err && String(err.stderr)) || errorText(err);

// Prevent macOS idle/AC system sleep while Gateway & Mobile Bridge are active (display can still sleep; auto-releases on exit)
export function keepMacAwake(): void {
  if (!config.keepAwake || process.platform !== "darwin") return;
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

/** Sweep leftover screen capture frames from previous crashed runs. */
export async function sweepStaleScreenFrames(): Promise<void> {
  if (!DATA_DIR) return;
  const screenDir = path.join(DATA_DIR, "screen-tmp");
  try {
    const entries = await fs.readdir(screenDir);
    await Promise.all(
      entries
        .filter((f) => f.startsWith("frame-"))
        .map((f) => fs.unlink(path.join(screenDir, f)).catch(() => {})),
    );
  } catch {
    // directory does not exist yet
  }
}

// Remote Desktop screen capture & input synthesis (macOS native, zero external deps)
interface MacDisplayInfo {
  idx: number;
  x: number;
  y: number;
  w: number;
  h: number;
  at: number;
}
let cachedDisplay: MacDisplayInfo = { idx: 1, x: 0, y: 0, w: 1440, h: 900, at: 0 };
let lastCapturedDisplay: MacDisplayInfo | null = null;
let lastDisplayWakeAt = 0;
function wakeMacDisplay(seconds: number): void {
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
  } catch {
    // The capture below reports a screen that stayed dark
  }
}

async function isMacDisplayAsleep(): Promise<boolean> {
  if (process.platform !== "darwin") return false;
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", [
      "-l", "JavaScript", "-e",
      'ObjC.import("CoreGraphics"); JSON.stringify({ asleep: Boolean($.CGDisplayIsAsleep($.CGMainDisplayID())) });',
    ], { timeout: 2000 });
    return (JSON.parse(stdout.trim()) as { asleep: boolean }).asleep;
  } catch {
    return false;
  }
}

/** Whether the login window covers this user's desktop; null when macOS does not say. */
async function isMacLocked(): Promise<boolean | null> {
  try {
    const { stdout } = await execFileAsync("/usr/bin/osascript", [
      "-l", "JavaScript", "-e",
      'ObjC.import("CoreGraphics"); JSON.stringify(ObjC.deepUnwrap(ObjC.castRefToObject($.CGSessionCopyCurrentDictionary())) || {});',
    ], { timeout: 2000 });
    const session = JSON.parse(stdout.trim()) as {
      CGSSessionScreenIsLocked?: unknown;
      kCGSSessionOnConsoleKey?: unknown;
    };
    if (session.CGSSessionScreenIsLocked) return true;
    // Absent while unlocked, so another field has to show that this is an answer at all
    return session.kCGSSessionOnConsoleKey === undefined ? null : !session.kCGSSessionOnConsoleKey;
  } catch {
    return null;
  }
}

const UNLOCKED_FOR_MS = 1000;
let unlockedAt = 0;
/** Asking macOS takes up to a tenth of a second, too long for every key. */
async function isKnownUnlocked(mayBeRecent: boolean): Promise<boolean> {
  if (mayBeRecent && Date.now() - unlockedAt < UNLOCKED_FOR_MS) return true;
  const isUnlocked = (await isMacLocked()) === false;
  unlockedAt = isUnlocked ? Date.now() : 0;
  return isUnlocked;
}

const isLoginFailure = (err: unknown): boolean => err instanceof RfbError && err.code === "auth_failed";

async function isMostlyBlackJpeg(jpgPath: string, jpgBytes: number): Promise<boolean> {
  // Normal 1280px desktop screenshots are 40KB-250KB; solid-black captures are tiny (<24KB).
  if (jpgBytes >= 24000) return false;
  const bmpPath = jpgPath + ".luma.bmp";
  try {
    await execFileAsync("/usr/bin/sips", ["-z", "8", "12", "-s", "format", "bmp", jpgPath, "--out", bmpPath], { timeout: 2500 });
    const bmp = await fs.readFile(bmpPath);
    return isBlackBmpBytes(bmp);
  } catch {
    return false;
  } finally {
    await fs.unlink(bmpPath).catch(() => {});
  }
}

/**
 * Queries the currently active macOS display (the display containing the cursor,
 * falling back to Display 1) with its global CGDisplayBounds origin and size so
 * both multi-monitor switching and click coordinates stay accurate.
 */
async function getActiveMacDisplay(forceRefresh = false): Promise<MacDisplayInfo> {
  if (!forceRefresh && Date.now() - cachedDisplay.at < 1500 && cachedDisplay.w > 0) {
    return cachedDisplay;
  }
  if (process.platform !== "darwin") return cachedDisplay;
  try {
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
      "  if (mouse.x >= f.origin.x && mouse.x < f.origin.x + f.size.width && mouse.y >= f.origin.y && mouse.y < f.origin.y + f.size.height) {",
      "    chosen = info;",
      "    break;",
      "  }",
      "}",
      "if (!chosen) {",
      "  const m = $.CGMainDisplayID();",
      "  chosen = { idx: 1, x: 0, y: 0, w: Number($.CGDisplayPixelsWide(m)), h: Number($.CGDisplayPixelsHigh(m)) };",
      "}",
      "JSON.stringify(chosen);",
    ].join(" ");
    const { stdout } = await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], {
      timeout: 3000,
    });
    const parsed = JSON.parse(stdout.trim()) as Partial<MacDisplayInfo>;
    if (parsed.w && parsed.w > 0 && parsed.h && parsed.h > 0) {
      cachedDisplay = {
        idx: Math.max(1, Number(parsed.idx || 1)),
        x: Number(parsed.x || 0),
        y: Number(parsed.y || 0),
        w: parsed.w,
        h: parsed.h,
        at: Date.now(),
      };
      return cachedDisplay;
    }
  } catch {
    // The last known display geometry is close enough to click by
  }
  return cachedDisplay;
}

export interface ScreenFrame {
  dataUrl: string;
  width: number;
  height: number;
  ts: number;
  hash?: string;
  error?: string;
  /** Same picture as `previousHash`, so `dataUrl` is empty. */
  unchanged?: boolean;
}

export const SCREEN_OFF: CommandAnswer = {
  ok: false,
  code: "screen_off",
  error: "This desktop does not let phones see its screen.",
};

const LOGIN_FAILED_FRAME = {
  dataUrl: "",
  width: 0,
  height: 0,
  error: "macOS Screen Sharing login failed — check your Mac username and password in Stoa Settings → Phone & API.",
};

let captureInFlight: Promise<ScreenFrame | null> | null = null;
/** Shares active capture for LAN HTTP callers (`coalesce = true`), returns null for relay ticks so `pendingForcedCapture` works cleanly. */
export async function captureScreenFrame(previousHash = "", coalesce = false): Promise<ScreenFrame | null> {
  if (!isScreenShared()) return null;
  if (captureInFlight) {
    if (!coalesce) return null;
    const shared = await captureInFlight;
    if (!isScreenShared() || !shared) return null;
    if (previousHash && shared.hash && shared.hash === previousHash) {
      return { unchanged: true, hash: shared.hash, dataUrl: "", width: shared.width, height: shared.height, ts: Date.now() };
    }
    return shared;
  }
  const runCapture = capture(previousHash);
  captureInFlight = runCapture;
  try {
    const frame = await runCapture;
    return isScreenShared() ? frame : null;
  } finally {
    if (captureInFlight === runCapture) captureInFlight = null;
  }
}

async function capture(previousHash: string): Promise<ScreenFrame | null> {
  if (!getDesktopHostCapabilities().screenCapture) {
    return { dataUrl: "", width: 0, height: 0, ts: Date.now(), error: "Remote Screen is currently supported on macOS desktop." };
  }
  const screenDir = DATA_DIR ? path.join(DATA_DIR, "screen-tmp") : path.join(os.tmpdir(), `stoa-screen-${process.pid}`);
  const randHex = crypto.randomBytes(8).toString("hex");
  const tmpFile = path.join(screenDir, `frame-${++frameSeq}-${randHex}.jpg`);
  const bmpFile = path.join(screenDir, `frame-${frameSeq}-${randHex}.bmp`);
  let rfbUnavailableReason = "";
  let hasLoginFailed = false;
  try {
    await fs.mkdir(screenDir, { recursive: true, mode: 0o700 });
    const needsSleepCheck = Date.now() - lastDisplayWakeAt >= 8000;
    const wasAsleep = needsSleepCheck ? await isMacDisplayAsleep() : false;
    wakeMacDisplay(25);
    if (wasAsleep) {
      await new Promise((r) => setTimeout(r, 550));
    }

    if (hasRfbCredentials()) {
      try {
        if (!rfbClient.isConnected() && !(await verifyMacScreenSharingOwner())) {
          throw new RfbError("unavailable", "Port 5900 is not owned by macOS Screen Sharing (root)");
        }
        const frame = await rfbClient.captureFrame(getRfbCredentials());
        if (!frame.changed && lastRfbEncoded && lastRfbEncoded.rev === frame.rev) {
          if (previousHash && lastRfbEncoded.hash === previousHash) {
            return {
              unchanged: true,
              hash: lastRfbEncoded.hash,
              dataUrl: "",
              width: lastRfbEncoded.width,
              height: lastRfbEncoded.height,
              ts: Date.now(),
            };
          }
          return {
            dataUrl: lastRfbEncoded.dataUrl,
            hash: lastRfbEncoded.hash,
            width: lastRfbEncoded.width,
            height: lastRfbEncoded.height,
            ts: Date.now(),
          };
        }
        if (frame.bgra.length < frame.width * frame.height * 4) {
          throw new RfbError("timeout", "Incomplete RFB framebuffer");
        }
        await writeBmpZeroCopy(bmpFile, frame.width, frame.height, frame.bgra);
        await execFileAsync(
          "/usr/bin/sips",
          ["-Z", "1280", "-s", "format", "jpeg", "-s", "formatOptions", "58", bmpFile, "--out", tmpFile],
          { timeout: 4000 },
        );
        const buf = await fs.readFile(tmpFile);
        const hash = crypto
          .createHash("sha1")
          .update(`rfb:${frame.width}x${frame.height}:`)
          .update(buf)
          .digest("hex");
        const dataUrl = `data:image/jpeg;base64,${buf.toString("base64")}`;
        lastRfbEncoded = { rev: frame.rev, hash, dataUrl, width: frame.width, height: frame.height };
        if (previousHash && hash === previousHash) {
          return { unchanged: true, hash, dataUrl: "", width: frame.width, height: frame.height, ts: Date.now() };
        }
        return {
          dataUrl,
          hash,
          width: frame.width,
          height: frame.height,
          ts: Date.now(),
        };
      } catch (err) {
        lastRfbEncoded = null;
        rfbOwnerVerifiedAt = 0;
        hasLoginFailed = isLoginFailure(err);
        if (hasLoginFailed && (await isMacLocked())) return { ...LOGIN_FAILED_FRAME, ts: Date.now() };
        rfbUnavailableReason = err instanceof Error ? err.message : String(err);
      }
    }

    const display = await getActiveMacDisplay();
    const { x, y, w, h, idx: displayIdx } = display;
    const captureArgs =
      w > 0 && h > 0
        ? ["-x", "-t", "jpg", "-C", "-R", `${x},${y},${w},${h}`, tmpFile]
        : ["-x", "-t", "jpg", "-C", "-D", String(displayIdx), tmpFile];
    const runCapture = async () => {
      await execFileAsync("/usr/sbin/screencapture", captureArgs, { timeout: 4000 });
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
        if (hasLoginFailed) return { ...LOGIN_FAILED_FRAME, ts: Date.now() };
        return {
          dataUrl: "",
          width: w,
          height: h,
          ts: Date.now(),
          error: rfbUnavailableReason
            ? `Mac is locked and Screen Sharing is unreachable (${rfbUnavailableReason}). Enable Screen Sharing in macOS System Settings → General → Sharing.`
            : "Mac screen captured black — display may be locked/asleep. Enable Lock-Screen Unlock (macOS Screen Sharing) in Stoa Settings → Phone & API.",
        };
      }
    }
    lastCapturedDisplay = { ...display, at: Date.now() };
    const hash = crypto.createHash("sha1").update(`d${x},${y},${w},${h}:`).update(buf).digest("hex");
    if (previousHash && hash === previousHash) {
      return { unchanged: true, hash, dataUrl: "", width: w, height: h, ts: Date.now() };
    }
    return {
      dataUrl: `data:image/jpeg;base64,${buf.toString("base64")}`,
      hash,
      width: w,
      height: h,
      ts: Date.now(),
    };
  } catch (err) {
    const msg = commandError(err);
    const permErr = msg.includes("could not create image")
      ? "Screen Recording permission required on Mac (Settings → Privacy & Access)"
      : msg.slice(0, 180);
    return { dataUrl: "", width: 0, height: 0, ts: Date.now(), error: permErr };
  } finally {
    await fs.unlink(tmpFile).catch(() => {});
    await fs.unlink(bmpFile).catch(() => {});
  }
}

const MAC_KEY_CODES: Record<string, number> = {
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

/** ANSI virtual key codes for letters/digits so shortcuts work regardless of active IME/layout. */
const MAC_ANSI_CHAR_KEY_CODES: Record<string, number> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9,
  b: 11, q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
  o: 31, u: 32, i: 34, p: 35, l: 37, j: 38, k: 40, n: 45, m: 46,
};

const UTF8_CLIPBOARD_ENV = { ...process.env, LANG: "en_US.UTF-8", LC_CTYPE: "UTF-8" };

let screenInputQueue: Promise<void> = Promise.resolve();

async function runPbcopy(text: string): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const pb = spawnChild("/usr/bin/pbcopy", [], {
      stdio: ["pipe", "ignore", "ignore"],
      env: UTF8_CLIPBOARD_ENV,
    });
    const timer = setTimeout(() => {
      try {
        pb.kill("SIGKILL");
      } catch {
        // ignore
      }
      reject(new Error("pbcopy timed out"));
    }, 4000);
    pb.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    pb.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error("pbcopy failed"));
    });
    pb.stdin.end(text, "utf8");
  });
}

async function readClipboardSafe(): Promise<string | null> {
  try {
    const out = await execFileAsync("/usr/bin/pbpaste", [], {
      timeout: 2000,
      maxBuffer: 16 * 1024 * 1024,
      env: UTF8_CLIPBOARD_ENV,
    });
    return typeof out.stdout === "string" ? out.stdout : null;
  } catch {
    return null;
  }
}

const PASTE_TIME_MS = 150;
const MAX_TYPED_CHARS = 2000;

/** Pastes the text into the app in front. It may be a password, so it never stays on the clipboard. */
async function pasteText(text: string): Promise<void> {
  const before = await readClipboardSafe();
  const cancelCleanup = onShutdown(() => {
    execFileSync("/usr/bin/pbcopy", [], { input: before ?? "", env: UTF8_CLIPBOARD_ENV, timeout: 1000 });
  });
  try {
    await runPbcopy(text);
    // Key code 9 = virtual 'V', immune to non-Latin keyboard layouts
    await execFileAsync("/usr/bin/osascript", [
      "-e", 'tell application "System Events" to key code 9 using command down',
    ], { timeout: 4000 });
  } finally {
    await new Promise((r) => setTimeout(r, PASTE_TIME_MS));
    // Anything else was copied by the user in the meantime
    const now = await readClipboardSafe();
    if (now === text || now === null) await runPbcopy(before ?? "").catch(() => undefined);
    cancelCleanup();
  }
}

function refusalOf(cmd: PhoneCommand): CommandAnswer | null {
  if (!isScreenShared()) return SCREEN_OFF;
  if (cmd.action !== "wake" && !mayControlScreen()) {
    return { ok: false, code: "read_only", error: "This desktop is in read-only mode." };
  }
  return null;
}

export async function executeScreenInput(cmd: PhoneCommand): Promise<CommandAnswer> {
  const refusal = refusalOf(cmd);
  if (refusal) return refusal;
  if (!getDesktopHostCapabilities().inputControl) {
    return { ok: false, error: "Remote control is currently supported on macOS desktop." };
  }
  if (cmd.action === "type" && String(cmd.text ?? "").length > MAX_TYPED_CHARS) {
    return { ok: false, code: "too_long", error: "The text is too long." };
  }
  let answer: CommandAnswer = { ok: false, error: "Unsupported screen input action" };
  const run = screenInputQueue
    .catch(() => undefined)
    .then(async () => {
      answer = await executeScreenInputSerial(cmd);
    });
  screenInputQueue = run;
  await run;
  return answer;
}

async function executeScreenInputSerial(cmd: PhoneCommand): Promise<CommandAnswer> {
  // It may have waited behind other input while the desktop took the permission back
  const refusal = refusalOf(cmd);
  if (refusal) return refusal;
  const isAllowed = () => refusalOf(cmd) === null;
  try {
    const action = String(cmd.action || "");
    if (action === "wake") {
      lastDisplayWakeAt = 0;
      wakeMacDisplay(30);
      await new Promise((r) => setTimeout(r, 500));
      return { ok: true };
    }
    wakeMacDisplay(25);
    if (hasRfbCredentials()) {
      try {
        if (!rfbClient.isConnected() && !(await verifyMacScreenSharingOwner())) {
          throw new RfbError("unavailable", "Port 5900 is not owned by macOS Screen Sharing (root)");
        }
        const creds = getRfbCredentials();
        if (action === "click" || action === "double_click" || action === "right_click") {
          const rawX = Number(cmd.x ?? 0.5);
          const rawY = Number(cmd.y ?? 0.5);
          if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
            return { ok: false, error: "Invalid pointer coordinates" };
          }
          await rfbClient.sendPointer(creds, action, rawX, rawY, 0, isAllowed);
          return { ok: true };
        }
        if (action === "scroll") {
          const rawDy = Number(cmd.dy ?? 0);
          const rawX = Number(cmd.x ?? 0.5);
          const rawY = Number(cmd.y ?? 0.5);
          if (!Number.isFinite(rawDy) || !Number.isFinite(rawX) || !Number.isFinite(rawY)) {
            return { ok: false, error: "Invalid scroll parameters" };
          }
          await rfbClient.sendPointer(creds, "scroll", rawX, rawY, rawDy, isAllowed);
          return { ok: true };
        }
        if (action === "type") {
          const text = String(cmd.text ?? "");
          if (text) await rfbClient.sendText(creds, text, isAllowed);
          return { ok: true };
        }
        if (action === "key") {
          const key = String(cmd.key ?? "");
          const mods = Array.isArray(cmd.modifiers) ? cmd.modifiers.map(String) : [];
          const sent = await rfbClient.sendKey(creds, key, mods, isAllowed);
          return sent ? { ok: true } : { ok: false, error: `Unsupported key: ${key}` };
        }
      } catch (err) {
        rfbOwnerVerifiedAt = 0;
        // JXA below types into the user's own desktop, never into the lock screen the phone may be looking at
        const isLocked = await isMacLocked();
        const refusal = refusalOf(cmd);
        if (refusal) return refusal;
        if (isLocked !== false) {
          const reason = isLocked ? "Mac is locked" : "Cannot tell whether the Mac is locked";
          return {
            ok: false,
            error: isLoginFailure(err)
              ? "macOS Screen Sharing login failed — check username and password."
              : `${reason} and Screen Sharing is unreachable (${errorText(err)}).`.slice(0, 180),
          };
        }
      }
    }
    // What follows types into the user's own desktop. Behind the lock screen, a password would end up in a document
    if ((action === "type" || action === "key") && !(await isKnownUnlocked(action === "key"))) {
      return {
        ok: false,
        code: "locked",
        error: "The Mac is locked, or does not say whether it is. Save the Screen Sharing login in Stoa Settings → Phone & API to type on its lock screen.",
      };
    }
    const lateRefusal = refusalOf(cmd);
    if (lateRefusal) return lateRefusal;
    if (action === "click" || action === "double_click" || action === "right_click") {
      // Click against the display the phone is actually viewing when captured recently
      const display =
        lastCapturedDisplay && Date.now() - lastCapturedDisplay.at < 15_000
          ? lastCapturedDisplay
          : await getActiveMacDisplay();
      const rawX = Number(cmd.x ?? 0.5);
      const rawY = Number(cmd.y ?? 0.5);
      if (!Number.isFinite(rawX) || !Number.isFinite(rawY)) {
        return { ok: false, error: "Invalid pointer coordinates" };
      }
      const nx = Math.max(0, Math.min(1, rawX));
      const ny = Math.max(0, Math.min(1, rawY));
      const px = Math.min(display.x + Math.max(0, display.w - 1), Math.max(display.x, Math.round(display.x + nx * display.w)));
      const py = Math.min(display.y + Math.max(0, display.h - 1), Math.max(display.y, Math.round(display.y + ny * display.h)));
      const jxa = `
ObjC.import("Foundation");
ObjC.import("CoreGraphics");
const env = $.NSProcessInfo.processInfo.environment;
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
`;
      await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], {
        env: { ...process.env, STOA_X: String(px), STOA_Y: String(py), STOA_ACT: action },
        timeout: 4000,
      });
      return { ok: true };
    }

    if (action === "scroll") {
      const rawDy = Number(cmd.dy ?? 0);
      if (!Number.isFinite(rawDy)) return { ok: false, error: "Invalid scroll delta" };
      const dy = Math.max(-30, Math.min(30, Math.round(rawDy)));
      const jxa = `
ObjC.import("Foundation");
ObjC.import("CoreGraphics");
const env = $.NSProcessInfo.processInfo.environment;
const dy = Number(ObjC.unwrap(env.objectForKey("STOA_DY")));
const ev = $.CGEventCreateScrollWheelEvent(null, $.kCGScrollEventUnitLine, 1, dy);
$.CGEventPost($.kCGHIDEventTap, ev);
`;
      await execFileAsync("/usr/bin/osascript", ["-l", "JavaScript", "-e", jxa], {
        env: { ...process.env, STOA_DY: String(dy) },
        timeout: 4000,
      });
      return { ok: true };
    }

    if (action === "type") {
      const text = String(cmd.text ?? "");
      if (text) await pasteText(text);
      return { ok: true };
    }

    if (action === "key") {
      const key = String(cmd.key ?? "");
      const mods = Array.isArray(cmd.modifiers) ? cmd.modifiers : [];
      const usingParts: string[] = [];
      if (mods.includes("cmd") || mods.includes("meta")) usingParts.push("command down");
      if (mods.includes("ctrl")) usingParts.push("control down");
      if (mods.includes("alt")) usingParts.push("option down");
      if (mods.includes("shift")) usingParts.push("shift down");
      const usingClause = usingParts.length > 0 ? ` using {${usingParts.join(", ")}}` : "";
      if (Object.hasOwn(MAC_KEY_CODES, key)) {
        const code = MAC_KEY_CODES[key];
        await execFileAsync("/usr/bin/osascript", [
          "-e", `tell application "System Events" to key code ${code}${usingClause}`,
        ], { timeout: 4000 });
        return { ok: true };
      }
      if (key.length === 1) {
        const lower = key.toLowerCase();
        if (Object.hasOwn(MAC_ANSI_CHAR_KEY_CODES, lower)) {
          const code = MAC_ANSI_CHAR_KEY_CODES[lower];
          await execFileAsync("/usr/bin/osascript", [
            "-e", `tell application "System Events" to key code ${code}${usingClause}`,
          ], { timeout: 4000 });
          return { ok: true };
        }
      }
      return { ok: false, error: `Unsupported key: ${key}` };
    }
    return { ok: false, error: "Unknown screen input action" };
  } catch (err) {
    const msg = commandError(err);
    return {
      ok: false,
      error: msg.includes("1002") || msg.includes("not allowed")
        ? "Accessibility permission required on Mac (Settings → Privacy & Access)"
        : msg.slice(0, 180),
    };
  }
}
