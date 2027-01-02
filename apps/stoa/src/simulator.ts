import * as fs from "fs/promises";
import { batch, signal, untracked } from "nsh";
import process, { run, spawn } from "process";
import { encodeToolMediaResult } from "@stoa/inference";
import { makeDataUrl } from "./images";
import { detectPlatform, safeHomedir, windowsPsExec } from "./platform";
import type { OpenAIToolDef } from "./types";

/** POSIX single-quote wrapper for arguments evaluated by `adb shell`'s `/system/bin/sh -c`. */
export function posixSingleQuote(val: string): string {
  return `'${val.replaceAll("'", "'\\''")}'`;
}

/** Validates an iOS bundle ID / Android package name before passing to simctl or adb. */
export function validateSimBundleId(raw: string): string {
  const clean = raw.trim();
  if (!/^[A-Za-z][A-Za-z0-9_.-]{0,255}$/.test(clean)) {
    throw new Error(`Invalid bundle/package ID "${clean}"`);
  }
  return clean;
}

/** Validates a URL or deep link before passing to `simctl openurl` or `adb shell am start`. */
export function validateSimUrl(raw: string): string {
  const clean = raw.trim();
  if (!clean || /[\s\0-\x1f\x7f]/.test(clean)) {
    throw new Error("Simulator URL must not contain whitespace or control characters.");
  }
  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    throw new Error(`Invalid simulator URL "${clean}"`);
  }
  const proto = parsed.protocol.toLowerCase();
  if (proto === "javascript:" || proto === "file:" || proto === "data:" || proto === "vbscript:") {
    throw new Error(`Unsupported simulator URL scheme "${proto}"`);
  }
  return clean;
}

/** Validates a local app bundle/APK path before passing to `simctl install` or `adb install`. */
export function validateSimAppPath(raw: string): string {
  const clean = raw.trim();
  if (!clean || clean.startsWith("-") || /[\0\r\n]/.test(clean)) {
    throw new Error("Invalid simulator app path.");
  }
  if (!/\.(?:app|apk|ipa)$/i.test(clean)) {
    throw new Error("Simulator appPath must point to a .app, .apk, or .ipa bundle.");
  }
  return clean;
}

/**
 * Normalizes a point expressed in either 0..1 normalized space OR preview-image pixel
 * space (e.g. 443x960 on macOS) and projects it to exact native device pixels for ADB.
 */
export function scalePreviewPointToNative(
  x: number,
  y: number,
  previewW: number,
  previewH: number,
  nativeW = previewW,
  nativeH = previewH,
): { nx: number; ny: number; px: number; py: number } {
  const baseW = previewW > 0 ? previewW : nativeW;
  const baseH = previewH > 0 ? previewH : nativeH;
  const pt = normalizeSimPoint(x, y, baseW, baseH);
  const nw = nativeW > 0 ? nativeW : baseW;
  const nh = nativeH > 0 ? nativeH : baseH;
  return {
    nx: pt.nx,
    ny: pt.ny,
    px: Math.round(pt.nx * nw),
    py: Math.round(pt.ny * nh),
  };
}

export type SimPlatform = "ios" | "android";

export interface SimDevice {
  id: string;
  name: string;
  platform: SimPlatform;
  runtime: string;
  state: "booted" | "shutdown";
  /** For shutdown Android AVDs, the AVD name passed to `emulator -avd`. */
  avdName?: string;
}

export interface SimUiElement {
  id: string;
  role: string;
  label: string;
  /** Normalized center coordinates (0..1) relative to the device screen. */
  nx: number;
  ny: number;
  /** Normalized bounding box (0..1). */
  nw: number;
  nh: number;
  enabled?: boolean;
}

export interface SimFrame {
  deviceId: string;
  deviceName: string;
  platform: SimPlatform;
  dataUrl: string;
  /** Encoded preview image dimensions (may be downscaled to 960px on macOS). */
  width: number;
  height: number;
  /** Native device framebuffer pixel dimensions measured before downscaling (used by adb tap/swipe). */
  nativeWidth?: number;
  nativeHeight?: number;
  ts: number;
}

export interface SimActionOverlay {
  kind: "tap" | "swipe" | "type" | "key" | "launch";
  source: "ai" | "user";
  nx?: number;
  ny?: number;
  nx2?: number;
  ny2?: number;
  label?: string;
  ts: number;
}

/** Reactive desktop live state consumed by the WYSIWYG Simulator right-dock tab. */
export const simulatorDevices = signal<SimDevice[]>([]);
export const simulatorActiveDeviceId = signal<string | null>(null);
export const simulatorFrame = signal<SimFrame | null>(null);
export const simulatorLastAction = signal<SimActionOverlay | null>(null);
export const simulatorBusy = signal<boolean>(false);
export const simulatorLastError = signal<string | null>(null);

let activityListener: (() => void) | null = null;
/** Registers a callback fired when AI interacts with a simulator (e.g. auto-open right dock tab). */
export function onSimulatorAiActivity(cb: (() => void) | null): void {
  activityListener = cb;
}

function recordActionOverlay(action: Omit<SimActionOverlay, "ts">): void {
  simulatorLastAction.set({ ...action, ts: Date.now() });
}

/** Parses JPEG (SOF0/SOF2) or PNG IHDR dimensions directly from bytes with zero subprocess overhead. */
export function readImageDimensions(bytes: Uint8Array): { width: number; height: number } {
  // PNG signature + IHDR
  if (
    bytes.length >= 24 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47
  ) {
    const width =
      ((bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19]) >>> 0;
    const height =
      ((bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23]) >>> 0;
    if (width > 0 && height > 0) return { width, height };
  }
  // JPEG SOF0/SOF1/SOF2
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let i = 2;
    while (i + 8 < bytes.length) {
      if (bytes[i] !== 0xff) break;
      const marker = bytes[i + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      const len = (bytes[i + 2] << 8) | bytes[i + 3];
      if (len < 2) break;
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
        const height = (bytes[i + 5] << 8) | bytes[i + 6];
        const width = (bytes[i + 7] << 8) | bytes[i + 8];
        if (width > 0 && height > 0) return { width, height };
      }
      i += 2 + len;
    }
  }
  return { width: 390, height: 844 };
}

/** Normalizes either 0..1 coordinates or pixel coordinates into both normalized and pixel pairs. */
export function normalizeSimPoint(
  x: number,
  y: number,
  width: number,
  height: number,
): { nx: number; ny: number; px: number; py: number } {
  const safeW = Math.max(1, width);
  const safeH = Math.max(1, height);
  const isNorm = x >= 0 && x <= 1 && y >= 0 && y <= 1;
  const nx = Math.max(0.005, Math.min(0.995, isNorm ? x : x / safeW));
  const ny = Math.max(0.005, Math.min(0.995, isNorm ? y : y / safeH));
  return {
    nx,
    ny,
    px: Math.round(nx * safeW),
    py: Math.round(ny * safeH),
  };
}

/** Parses `xcrun simctl list devices available -j` output into sorted iOS Simulator entries. */
export function parseIosSimctlDevices(rawJson: string): SimDevice[] {
  try {
    const parsed = JSON.parse(rawJson) as {
      devices?: Record<
        string,
        Array<{
          udid?: string;
          name?: string;
          state?: string;
          isAvailable?: boolean;
        }>
      >;
    };
    const out: SimDevice[] = [];
    for (const [runtimeKey, list] of Object.entries(parsed.devices ?? {})) {
      if (!Array.isArray(list)) continue;
      // Only include iOS / iPadOS simulators (skip watchOS/tvOS/visionOS unless booted)
      const cleanRuntime = runtimeKey
        .replace(/^com\.apple\.CoreSimulator\.SimRuntime\./, "")
        .replace(/-/g, " ")
        .replace(/(\d+)\s+(\d+)/, "$1.$2");
      const isIos = /^iOS\b/i.test(cleanRuntime);
      for (const dev of list) {
        if (!dev?.udid || !dev?.name || dev.isAvailable === false) continue;
        const booted = String(dev.state ?? "").toLowerCase() === "booted";
        if (!isIos && !booted) continue;
        out.push({
          id: dev.udid,
          name: dev.name,
          platform: "ios",
          runtime: cleanRuntime,
          state: booted ? "booted" : "shutdown",
        });
      }
    }
    return out.sort((a, b) => {
      if (a.state !== b.state) return a.state === "booted" ? -1 : 1;
      const aPhone = /iPhone/i.test(a.name) ? 0 : 1;
      const bPhone = /iPhone/i.test(b.name) ? 0 : 1;
      if (aPhone !== bPhone) return aPhone - bPhone;
      return b.runtime.localeCompare(a.runtime);
    });
  } catch {
    return [];
  }
}

