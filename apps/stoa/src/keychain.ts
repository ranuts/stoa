import * as fs from "fs/promises";
import { Storage } from "nsh";
import os from "os";
import process, { run, spawn } from "process";
import { detectPlatform, safeHomedir } from "./platform";

const SERVICE = "com.chaxus.stoa";
const ACCOUNT = "cloud-api-key";
/** `security -i` splits longer lines and runs the rest as another command. */
const SECURITY_LINE_MAX = 4000;
const PS_UTF8 =
  "[Console]::InputEncoding = [Text.Encoding]::UTF8; [Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8";

/** PowerShell treats ASCII `'` and Unicode curly single quotes (`\u2018`–`\u201B`) as single-quote delimiters. */
export function escapePsSingle(val: string): string {
  return val
    .replaceAll("\0", "")
    .replaceAll("'", "''")
    .replaceAll("\u2018", "\u2018\u2018")
    .replaceAll("\u2019", "\u2019\u2019")
    .replaceAll("\u201A", "\u201A\u201A")
    .replaceAll("\u201B", "\u201B\u201B");
}

function escapeSecurityArg(val: string): string {
  return val
    .replaceAll("\0", "")
    .replaceAll("\\", "\\\\")
    .replaceAll('"', '\\"')
    .replaceAll("\r", "")
    .replaceAll("\n", "");
}

function utf8ByteLength(str: string): number {
  return new TextEncoder().encode(str).byteLength;
}

function runWithStdin(
  command: string,
  args: string[],
  input: string,
  timeoutMs: number,
  failOnStderr = false,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    try {
      let stderrText = "";
      const child = spawn(command, args, { stdin: "pipe", timeoutMs });
      if (failOnStderr) {
        child.on("stderr", (chunk) => {
          stderrText += String(chunk);
        });
      }
      child.on("exit", (res) => {
        const okCode = (res.code ?? -1) === 0;
        if (!okCode) {
          resolve(false);
          return;
        }
        if (failOnStderr && /security:\s*SecKeychain|error|failed|denied/i.test(stderrText)) {
          resolve(false);
          return;
        }
        resolve(true);
      });
      child.write(input);
      child.end();
    } catch {
      resolve(false);
    }
  });
}

function sanitizeProviderId(providerId?: string): string {
  if (!providerId) return "";
  return providerId.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64);
}

function accountName(providerId?: string): string {
  const safe = sanitizeProviderId(providerId);
  return safe ? `${ACCOUNT}-${safe}` : ACCOUNT;
}

function windowsSecretPath(providerId?: string): string {
  const base = process.dataDir ?? `${safeHomedir()}/AppData/Local/Stoa`;
  return `${base}/${accountName(providerId)}.dpapi`;
}

/**
 * Stores a Cloud API key using the OS native secret store so secrets are
 * never written in plaintext to disk.
 */