/** Parses `adb devices -l` and `emulator -list-avds` into unified Android device entries. */
export function parseAndroidAdbDevices(adbOutput: string, avdOutput = ""): SimDevice[] {
  const out: SimDevice[] = [];
  const bootedModels = new Set<string>();
  for (const rawLine of adbOutput.replaceAll("\r\n", "\n").split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("List of devices") || line.startsWith("*")) continue;
    const parts = line.split(/\s+/);
    const serial = parts[0];
    const state = parts[1];
    if (!serial || state !== "device") continue;
    const modelMatch = /model:(\S+)/.exec(line);
    const name = modelMatch ? modelMatch[1].replaceAll("_", " ") : serial;
    bootedModels.add(name.toLowerCase());
    out.push({
      id: serial,
      name,
      platform: "android",
      runtime: serial.startsWith("emulator-") ? "Android Emulator" : "Android Device",
      state: "booted",
    });
  }
  for (const rawLine of avdOutput.replaceAll("\r\n", "\n").split("\n")) {
    const avd = rawLine.trim();
    if (!avd || avd.startsWith("INFO") || avd.startsWith("WARNING")) continue;
    if (bootedModels.has(avd.replaceAll("_", " ").toLowerCase())) continue;
    out.push({
      id: `avd:${avd}`,
      name: avd.replaceAll("_", " "),
      platform: "android",
      runtime: "Android AVD",
      state: "shutdown",
      avdName: avd,
    });
  }
  return out;
}

/** Parses Android `uiautomator dump` XML into a compact list of interactive/labeled UI elements. */
export function parseAndroidUiXml(
  xml: string,
  screenWidth = 1080,
  screenHeight = 2400,
): SimUiElement[] {
  const elements: SimUiElement[] = [];
  const attr = (tag: string, key: string): string => {
    const m = new RegExp(`${key}="([^"]*)"`, "i").exec(tag);
    return m
      ? m[1]
          .replaceAll("&quot;", '"')
          .replaceAll("&amp;", "&")
          .replaceAll("&lt;", "<")
          .replaceAll("&gt;", ">")
          .trim()
      : "";
  };
  let maxX = screenWidth;
  let maxY = screenHeight;
  const nodeMatches = [...xml.matchAll(/<node\s+([^>]+?)\/?>/g)];
  // First pass: infer exact screen bounds from root node when present
  for (const m of nodeMatches.slice(0, 3)) {
    const bm = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attr(m[1], "bounds"));
    if (bm) {
      const r = Number(bm[3]);
      const b = Number(bm[4]);
      if (r > 200 && b > 200) {
        maxX = r;
        maxY = b;
        break;
      }
    }
  }
  for (const m of nodeMatches) {
    if (elements.length >= 80) break;
    const raw = m[1];
    const text = attr(raw, "text");
    const desc = attr(raw, "content-desc");
    const resId = attr(raw, "resource-id").split("/").pop() ?? "";
    const cls = attr(raw, "class").split(".").pop() ?? "View";
    const clickable = attr(raw, "clickable") === "true";
    const editable = /EditText|AutoComplete/i.test(cls);
    const label = text || desc || resId;
    if (!label && !clickable && !editable) continue;
    const bm = /\[(\d+),(\d+)\]\[(\d+),(\d+)\]/.exec(attr(raw, "bounds"));
    if (!bm) continue;
    const x1 = Number(bm[1]);
    const y1 = Number(bm[2]);
    const x2 = Number(bm[3]);
    const y2 = Number(bm[4]);
    const w = x2 - x1;
    const h = y2 - y1;
    if (w <= 2 || h <= 2) continue;
    elements.push({
      id: resId || `el_${elements.length + 1}`,
      role: editable ? "TextField" : clickable ? "Button" : cls,
      label: (label || cls).slice(0, 80),
      nx: Math.round(((x1 + w / 2) / maxX) * 1000) / 1000,
      ny: Math.round(((y1 + h / 2) / maxY) * 1000) / 1000,
      nw: Math.round((w / maxX) * 1000) / 1000,
      nh: Math.round((h / maxY) * 1000) / 1000,
      enabled: attr(raw, "enabled") !== "false",
    });
  }
  return elements;
}

/** Formats interactive UI elements concisely (~200-400 tokens) for LLM consumption. */
export function formatUiElementsForLlm(elements: SimUiElement[], device: SimDevice): string {
  if (elements.length === 0) {
    return `[${device.name} (${device.platform.toUpperCase()})] No accessible UI elements reported. Call sim__screenshot to inspect visually.`;
  }
  const lines = elements.slice(0, 70).map((el, i) => {
    const disabled = el.enabled === false ? " [disabled]" : "";
    return `${i + 1}. [${el.role}] "${el.label}" at (${el.nx.toFixed(3)}, ${el.ny.toFixed(3)})${disabled}`;
  });
  return `[${device.name} · ${elements.length} UI element(s); coordinates normalized 0..1]\n${lines.join("\n")}`;
}

/**
 * Routes non-allowlisted binaries through `/usr/bin/env` (Unix) or PowerShell
 * single-quoted exec (Windows) so packaged NSH builds work safely via OTA without
 * `cmd.exe /c` metacharacter injection.
 */
function toSimExec(bin: string, args: string[]): { cmd: string; args: string[] } {
  if (detectPlatform() === "windows") {
    const lower = bin.toLowerCase();
    if (lower === "adb.exe" || lower === "emulator.exe" || lower === "ffmpeg.exe") {
      return { cmd: bin, args };
    }
    return windowsPsExec(bin, args);
  }
  if (bin === "/usr/bin/osascript" || bin === "/usr/bin/open" || bin === "/usr/bin/env") {
    return { cmd: bin, args };
  }
  return { cmd: "/usr/bin/env", args: [bin, ...args] };
}

function runSim(bin: string, args: string[], opts?: { timeoutMs?: number }) {
  const exec = toSimExec(bin, args);
  return run(exec.cmd, exec.args, opts);
}

function spawnSim(
  bin: string,
  args: string[],
  opts?: { lines?: boolean; stdin?: "pipe" | "null"; timeoutMs?: number },
) {
  const exec = toSimExec(bin, args);
  return spawn(exec.cmd, exec.args, opts);
}

const SIM_BIN_TTL_MS = 30_000;
const simBinCache = new Map<string, { value: string | null; expiresAt: number }>();

async function resolveExecutable(cacheKey: string, candidates: string[]): Promise<string | null> {
  const hit = simBinCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  for (const c of candidates) {
    if (!c) continue;
    const probe = await runSim(c, ["--version"], { timeoutMs: 1800 }).catch(() => null);
    if (probe && probe.code === 0) {
      simBinCache.set(cacheKey, { value: c, expiresAt: Date.now() + SIM_BIN_TTL_MS });
      return c;
    }
  }
  simBinCache.set(cacheKey, { value: null, expiresAt: Date.now() + SIM_BIN_TTL_MS });
  return null;
}

async function findAdbBinary(): Promise<string | null> {
  const home = safeHomedir();
  const exe = detectPlatform() === "windows" ? ".exe" : "";
  const envHome = process.env?.ANDROID_HOME || process.env?.ANDROID_SDK_ROOT || "";
  return await resolveExecutable("adb", [
    envHome ? `${envHome}/platform-tools/adb${exe}` : "",
    home ? `${home}/Library/Android/sdk/platform-tools/adb${exe}` : "",
    home ? `${home}/Android/Sdk/platform-tools/adb${exe}` : "",
    home && detectPlatform() === "windows" ? `${home}\\AppData\\Local\\Android\\Sdk\\platform-tools\\adb.exe` : "",
    `/opt/homebrew/bin/adb`,
    `/usr/local/bin/adb`,
    `adb${exe}`,
  ]);
}

async function findEmulatorBinary(): Promise<string | null> {
  const home = safeHomedir();
  const exe = detectPlatform() === "windows" ? ".exe" : "";
  const envHome = process.env?.ANDROID_HOME || process.env?.ANDROID_SDK_ROOT || "";
  return await resolveExecutable("emulator", [
    envHome ? `${envHome}/emulator/emulator${exe}` : "",
    home ? `${home}/Library/Android/sdk/emulator/emulator${exe}` : "",
    home ? `${home}/Android/Sdk/emulator/emulator${exe}` : "",
    home && detectPlatform() === "windows" ? `${home}\\AppData\\Local\\Android\\Sdk\\emulator\\emulator.exe` : "",
    `emulator${exe}`,
  ]);
}

async function findIdbBinary(): Promise<string | null> {
  if (detectPlatform() !== "macos") return null;
  return await resolveExecutable("idb", [
    "/opt/homebrew/bin/idb",
    "/usr/local/bin/idb",
    `${safeHomedir()}/.local/bin/idb`,
  ]);
}

async function simTempDir(): Promise<string> {
  const sep = detectPlatform() === "windows" ? "\\" : "/";
  const base = process.dataDir
    ? `${process.dataDir}${sep}sim-tmp`
    : `${detectPlatform() === "windows" ? `${safeHomedir() || "C:\\Windows"}\\AppData\\Local\\Temp` : "/tmp"}${sep}stoa-sim`;
  await fs.mkdir(base, { recursive: true, mode: 0o700 });
  return base;
}

/** Discovers all available iOS Simulators (macOS) and Android Emulators/devices (cross-platform). */
export async function listSimulatorDevices(): Promise<SimDevice[]> {
  const devices: SimDevice[] = [];
  const platform = detectPlatform();

  if (platform === "macos") {
    const res = await runSim("/usr/bin/xcrun", ["simctl", "list", "devices", "available", "-j"], {
      timeoutMs: 6000,
    }).catch(() => null);
    if (res && res.code === 0 && res.stdout) {
      devices.push(...parseIosSimctlDevices(res.stdout));
    }
  }

  const adb = await findAdbBinary();
  if (adb) {
    const [devRes, emuBin] = await Promise.all([
      runSim(adb, ["devices", "-l"], { timeoutMs: 4000 }).catch(() => null),
      findEmulatorBinary(),
    ]);
    const avdRes = emuBin
      ? await runSim(emuBin, ["-list-avds"], { timeoutMs: 4000 }).catch(() => null)
      : null;
    devices.push(...parseAndroidAdbDevices(devRes?.stdout ?? "", avdRes?.stdout ?? ""));
  }

  batch(() => {
    simulatorDevices.set(devices);
    const cur = untracked(simulatorActiveDeviceId);
    if (!cur || !devices.some((d) => d.id === cur)) {
      const preferred = devices.find((d) => d.state === "booted") ?? devices[0] ?? null;
      simulatorActiveDeviceId.set(preferred?.id ?? null);
    }
  });
  return devices;
}

function pickDeviceFromList(list: SimDevice[], requestedId?: string): SimDevice | undefined {
  const query = requestedId?.trim();
  if (query && query !== "booted") {
    const lower = query.toLowerCase();
    return (
      list.find((d) => d.id === query) ??
      list.find((d) => d.name.toLowerCase() === lower) ??
      list.find((d) => d.name.toLowerCase().includes(lower))
    );
  }
  const active = untracked(simulatorActiveDeviceId);
  return (
    list.find((d) => d.state === "booted" && d.id === active) ??
    list.find((d) => d.state === "booted") ??
    list.find((d) => d.id === active) ??
    list[0]
  );
}

async function resolveTargetDevice(
  requestedId?: string,
  requireBooted = true,
  allowCached = false,
): Promise<SimDevice> {
  if (allowCached) {
    const cachedList = untracked(simulatorDevices);
    const cached = pickDeviceFromList(cachedList, requestedId);
    if (cached && (!requireBooted || cached.state === "booted")) {
      if (untracked(simulatorActiveDeviceId) !== cached.id) {
        simulatorActiveDeviceId.set(cached.id);
      }
      return cached;
    }
  }
  const list = await listSimulatorDevices();
  if (list.length === 0) {
    throw new Error(
      detectPlatform() === "macos"
        ? "No iOS Simulators or Android devices found. Install Xcode Command Line Tools or Android SDK."
        : "No Android Emulator or ADB device found. Install Android SDK platform-tools (`adb`).",
    );
  }
  const query = requestedId?.trim();
  const target = pickDeviceFromList(list, requestedId);
  if (!target) {
    throw new Error(`Simulator device "${query}" not found.`);
  }
  if (requireBooted && target.state !== "booted") {
    throw new Error(
      `Device "${target.name}" is currently shutdown. Boot it first with sim__boot_device.`,
    );
  }
  simulatorActiveDeviceId.set(target.id);
  return target;
}