export async function saveCloudApiKeySecure(
  apiKey: string,
  providerId?: string,
): Promise<boolean> {
  const platform = detectPlatform();
  const trimmed = apiKey.trim();
  const acct = accountName(providerId);

  if (platform === "macos") {
    try {
      if (!trimmed) {
        const res = await run("/usr/bin/security", ["delete-generic-password", "-s", SERVICE, "-a", acct], {
          timeoutMs: 2000,
        });
        return res.code === 0 || res.code === NOT_FOUND_CODE;
      }
      // Pass secret via `security -i` stdin so the API key never appears in `ps` args.
      // Check UTF-8 byte length (not UTF-16 `.length`) because `security -i` uses a 4096-byte `fgets` buffer.
      const line = `add-generic-password -U -s "${escapeSecurityArg(SERVICE)}" -a "${escapeSecurityArg(acct)}" -w "${escapeSecurityArg(trimmed)}"\n`;
      if (utf8ByteLength(line) > SECURITY_LINE_MAX) return false;
      return await runWithStdin("/usr/bin/security", ["-i"], line, 2500, true);
    } catch {
      return false;
    }
  }

  if (platform === "windows") {
    const filePath = windowsSecretPath(providerId);
    try {
      if (!trimmed) {
        await fs.unlink(filePath).catch(() => undefined);
        return true;
      }
      const dir = filePath.replace(/[\\/][^\\/]+$/, "");
      if (dir) await fs.mkdir(dir, { recursive: true }).catch(() => undefined);
      const tmpPath = `${filePath}.${Date.now().toString(36)}.tmp`;
      const script = [
        PS_UTF8,
        `$ErrorActionPreference = 'Stop'`,
        `$raw = [Console]::In.ReadToEnd()`,
        `$s = ConvertTo-SecureString $raw -AsPlainText -Force`,
        `$e = ConvertFrom-SecureString $s`,
        `Set-Content -LiteralPath '${escapePsSingle(tmpPath)}' -Value $e -NoNewline`,
        `Move-Item -LiteralPath '${escapePsSingle(tmpPath)}' -Destination '${escapePsSingle(filePath)}' -Force`,
      ].join("; ");
      return await runWithStdin("powershell.exe", ["-NoProfile", "-Command", script], trimmed, 4000);
    } catch {
      return false;
    }
  }

  if (platform === "linux") {
    try {
      if (!trimmed) {
        const res = await run("secret-tool", ["clear", "service", SERVICE, "account", acct], {
          timeoutMs: 2000,
        });
        return res.code === 0 || (res.code === 1 && !res.stderr.trim());
      }
      return await runWithStdin(
        "secret-tool",
        ["store", "--label=Stoa Cloud API Key", "service", SERVICE, "account", acct],
        trimmed,
        2500,
      );
    } catch {
      return false;
    }
  }

  if (platform === "ios" || platform === "android") {
    const key = `stoa.secure.${acct}`;
    try {
      if (!trimmed) {
        await Storage.removeItem(key);
      } else {
        await Storage.setItem(key, trimmed);
      }
      return true;
    } catch {
      return false;
    }
  }

  return false;
}

export type SecretRead =
  | { status: "found"; value: string }
  | { status: "missing" }
  /** This computer has no secret store at all, so nothing can have been saved. */
  | { status: "unavailable" }
  /** The store exists but did not answer: a saved secret may be there. */
  | { status: "failed"; error: string };

/** What a finished lookup command means. `missingCode` is the exit status that stands for "no such entry". */
export function classifySecretLookup(
  out: { code?: number | null; stdout: string; stderr: string },
  missingCode: number,
): SecretRead {
  const value = out.stdout.trim();
  if (out.code === 0) return value ? { status: "found", value } : { status: "missing" };
  // `secret-tool` uses 1 for errors as well, but explains only those
  if (out.code === missingCode && (missingCode !== 1 || !out.stderr.trim())) return { status: "missing" };
  return { status: "failed", error: out.stderr.trim().slice(0, 200) || `exit ${out.code ?? "signal"}` };
}

/** macOS `errSecItemNotFound`; the Windows script below uses the same number. */
const NOT_FOUND_CODE = 44;

function secretLookupCommand(
  platform: string,
  providerId?: string,
): { command: string; args: string[]; timeoutMs: number; missingCode: number } | null {
  const acct = accountName(providerId);
  if (platform === "macos") {
    return {
      command: "/usr/bin/security",
      args: ["find-generic-password", "-s", SERVICE, "-a", acct, "-w"],
      timeoutMs: 2000,
      missingCode: NOT_FOUND_CODE,
    };
  }
  if (platform === "windows") {
    const filePath = escapePsSingle(windowsSecretPath(providerId));
    const script = [
      PS_UTF8,
      `$ErrorActionPreference = 'Stop'`,
      `if (-not (Test-Path -LiteralPath '${filePath}')) { exit ${NOT_FOUND_CODE} }`,
      `$e = Get-Content -LiteralPath '${filePath}' -Raw`,
      `$s = ConvertTo-SecureString $e`,
      `$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)`,
      `try { [Runtime.InteropServices.Marshal]::PtrToStringAuto($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }`,
    ].join("; ");
    return {
      command: "powershell.exe",
      args: ["-NoProfile", "-Command", script],
      timeoutMs: 4000,
      missingCode: NOT_FOUND_CODE,
    };
  }
  if (platform === "linux") {
    return {
      command: "secret-tool",
      args: ["lookup", "service", SERVICE, "account", acct],
      timeoutMs: 2000,
      missingCode: 1,
    };
  }
  return null;
}