/** Boots a simulator or Android AVD and brings the iOS Simulator window visible on macOS. */
export async function bootSimulatorDevice(deviceId?: string, signal?: AbortSignal): Promise<SimDevice> {
  if (signal?.aborted) throw new Error("Aborted");
  simulatorBusy.set(true);
  simulatorLastError.set(null);
  try {
    const target = await resolveTargetDevice(deviceId, false);
    if (signal?.aborted) throw new Error("Aborted");
    if (target.platform === "ios") {
      if (target.state !== "booted") {
        const boot = await runSim("/usr/bin/xcrun", ["simctl", "boot", target.id], { timeoutMs: 25_000 });
        if (boot.code !== 0 && !/Unable to boot device in current state: Booted/i.test(boot.stderr)) {
          throw new Error(boot.stderr.trim() || `xcrun simctl boot failed (${boot.code})`);
        }
      }
      if (signal?.aborted) throw new Error("Aborted");
      // Open Simulator.app so the user sees it live and macOS Accessibility / CGEvent can target it
      await run("/usr/bin/open", ["-a", "Simulator", "--args", "-CurrentDeviceUDID", target.id], {
        timeoutMs: 8000,
      }).catch(() => undefined);
      // Wait for SpringBoard readiness (stay under tool-loop 60s budget)
      await runSim("/usr/bin/xcrun", ["simctl", "bootstatus", target.id, "-b"], {
        timeoutMs: 32_000,
      }).catch(() => undefined);
      const refreshed = await listSimulatorDevices();
      const booted = refreshed.find((d) => d.id === target.id) ?? { ...target, state: "booted" as const };
      simulatorActiveDeviceId.set(booted.id);
      return booted;
    }

    // Android AVD boot
    if (target.state === "booted") return target;
    const emuBin = await findEmulatorBinary();
    const adb = await findAdbBinary();
    if (!emuBin || !adb || !target.avdName) {
      throw new Error("Android `emulator` binary or AVD name not available.");
    }
    const preBootAndroidIds = new Set(
      untracked(simulatorDevices)
        .filter((d) => d.platform === "android" && d.state === "booted")
        .map((d) => d.id),
    );
    let emuExited = false;
    let emuStderr = "";
    const child = spawnSim(emuBin, ["-avd", target.avdName, "-no-snapshot-save"], { lines: true });
    child.on("stdout", () => {});
    child.on("stderr", (chunk) => {
      emuStderr = `${emuStderr}${String(chunk)}`.slice(-300);
    });
    child.on("exit", () => {
      emuExited = true;
    });
    const killEmu = () => {
      if (!emuExited) {
        try { child.kill(); } catch {}
      }
    };
    const deadline = Date.now() + 45_000;
    try {
      while (Date.now() < deadline) {
        if (signal?.aborted) {
          killEmu();
          throw new Error("Aborted");
        }
        if (emuExited) {
          throw new Error(emuStderr.trim() || `Android emulator "${target.name}" exited during boot.`);
        }
        await new Promise((r) => setTimeout(r, 1500));
        const refreshed = await listSimulatorDevices();
        const candidate =
          refreshed.find(
            (d) => d.platform === "android" && d.state === "booted" && !preBootAndroidIds.has(d.id),
          ) ??
          refreshed.find(
            (d) =>
              d.platform === "android" &&
              d.state === "booted" &&
              d.name.toLowerCase() === target.name.toLowerCase(),
          );
        if (candidate) {
          const ready = await runSim(
            adb,
            ["-s", candidate.id, "shell", "getprop", "sys.boot_completed"],
            { timeoutMs: 3000 },
          ).catch(() => null);
          if (ready && ready.code === 0 && ready.stdout.trim() === "1") {
            simulatorActiveDeviceId.set(candidate.id);
            return candidate;
          }
        }
      }
      killEmu();
      throw new Error(`Timed out waiting for Android emulator "${target.name}" to boot.`);
    } catch (bootErr) {
      if (signal?.aborted) killEmu();
      throw bootErr;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    simulatorLastError.set(msg);
    throw err;
  } finally {
    simulatorBusy.set(false);
  }
}

let captureSeq = 0;

/** Captures a compressed screenshot (max 960px JPEG) and updates live WYSIWYG state. */
export async function captureSimulatorScreenshot(
  deviceId?: string,
  opts?: { background?: boolean },
): Promise<SimFrame> {
  const mySeq = ++captureSeq;
  let target: SimDevice;
  if (opts?.background && deviceId) {
    const existing = untracked(simulatorDevices).find((d) => d.id === deviceId && d.state === "booted");
    target = existing ?? (await resolveTargetDevice(deviceId, true, true));
  } else {
    target = await resolveTargetDevice(deviceId, true, true);
  }
  const dir = await simTempDir();
  const stamp = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const rawPng = `${dir}/sim-${stamp}.png`;
  const outJpg = `${dir}/sim-${stamp}.jpg`;
  let androidAdb: string | null = null;
  let androidRemoteTmp: string | null = null;
  try {
    if (target.platform === "ios") {
      const cap = await runSim(
        "/usr/bin/xcrun",
        ["simctl", "io", target.id, "screenshot", "--type=png", rawPng],
        { timeoutMs: 10_000 },
      );
      if (cap.code !== 0) {
        throw new Error(cap.stderr.trim() || `simctl screenshot failed (${cap.code})`);
      }
    } else {
      const adb = await findAdbBinary();
      if (!adb) throw new Error("`adb` binary not found.");
      androidAdb = adb;
      androidRemoteTmp = `/data/local/tmp/stoa_cap_${stamp}.png`;
      const cap = await runSim(adb, ["-s", target.id, "shell", "screencap", "-p", androidRemoteTmp], {
        timeoutMs: 10_000,
      });
      if (cap.code !== 0) throw new Error(cap.stderr.trim() || "adb screencap failed");
      const pull = await runSim(adb, ["-s", target.id, "pull", androidRemoteTmp, rawPng], { timeoutMs: 10_000 });
      if (pull.code !== 0) throw new Error(pull.stderr.trim() || "adb pull screenshot failed");
    }

    // Measure native device pixels BEFORE downscaling so Android taps land at exact native coords
    const rawBytes = await fs.readFile(rawPng);
    const nativeDims = readImageDimensions(rawBytes);

    let bytes: Uint8Array = rawBytes;
    let mime = "image/png";
    if (detectPlatform() === "macos") {
      const sips = await runSim(
        "/usr/bin/sips",
        ["-Z", "960", "-s", "format", "jpeg", "-s", "formatOptions", "74", rawPng, "--out", outJpg],
        { timeoutMs: 5000 },
      ).catch(() => null);
      if (sips && sips.code === 0 && (await fs.exists(outJpg).catch(() => false))) {
        bytes = await fs.readFile(outJpg);
        mime = "image/jpeg";
      }
    } else {
      // Cross-platform resize/JPEG fallback via ffmpeg (already in nsh.json) to avoid 4MB+ raw PNG bloat
      const ffmpegBin = detectPlatform() === "windows" ? "ffmpeg.exe" : "ffmpeg";
      const ff = await runSim(
        ffmpegBin,
        [
          "-y",
          "-loglevel",
          "error",
          "-i",
          rawPng,
          "-vf",
          "scale='min(960,iw)':'min(960,ih)':force_original_aspect_ratio=decrease",
          "-q:v",
          "6",
          outJpg,
        ],
        { timeoutMs: 5000 },
      ).catch(() => null);
      if (ff && ff.code === 0 && (await fs.exists(outJpg).catch(() => false))) {
        bytes = await fs.readFile(outJpg);
        mime = "image/jpeg";
      }
    }

    const dims = readImageDimensions(bytes);
    const frame: SimFrame = {
      deviceId: target.id,
      deviceName: target.name,
      platform: target.platform,
      dataUrl: makeDataUrl(bytes, mime),
      width: dims.width,
      height: dims.height,
      nativeWidth: nativeDims.width > 0 ? nativeDims.width : dims.width,
      nativeHeight: nativeDims.height > 0 ? nativeDims.height : dims.height,
      ts: Date.now(),
    };
    const activeId = untracked(simulatorActiveDeviceId);
    if (mySeq === captureSeq && (!opts?.background || !activeId || activeId === target.id)) {
      simulatorFrame.set(frame);
      simulatorLastError.set(null);
    }
    return frame;
  } finally {
    if (androidAdb && androidRemoteTmp) {
      void runSim(androidAdb, ["-s", target.id, "shell", "rm", "-f", androidRemoteTmp], { timeoutMs: 3000 }).catch(
        () => undefined,
      );
    }
    await fs.unlink(rawPng).catch(() => undefined);
    await fs.unlink(outJpg).catch(() => undefined);
  }
}

/** Shared JXA snippet that picks the Simulator window matching `deviceName`, raises it, and resolves screen bounds. */
function buildMacIosWindowHelperJxa(deviceName: string, requireFrontmost = false): string {
  const safeName = JSON.stringify(deviceName.toLowerCase());
  return `
const se = Application("System Events");
const proc = se.processes.byName("Simulator");
if (!proc.exists()) throw new Error("Simulator.app is not running");
${
  requireFrontmost
    ? `for (let w = 0; w < 10 && !proc.frontmost(); w++) { delay(0.05); }
if (!proc.frontmost()) throw new Error("Simulator.app did not become frontmost; refusing to send HID input");`
    : ""
}
const wins = proc.windows();
if (!wins || wins.length === 0) throw new Error("No Simulator window open");
const wantName = ${safeName};
let win = wantName ? null : wins[0];
if (wantName) {
  for (let i = 0; i < wins.length; i++) {
    let wt = "";
    try { wt = String(wins[i].title() || wins[i].name() || "").toLowerCase(); } catch (e) {}
    if (wt.includes(wantName)) { win = wins[i]; break; }
  }
  if (!win && wins.length === 1) win = wins[0];
}
if (!win) throw new Error("No Simulator window matches device: " + wantName);
${requireFrontmost ? `try { win.actions.byName("AXRaise").perform(); delay(0.04); } catch (e) {}` : ""}
const wPos = win.position();
const wSize = win.size();
let content = { x: wPos[0], y: wPos[1] + 28, w: wSize[0], h: Math.max(100, wSize[1] - 28) };
try {
  const groups = win.groups();
  for (let i = 0; i < groups.length; i++) {
    const pos = groups[i].position();
    const sz = groups[i].size();
    if (sz[0] >= wSize[0] * 0.65 && sz[1] >= wSize[1] * 0.65 && pos[1] >= wPos[1] + 20) {
      content = { x: pos[0], y: pos[1], w: sz[0], h: sz[1] };
      break;
    }
  }
} catch (e) {}
`;
}

/** Runs JXA inside `osascript` to inspect Simulator.app window content bounds and UI hierarchy. */
function buildMacIosDescribeJxa(deviceName: string): string {
  return `
try {
  ${buildMacIosWindowHelperJxa(deviceName)}
  const items = [];
  const seen = new Set();
  const all = win.entireContents();
  for (let i = 0; i < all.length && items.length < 80; i++) {
    const el = all[i];
    let role = "", title = "", desc = "", val = "";
    try { role = String(el.role() || ""); } catch (e) {}
    try { title = String(el.title() || ""); } catch (e) {}
    try { desc = String(el.description() || ""); } catch (e) {}
    try { const v = el.value(); if (typeof v === "string" || typeof v === "number") val = String(v); } catch (e) {}
    let pos, sz;
    try { pos = el.position(); sz = el.size(); } catch (e) { continue; }
    if (!pos || !sz || sz[0] <= 2 || sz[1] <= 2) continue;
    const label = (title || desc || val).trim();
    if (!label) continue;
    if (!/Button|TextField|TextArea|StaticText|Link|Cell|Switch|CheckBox|Tab|Slider|Image|PopUp/i.test(role)) continue;
    const cx = pos[0] + sz[0] / 2;
    const cy = pos[1] + sz[1] / 2;
    const key = role + "|" + label + "|" + Math.round(cx / 8) + "|" + Math.round(cy / 8);
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ role: role.replace(/^AX/, ""), label: label.slice(0, 80), cx, cy, w: sz[0], h: sz[1] });
  }
  const elements = items
    .filter((it) => it.cx >= content.x && it.cx <= content.x + content.w && it.cy >= content.y && it.cy <= content.y + content.h)
    .map((it, idx) => ({
      id: "ios_" + (idx + 1),
      role: it.role,
      label: it.label,
      nx: Math.round(((it.cx - content.x) / content.w) * 1000) / 1000,
      ny: Math.round(((it.cy - content.y) / content.h) * 1000) / 1000,
      nw: Math.round((it.w / content.w) * 1000) / 1000,
      nh: Math.round((it.h / content.h) * 1000) / 1000,
    }));
  JSON.stringify({ content, elements });
} catch (err) {
  JSON.stringify({ error: String(err && err.message ? err.message : err) + " (grant Accessibility permission to Stoa in macOS System Settings)" });
}
`;
}

/** JXA + CoreGraphics CGEvent pointer driver targeting Simulator.app's content bounds. */
function buildMacIosPointerJxa(
  action: "tap" | "double_tap" | "long_press" | "swipe",
  nx: number,
  ny: number,
  nx2 = nx,
  ny2 = ny,
  deviceName = "",
): string {
  const safeAction = JSON.stringify(action);
  return `
ObjC.import("CoreGraphics");
const sim = Application("Simulator");
sim.activate();
delay(0.08);
${buildMacIosWindowHelperJxa(deviceName, true)}
const x1 = content.x + ${nx} * content.w;
const y1 = content.y + ${ny} * content.h;
const x2 = content.x + ${nx2} * content.w;
const y2 = content.y + ${ny2} * content.h;
function postMouse(type, x, y, clickCount) {
  const pt = $.CGPointMake(x, y);
  const ev = $.CGEventCreateMouseEvent($(), type, pt, $.kCGMouseButtonLeft);
  if (clickCount > 1) $.CGEventSetIntegerValueField(ev, $.kCGMouseEventClickState, clickCount);
  $.CGEventPost($.kCGHIDEventTap, ev);
}
const act = ${safeAction};
if (act === "tap") {
  postMouse($.kCGEventMouseMoved, x1, y1, 1);
  delay(0.02);
  postMouse($.kCGEventLeftMouseDown, x1, y1, 1);
  delay(0.04);
  postMouse($.kCGEventLeftMouseUp, x1, y1, 1);
} else if (act === "double_tap") {
  postMouse($.kCGEventLeftMouseDown, x1, y1, 1);
  postMouse($.kCGEventLeftMouseUp, x1, y1, 1);
  delay(0.05);
  postMouse($.kCGEventLeftMouseDown, x1, y1, 2);
  postMouse($.kCGEventLeftMouseUp, x1, y1, 2);
} else if (act === "long_press") {
  postMouse($.kCGEventLeftMouseDown, x1, y1, 1);
  delay(0.65);
  postMouse($.kCGEventLeftMouseUp, x1, y1, 1);
} else if (act === "swipe") {
  postMouse($.kCGEventMouseMoved, x1, y1, 1);
  delay(0.02);
  postMouse($.kCGEventLeftMouseDown, x1, y1, 1);
  const steps = 10;
  for (let s = 1; s <= steps; s++) {
    const t = s / steps;
    postMouse($.kCGEventLeftMouseDragged, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t, 1);
    delay(0.02);
  }
  postMouse($.kCGEventLeftMouseUp, x2, y2, 1);
}
JSON.stringify({ ok: true, x1: Math.round(x1), y1: Math.round(y1) });
`;
}

/** Extracts structured accessible UI elements for the active iOS Simulator or Android device. */
export async function describeSimulatorUi(deviceId?: string): Promise<{ device: SimDevice; elements: SimUiElement[] }> {
  const target = await resolveTargetDevice(deviceId, true, true);
  if (target.platform === "android") {
    const adb = await findAdbBinary();
    if (!adb) throw new Error("`adb` binary not found.");
    const res = await runSim(adb, ["-s", target.id, "exec-out", "uiautomator", "dump", "/dev/tty"], {
      timeoutMs: 8000,
    });
    if (res.code !== 0) throw new Error(res.stderr.trim() || `adb uiautomator dump failed (${res.code})`);
    const xmlStart = res.stdout.indexOf("<?xml");
    const xml = xmlStart >= 0 ? res.stdout.slice(xmlStart) : res.stdout;
    const frame = untracked(simulatorFrame);
    const elements = parseAndroidUiXml(
      xml,
      frame?.nativeWidth ?? frame?.width ?? 1080,
      frame?.nativeHeight ?? frame?.height ?? 2400,
    );
    return { device: target, elements };
  }

  // iOS: prefer `idb ui describe-all` when installed (background, exact iOS AX tree)
  const idb = await findIdbBinary();
  if (idb) {
    const res = await runSim(idb, ["ui", "describe-all", "--udid", target.id, "--json"], {
      timeoutMs: 6000,
    }).catch(() => null);
    if (res && res.code === 0 && res.stdout.trim()) {
      try {
        const nodes = JSON.parse(res.stdout) as Array<{
          AXLabel?: string;
          title?: string;
          AXValue?: string;
          type?: string;
          role?: string;
          frame?: { x: number; y: number; width: number; height: number };
          enabled?: boolean;
        }>;
        const root = nodes.find((n) => n.frame && n.frame.width > 200 && n.frame.height > 200);
        const sw = root?.frame?.width ?? 393;
        const sh = root?.frame?.height ?? 852;
        const elements: SimUiElement[] = [];
        for (const n of nodes) {
          if (elements.length >= 80) break;
          const label = String(n.AXLabel ?? n.title ?? n.AXValue ?? "").trim();
          const f = n.frame;
          if (!label || !f || f.width <= 2 || f.height <= 2) continue;
          elements.push({
            id: `idb_${elements.length + 1}`,
            role: String(n.type ?? n.role ?? "Element"),
            label: label.slice(0, 80),
            nx: Math.round(((f.x + f.width / 2) / sw) * 1000) / 1000,
            ny: Math.round(((f.y + f.height / 2) / sh) * 1000) / 1000,
            nw: Math.round((f.width / sw) * 1000) / 1000,
            nh: Math.round((f.height / sh) * 1000) / 1000,
            enabled: n.enabled !== false,
          });
        }
        return { device: target, elements };
      } catch {
        // Fall through to native macOS JXA Accessibility probe
      }
    }
  }

  // Zero-dependency macOS native JXA Accessibility probe against Simulator.app
  const jxa = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", buildMacIosDescribeJxa(target.name)], {
    timeoutMs: 6000,
  });
  if (jxa.code !== 0) {
    throw new Error(jxa.stderr.trim() || "Failed to inspect Simulator.app accessibility tree");
  }
  const parsed = JSON.parse(jxa.stdout.trim() || "{}") as {
    error?: string;
    elements?: SimUiElement[];
  };
  if (parsed.error) throw new Error(parsed.error);
  return { device: target, elements: parsed.elements ?? [] };
}

/** Taps the simulator by semantic label/id OR normalized/pixel coordinates. */
export async function tapSimulator(opts: {
  deviceId?: string;
  target?: string;
  x?: number;
  y?: number;
  kind?: "tap" | "double_tap" | "long_press";
  source?: "ai" | "user";
}): Promise<{ device: SimDevice; nx: number; ny: number; matchedLabel?: string }> {
  const device = await resolveTargetDevice(opts.deviceId, true, true);
  const kind = opts.kind ?? "tap";
  let nx = opts.x;
  let ny = opts.y;
  let matchedLabel: string | undefined;

  if (opts.target?.trim()) {
    const q = opts.target.trim().toLowerCase();
    const { elements } = await describeSimulatorUi(device.id);
    const hit =
      elements.find((e) => e.label.toLowerCase() === q) ??
      elements.find((e) => e.label.toLowerCase().includes(q)) ??
      elements.find((e) => e.id.toLowerCase() === q);
    if (!hit) {
      throw new Error(`UI element "${opts.target}" not found. Call sim__describe_ui or sim__screenshot first.`);
    }
    nx = hit.nx;
    ny = hit.ny;
    matchedLabel = hit.label;
  }

  if (typeof nx !== "number" || typeof ny !== "number" || !Number.isFinite(nx) || !Number.isFinite(ny)) {
    throw new Error("Provide either `target` label or numeric `x` and `y` coordinates.");
  }

  const curFrame = untracked(simulatorFrame);
  const dims = curFrame?.deviceId === device.id ? curFrame : await captureSimulatorScreenshot(device.id);
  const pt = scalePreviewPointToNative(
    nx,
    ny,
    dims.width,
    dims.height,
    dims.nativeWidth ?? dims.width,
    dims.nativeHeight ?? dims.height,
  );

  if (device.platform === "android") {
    const adb = await findAdbBinary();
    if (!adb) throw new Error("`adb` binary not found.");
    const runAdb = async (args: string[], timeoutMs = 4000) => {
      const res = await runSim(adb, ["-s", device.id, ...args], { timeoutMs });
      if (res.code !== 0) throw new Error(res.stderr.trim() || `adb ${args.join(" ")} failed (${res.code})`);
    };
    if (kind === "long_press") {
      await runAdb(["shell", "input", "swipe", String(pt.px), String(pt.py), String(pt.px), String(pt.py), "650"], 5000);
    } else if (kind === "double_tap") {
      await runAdb(["shell", "input", "tap", String(pt.px), String(pt.py)]);
      await new Promise((r) => setTimeout(r, 60));
      await runAdb(["shell", "input", "tap", String(pt.px), String(pt.py)]);
    } else {
      await runAdb(["shell", "input", "tap", String(pt.px), String(pt.py)]);
    }
  } else {
    // Use JXA CGEvent targeting the exact Simulator.app window content bounds (accurate on all iPhones, iPads & orientations)
    const jxa = await run(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", buildMacIosPointerJxa(kind, pt.nx, pt.ny, pt.nx, pt.ny, device.name)],
      { timeoutMs: 6000 },
    );
    if (jxa.code !== 0) {
      throw new Error(jxa.stderr.trim() || "iOS Simulator tap failed (grant Accessibility permission in macOS System Settings)");
    }
  }

  recordActionOverlay({
    kind: "tap",
    source: opts.source ?? "ai",
    nx: pt.nx,
    ny: pt.ny,
    label: matchedLabel ?? (kind === "tap" ? "Tap" : kind),
  });
  return { device, nx: pt.nx, ny: pt.ny, matchedLabel };
}