/** Reads a secret and tells "never saved" from "could not be read", which must not be treated alike. */
export async function readSecret(providerId?: string): Promise<SecretRead> {
  const platform = detectPlatform();
  if (platform === "windows") {
    const filePath = windowsSecretPath(providerId);
    const exists = await fs.exists(filePath).catch(() => false);
    if (!exists) return { status: "missing" };
  }
  const lookup = secretLookupCommand(platform, providerId);
  try {
    if (lookup) {
      const out = await run(lookup.command, lookup.args, { timeoutMs: lookup.timeoutMs });
      return classifySecretLookup(out, lookup.missingCode);
    }
    if (platform === "ios" || platform === "android") {
      const value = (await Storage.getItem(`stoa.secure.${accountName(providerId)}`))?.trim() ?? "";
      return value ? { status: "found", value } : { status: "missing" };
    }
    return { status: "unavailable" };
  } catch (err) {
    const code = err && typeof err === "object" && "code" in err ? String(err.code) : "";
    if (code === "ENOENT" || code === "ERR_FEATURE_UNAVAILABLE_ON_PLATFORM") {
      return { status: "unavailable" };
    }
    return { status: "failed", error: err instanceof Error ? err.message : String(err) };
  }
}

export async function loadCloudApiKeySecure(providerId?: string): Promise<string> {
  const read = await readSecret(providerId);
  return read.status === "found" ? read.value : "";
}

/** Reads several secrets by provider id; `""` is the entry without one. */
export async function readSecrets(
  providerIds: string[],
  read = readSecret,
): Promise<Record<string, SecretRead>> {
  const out: Record<string, SecretRead> = {};
  // Limit concurrency so Windows doesn't spawn 15+ PowerShell processes simultaneously on startup
  const CONCURRENCY = 4;
  for (let i = 0; i < providerIds.length; i += CONCURRENCY) {
    const batchIds = providerIds.slice(i, i + CONCURRENCY);
    const reads = await Promise.all(batchIds.map((id) => read(id)));
    for (const [n, id] of batchIds.entries()) out[id] = reads[n];
  }
  return out;
}

export async function saveSearchApiKeySecure(apiKey: string): Promise<boolean> {
  return saveCloudApiKeySecure(apiKey, "web-search");
}

export async function loadSearchApiKeySecure(): Promise<string> {
  return loadCloudApiKeySecure("web-search");
}

/** Whoever knows the address can send alerts to the phone. */
export async function savePushAddressSecure(address: string): Promise<boolean> {
  return saveCloudApiKeySecure(address, "push-address");
}

export async function loadPushAddressSecure(): Promise<string> {
  return loadCloudApiKeySecure("push-address");
}

export function decodeKeychainJsonPayload(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) return trimmed;
  // macOS `security find-generic-password -w` outputs hex when a stored value contains non-ASCII bytes
  if (trimmed.length >= 4 && trimmed.length % 2 === 0 && /^[0-9a-f]+$/i.test(trimmed)) {
    const bytes = new Uint8Array(trimmed.length / 2);
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = parseInt(trimmed.slice(i * 2, i * 2 + 2), 16);
    }
    return new TextDecoder().decode(bytes);
  }
  return trimmed;
}

export function toAsciiSafeJson(val: unknown): string {
  return JSON.stringify(val).replace(/[^\x20-\x7e]/g, (ch) =>
    `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

export interface RfbCredentialsStored {
  username: string;
  password: string;
}

export async function saveRfbCredentialsSecure(
  username: string,
  password: string,
  save = saveCloudApiKeySecure,
): Promise<boolean> {
  const cleanUser = username.trim();
  const cleanPass = password;
  if (!cleanPass) return save("", "screen-sharing-rfb");
  return save(toAsciiSafeJson({ username: cleanUser, password: cleanPass }), "screen-sharing-rfb");
}

export async function loadRfbCredentialsSecure(
  load = loadCloudApiKeySecure,
): Promise<RfbCredentialsStored> {
  const raw = await load("screen-sharing-rfb");
  if (!raw) return { username: "", password: "" };
  try {
    const parsed = JSON.parse(decodeKeychainJsonPayload(raw)) as Partial<RfbCredentialsStored>;
    return {
      username: typeof parsed.username === "string" ? parsed.username.trim() : "",
      password: typeof parsed.password === "string" ? parsed.password : "",
    };
  } catch {
    return { username: "", password: "" };
  }
}