/** Swipes / scrolls the simulator screen by direction or start/end coordinates. */
export async function swipeSimulator(opts: {
  deviceId?: string;
  direction?: "up" | "down" | "left" | "right";
  x1?: number;
  y1?: number;
  x2?: number;
  y2?: number;
  source?: "ai" | "user";
}): Promise<SimDevice> {
  const device = await resolveTargetDevice(opts.deviceId, true, true);
  let x1 = opts.x1 ?? 0.5;
  let y1 = opts.y1 ?? 0.72;
  let x2 = opts.x2 ?? 0.5;
  let y2 = opts.y2 ?? 0.28;
  if (opts.direction === "up") {
    x1 = 0.5; y1 = 0.72; x2 = 0.5; y2 = 0.25;
  } else if (opts.direction === "down") {
    x1 = 0.5; y1 = 0.28; x2 = 0.5; y2 = 0.75;
  } else if (opts.direction === "left") {
    x1 = 0.82; y1 = 0.5; x2 = 0.18; y2 = 0.5;
  } else if (opts.direction === "right") {
    x1 = 0.18; y1 = 0.5; x2 = 0.82; y2 = 0.5;
  }
  const curFrame = untracked(simulatorFrame);
  const dims = curFrame?.deviceId === device.id ? curFrame : await captureSimulatorScreenshot(device.id);
  const targetW = dims.nativeWidth ?? dims.width;
  const targetH = dims.nativeHeight ?? dims.height;
  const p1 = scalePreviewPointToNative(x1, y1, dims.width, dims.height, targetW, targetH);
  const p2 = scalePreviewPointToNative(x2, y2, dims.width, dims.height, targetW, targetH);

  if (device.platform === "android") {
    const adb = await findAdbBinary();
    if (!adb) throw new Error("`adb` binary not found.");
    const res = await runSim(
      adb,
      ["-s", device.id, "shell", "input", "swipe", String(p1.px), String(p1.py), String(p2.px), String(p2.py), "260"],
      { timeoutMs: 5000 },
    );
    if (res.code !== 0) throw new Error(res.stderr.trim() || `adb swipe failed (${res.code})`);
  } else {
    const jxa = await run(
      "/usr/bin/osascript",
      ["-l", "JavaScript", "-e", buildMacIosPointerJxa("swipe", p1.nx, p1.ny, p2.nx, p2.ny, device.name)],
      { timeoutMs: 6000 },
    );
    if (jxa.code !== 0) {
      throw new Error(jxa.stderr.trim() || "iOS Simulator swipe failed");
    }
  }

  recordActionOverlay({
    kind: "swipe",
    source: opts.source ?? "ai",
    nx: p1.nx,
    ny: p1.ny,
    nx2: p2.nx,
    ny2: p2.ny,
    label: opts.direction ? `Swipe ${opts.direction}` : "Swipe",
  });
  return device;
}

/** Types Unicode text (including Chinese & emoji) into the focused simulator input. */
export async function typeIntoSimulator(opts: {
  deviceId?: string;
  text: string;
  submit?: boolean;
  source?: "ai" | "user";
}): Promise<SimDevice> {
  const device = await resolveTargetDevice(opts.deviceId, true, true);
  const text = opts.text;
  if (!text) return device;

  if (device.platform === "android") {
    const adb = await findAdbBinary();
    if (!adb) throw new Error("`adb` binary not found.");
    const lines = text.replaceAll("\0", "").split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      const seg = lines[i];
      if (seg.length > 0) {
        const escaped = seg.replace(/ /g, "%s").replace(/([&|;<>()$`\\"'*?[\]#~=%!{}])/g, "\\$1");
        const r1 = await runSim(adb, ["-s", device.id, "shell", "input", "text", posixSingleQuote(escaped)], {
          timeoutMs: 6000,
        });
        if (r1.code !== 0) throw new Error(r1.stderr.trim() || `adb input text failed (${r1.code})`);
      }
      if (i < lines.length - 1) {
        const rNl = await runSim(adb, ["-s", device.id, "shell", "input", "keyevent", "66"], { timeoutMs: 4000 });
        if (rNl.code !== 0) throw new Error(rNl.stderr.trim() || `adb newline failed (${rNl.code})`);
      }
    }
    if (opts.submit) {
      const r2 = await runSim(adb, ["-s", device.id, "shell", "input", "keyevent", "66"], { timeoutMs: 4000 });
      if (r2.code !== 0) throw new Error(r2.stderr.trim() || `adb enter failed (${r2.code})`);
    }
  } else {
    // Copy UTF-8 directly into the iOS Simulator pasteboard via `xcrun simctl pbcopy` + Cmd+V
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const child = spawnSim("/usr/bin/xcrun", ["simctl", "pbcopy", device.id], { stdin: "pipe", timeoutMs: 5000 });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill(); } catch {}
        reject(new Error("simctl pbcopy timed out"));
      }, 5000);
      child.on("exit", (info) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if ((info.code ?? 0) === 0) resolve();
        else reject(new Error(`simctl pbcopy failed (${info.code})`));
      });
      child.write(text);
      child.end();
    });
    const pasteJxa = `
const sim = Application("Simulator");
sim.activate();
delay(0.08);
${buildMacIosWindowHelperJxa(device.name, true)}
se.keystroke("v", { using: "command down" });
${opts.submit ? "delay(0.08); se.keyCode(36);" : ""}
`;
    const res = await run("/usr/bin/osascript", ["-l", "JavaScript", "-e", pasteJxa], { timeoutMs: 5000 });
    if (res.code !== 0) {
      throw new Error(res.stderr.trim() || "Failed to paste text into iOS Simulator");
    }
  }

  recordActionOverlay({
    kind: "type",
    source: opts.source ?? "ai",
    label: `Type "${text.slice(0, 24)}"`,
  });
  return device;
}

/** Sends a hardware/system button or appearance toggle to the simulator. */
export async function pressSimulatorButton(opts: {
  deviceId?: string;
  button: "home" | "back" | "lock" | "enter" | "appearance_dark" | "appearance_light";
  source?: "ai" | "user";
}): Promise<SimDevice> {
  const device = await resolveTargetDevice(opts.deviceId, true, true);
  if (opts.button === "appearance_dark" || opts.button === "appearance_light") {
    const mode = opts.button === "appearance_dark" ? "dark" : "light";
    if (device.platform === "ios") {
      const r = await runSim("/usr/bin/xcrun", ["simctl", "ui", device.id, "appearance", mode], { timeoutMs: 5000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || `simctl appearance failed (${r.code})`);
    } else {
      const adb = await findAdbBinary();
      if (adb) {
        const r = await runSim(adb, ["-s", device.id, "shell", "cmd", "uimode", "night", mode === "dark" ? "yes" : "no"], { timeoutMs: 5000 });
        if (r.code !== 0) throw new Error(r.stderr.trim() || `adb uimode failed (${r.code})`);
      }
    }
  } else if (device.platform === "android") {
    const adb = await findAdbBinary();
    if (!adb) throw new Error("`adb` binary not found.");
    const codes: Record<string, string> = { home: "3", back: "4", lock: "26", enter: "66" };
    const r = await runSim(adb, ["-s", device.id, "shell", "input", "keyevent", codes[opts.button] ?? "3"], { timeoutMs: 4000 });
    if (r.code !== 0) throw new Error(r.stderr.trim() || `adb keyevent failed (${r.code})`);
  } else {
    if (opts.button === "back") {
      await swipeSimulator({ deviceId: device.id, x1: 0.03, y1: 0.5, x2: 0.65, y2: 0.5, source: opts.source });
      return device;
    }
    const keyJxa =
      opts.button === "home"
        ? 'se.keystroke("h", { using: ["command down", "shift down"] });'
        : opts.button === "lock"
          ? 'se.keystroke("l", { using: "command down" });'
          : "se.keyCode(36);";
    const r = await run(
      "/usr/bin/osascript",
      [
        "-l",
        "JavaScript",
        "-e",
        `Application("Simulator").activate(); delay(0.08); ${buildMacIosWindowHelperJxa(device.name, true)} ${keyJxa}`,
      ],
      { timeoutMs: 5000 },
    );
    if (r.code !== 0) throw new Error(r.stderr.trim() || `iOS button ${opts.button} failed`);
  }
  recordActionOverlay({
    kind: "key",
    source: opts.source ?? "ai",
    label: opts.button,
  });
  return device;
}

/** Installs an app bundle/APK, launches a bundle ID/package, or opens a deep link / URL. */
export async function launchOnSimulator(opts: {
  deviceId?: string;
  appPath?: string;
  bundleId?: string;
  url?: string;
  source?: "ai" | "user";
}): Promise<string> {
  const device = await resolveTargetDevice(opts.deviceId, true, true);
  const actions: string[] = [];

  const cleanAppPath = opts.appPath?.trim() ? validateSimAppPath(opts.appPath) : "";
  const cleanBundleId = opts.bundleId?.trim() ? validateSimBundleId(opts.bundleId) : "";
  const cleanUrl = opts.url?.trim() ? validateSimUrl(opts.url) : "";

  if (device.platform === "ios") {
    if (cleanAppPath) {
      const r = await runSim("/usr/bin/xcrun", ["simctl", "install", device.id, cleanAppPath], { timeoutMs: 30_000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "simctl install failed");
      actions.push(`installed ${cleanAppPath}`);
    }
    if (cleanBundleId) {
      const r = await runSim("/usr/bin/xcrun", ["simctl", "launch", device.id, cleanBundleId], { timeoutMs: 15_000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "simctl launch failed");
      actions.push(`launched ${cleanBundleId}`);
    }
    if (cleanUrl) {
      const r = await runSim("/usr/bin/xcrun", ["simctl", "openurl", device.id, cleanUrl], { timeoutMs: 10_000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "simctl openurl failed");
      actions.push(`opened ${cleanUrl}`);
    }
  } else {
    const adb = await findAdbBinary();
    if (!adb) throw new Error("`adb` binary not found.");
    if (cleanAppPath) {
      const r = await runSim(adb, ["-s", device.id, "install", "-r", cleanAppPath], { timeoutMs: 45_000 });
      if (r.code !== 0) throw new Error(r.stderr.trim() || "adb install failed");
      actions.push(`installed ${cleanAppPath}`);
    }
    if (cleanBundleId) {
      const r = await runSim(
        adb,
        ["-s", device.id, "shell", "monkey", "-p", posixSingleQuote(cleanBundleId), "-c", "android.intent.category.LAUNCHER", "1"],
        { timeoutMs: 10_000 },
      );
      if (r.code !== 0) throw new Error(r.stderr.trim() || "adb launch failed");
      actions.push(`launched ${cleanBundleId}`);
    }
    if (cleanUrl) {
      const r = await runSim(
        adb,
        ["-s", device.id, "shell", "am", "start", "-a", "android.intent.action.VIEW", "-d", posixSingleQuote(cleanUrl)],
        { timeoutMs: 10_000 },
      );
      if (r.code !== 0) throw new Error(r.stderr.trim() || "adb openurl failed");
      actions.push(`opened ${cleanUrl}`);
    }
  }

  if (actions.length === 0) {
    throw new Error("Provide at least one of `appPath`, `bundleId`, or `url`.");
  }
  recordActionOverlay({
    kind: "launch",
    source: opts.source ?? "ai",
    label: opts.bundleId || opts.url || "Launch app",
  });
  return `${device.name}: ${actions.join(", ")}.`;
}

export const SIMULATOR_OPENAI_TOOLS: OpenAIToolDef[] = [
  {
    type: "function",
    function: {
      name: "sim__list_devices",
      description: "List available local iOS Simulators (macOS) and Android Emulators/ADB devices with boot state.",
      parameters: { type: "object", properties: {}, additionalProperties: false },
    },
  },
  {
    type: "function",
    function: {
      name: "sim__boot_device",
      description: "Boot an iOS Simulator or Android Emulator and bring its window live so it can be verified visually.",
      parameters: {
        type: "object",
        properties: {
          deviceId: { type: "string", description: "Optional device UDID, serial, or partial name (defaults to best available iPhone/Android)." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sim__launch_app",
      description: "Install an .app/.apk, launch an installed app by bundleId/package, or open a deep link / webpage URL on the booted simulator.",
      parameters: {
        type: "object",
        properties: {
          deviceId: { type: "string", description: "Optional device ID (defaults to booted simulator)." },
          appPath: { type: "string", description: "Optional local path to an .app bundle or .apk to install." },
          bundleId: { type: "string", description: "Optional iOS bundle ID (e.g. com.apple.Preferences) or Android package name." },
          url: { type: "string", description: "Optional URL or custom deep link to open on the simulator." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sim__describe_ui",
      description: "Inspect the simulator's current accessibility UI tree (fast, low-token). Prefer this before sim__screenshot when locating buttons or text fields.",
      parameters: {
        type: "object",
        properties: {
          deviceId: { type: "string", description: "Optional device ID (defaults to booted simulator)." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sim__screenshot",
      description: "Capture a live screenshot of the booted simulator and return it visually to verify layout, styling, or state. Also updates the desktop Simulator preview pane.",
      parameters: {
        type: "object",
        properties: {
          deviceId: { type: "string", description: "Optional device ID (defaults to booted simulator)." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sim__tap",
      description: "Tap on the booted simulator by UI element label (`target`) OR normalized coordinates (`x`, `y` in 0..1). Supports single tap, double_tap, and long_press.",
      parameters: {
        type: "object",
        properties: {
          deviceId: { type: "string", description: "Optional device ID." },
          target: { type: "string", description: "Semantic element label/title from sim__describe_ui (preferred over raw coordinates)." },
          x: { type: "number", description: "Horizontal coordinate (0..1 normalized, or pixels)." },
          y: { type: "number", description: "Vertical coordinate (0..1 normalized, or pixels)." },
          kind: { type: "string", enum: ["tap", "double_tap", "long_press"], description: "Tap gesture type (default: tap)." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sim__swipe",
      description: "Scroll or swipe the simulator screen by direction (`up`, `down`, `left`, `right`) or explicit normalized coordinates.",
      parameters: {
        type: "object",
        properties: {
          deviceId: { type: "string", description: "Optional device ID." },
          direction: { type: "string", enum: ["up", "down", "left", "right"], description: "Swipe direction (e.g. 'up' scrolls page down)." },
          x1: { type: "number" },
          y1: { type: "number" },
          x2: { type: "number" },
          y2: { type: "number" },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sim__type_text",
      description: "Type text (supports English, Chinese, and Unicode) into the focused input field on the simulator.",
      parameters: {
        type: "object",
        properties: {
          deviceId: { type: "string", description: "Optional device ID." },
          text: { type: "string", description: "Text to type." },
          submit: { type: "boolean", description: "Press Return/Enter after typing." },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "sim__press_button",
      description: "Press a system button (`home`, `back`, `lock`, `enter`) or switch simulator appearance (`appearance_dark`, `appearance_light`).",
      parameters: {
        type: "object",
        properties: {
          deviceId: { type: "string", description: "Optional device ID." },
          button: {
            type: "string",
            enum: ["home", "back", "lock", "enter", "appearance_dark", "appearance_light"],
          },
        },
        required: ["button"],
        additionalProperties: false,
      },
    },
  },
];

/** Executes any `sim__*` tool call from the agent loop and updates the WYSIWYG Simulator preview. */
export async function callSimulatorTool(
  toolName: string,
  rawArgs: string,
  signal?: AbortSignal,
): Promise<string> {
  if (signal?.aborted) return "[Aborted]";
  if (!toolName.startsWith("sim__")) return `Error: unknown simulator tool ${toolName}`;
  let args: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(rawArgs || "{}") as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      args = parsed as Record<string, unknown>;
    }
  } catch {
    return `Error: invalid JSON arguments for ${toolName}`;
  }

  const deviceId = typeof args.deviceId === "string" ? args.deviceId : undefined;
  if (toolName !== "sim__list_devices") {
    activityListener?.();
  }

  try {
    switch (toolName) {
      case "sim__list_devices": {
        const list = await listSimulatorDevices();
        if (list.length === 0) {
          return "No local iOS Simulators or Android devices detected.";
        }
        if (list.some((d) => d.state === "booted")) {
          activityListener?.();
        }
        return list
          .slice(0, 20)
          .map((d) => `- [${d.platform.toUpperCase()}] ${d.name} (${d.runtime}) · ${d.state} · id=${d.id}`)
          .join("\n");
      }
      case "sim__boot_device": {
        const dev = await bootSimulatorDevice(deviceId, signal);
        const frame = signal?.aborted ? null : await captureSimulatorScreenshot(dev.id).catch(() => null);
        const msg = `Booted ${dev.name} (${dev.platform.toUpperCase()}, ${dev.runtime}, id=${dev.id}).`;
        return frame ? encodeToolMediaResult(msg, [frame.dataUrl]) : msg;
      }
      case "sim__launch_app": {
        const summary = await launchOnSimulator({
          deviceId,
          appPath: typeof args.appPath === "string" ? args.appPath : undefined,
          bundleId: typeof args.bundleId === "string" ? args.bundleId : undefined,
          url: typeof args.url === "string" ? args.url : undefined,
          source: "ai",
        });
        await new Promise((r) => setTimeout(r, 450));
        const frame = await captureSimulatorScreenshot(deviceId).catch(() => null);
        return frame ? encodeToolMediaResult(summary, [frame.dataUrl]) : summary;
      }
      case "sim__describe_ui": {
        const { device, elements } = await describeSimulatorUi(deviceId);
        return formatUiElementsForLlm(elements, device);
      }
      case "sim__screenshot": {
        const frame = await captureSimulatorScreenshot(deviceId);
        return encodeToolMediaResult(
          `Captured live screenshot of ${frame.deviceName} (${frame.width}x${frame.height}).`,
          [frame.dataUrl],
        );
      }
      case "sim__tap": {
        const res = await tapSimulator({
          deviceId,
          target: typeof args.target === "string" ? args.target : undefined,
          x: typeof args.x === "number" ? args.x : undefined,
          y: typeof args.y === "number" ? args.y : undefined,
          kind:
            args.kind === "double_tap" || args.kind === "long_press" ? args.kind : "tap",
          source: "ai",
        });
        await new Promise((r) => setTimeout(r, 320));
        const frame = await captureSimulatorScreenshot(res.device.id).catch(() => null);
        const text = res.matchedLabel
          ? `Tapped "${res.matchedLabel}" at (${res.nx.toFixed(3)}, ${res.ny.toFixed(3)}) on ${res.device.name}.`
          : `Tapped (${res.nx.toFixed(3)}, ${res.ny.toFixed(3)}) on ${res.device.name}.`;
        return frame ? encodeToolMediaResult(text, [frame.dataUrl]) : text;
      }
      case "sim__swipe": {
        const dev = await swipeSimulator({
          deviceId,
          direction:
            args.direction === "up" ||
            args.direction === "down" ||
            args.direction === "left" ||
            args.direction === "right"
              ? args.direction
              : undefined,
          x1: typeof args.x1 === "number" ? args.x1 : undefined,
          y1: typeof args.y1 === "number" ? args.y1 : undefined,
          x2: typeof args.x2 === "number" ? args.x2 : undefined,
          y2: typeof args.y2 === "number" ? args.y2 : undefined,
          source: "ai",
        });
        await new Promise((r) => setTimeout(r, 320));
        const frame = await captureSimulatorScreenshot(dev.id).catch(() => null);
        const text = `Swiped on ${dev.name}.`;
        return frame ? encodeToolMediaResult(text, [frame.dataUrl]) : text;
      }
      case "sim__type_text": {
        const textToType = String(args.text ?? "");
        const dev = await typeIntoSimulator({
          deviceId,
          text: textToType,
          submit: args.submit === true,
          source: "ai",
        });
        await new Promise((r) => setTimeout(r, 280));
        const frame = await captureSimulatorScreenshot(dev.id).catch(() => null);
        const text = `Typed "${textToType}"${args.submit ? " and submitted" : ""} on ${dev.name}.`;
        return frame ? encodeToolMediaResult(text, [frame.dataUrl]) : text;
      }
      case "sim__press_button": {
        const btn = String(args.button ?? "home");
        const valid =
          btn === "home" ||
          btn === "back" ||
          btn === "lock" ||
          btn === "enter" ||
          btn === "appearance_dark" ||
          btn === "appearance_light"
            ? btn
            : "home";
        const dev = await pressSimulatorButton({ deviceId, button: valid, source: "ai" });
        await new Promise((r) => setTimeout(r, 320));
        const frame = await captureSimulatorScreenshot(dev.id).catch(() => null);
        const text = `Pressed ${valid} on ${dev.name}.`;
        return frame ? encodeToolMediaResult(text, [frame.dataUrl]) : text;
      }
      default:
        return `Error: unsupported simulator tool ${toolName}`;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    simulatorLastError.set(msg);
    return `Error running ${toolName}: ${msg}`;
  }
}
