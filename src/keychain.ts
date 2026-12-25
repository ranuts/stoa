import * as fs from "fs/promises";
import { Storage } from "nsh";
import os from "os";
import process, { run, spawn } from "process";
import { detectPlatform } from "./platform";

const SERVICE = "com.chaxus.stoa";
const ACCOUNT = "cloud-api-key";

function escapePsSingle(val: string): string {
  return val.replaceAll("'", "''");
}

function escapeSecurityArg(val: string): string {
  return val.replaceAll("\\", "\\\\").replaceAll('"', '\\"').replaceAll("\r", "").replaceAll("\n", "");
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
  const base = process.dataDir ?? `${os.homedir()}/AppData/Local/Stoa`;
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
        await run("/usr/bin/security", ["delete-generic-password", "-s", SERVICE, "-a", acct], {
          timeoutMs: 2000,
        }).catch(() => undefined);
        return true;
      }
      // Pass secret via `security -i` stdin so the API key never appears in `ps` args
      const line = `add-generic-password -U -s "${escapeSecurityArg(SERVICE)}" -a "${escapeSecurityArg(acct)}" -w "${escapeSecurityArg(trimmed)}"\n`;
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
      const script = [
        `$raw = [Console]::In.ReadToEnd()`,
        `$s = ConvertTo-SecureString $raw -AsPlainText -Force`,
        `$e = ConvertFrom-SecureString $s`,
        `Set-Content -Path '${escapePsSingle(filePath)}' -Value $e -NoNewline`,
      ].join("; ");
      return await runWithStdin("powershell.exe", ["-NoProfile", "-Command", script], trimmed, 4000);
    } catch {
      return false;
    }
  }

  if (platform === "linux") {
    try {
      if (!trimmed) {
        await run("secret-tool", ["clear", "service", SERVICE, "account", acct], {
          timeoutMs: 2000,
        }).catch(() => undefined);
        return true;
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

  if (platform === "ios" || platform === "android" || platform === "web") {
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

export async function loadCloudApiKeySecure(providerId?: string): Promise<string> {
  const platform = detectPlatform();
  const acct = accountName(providerId);

  if (platform === "macos") {
    try {
      const out = await run(
        "/usr/bin/security",
        ["find-generic-password", "-s", SERVICE, "-a", acct, "-w"],
        { timeoutMs: 2000 },
      );
      return out.stdout.trim();
    } catch {
      return "";
    }
  }

  if (platform === "windows") {
    const filePath = windowsSecretPath(providerId);
    try {
      const script = [
        `if (-not (Test-Path '${escapePsSingle(filePath)}')) { exit 0 }`,
        `$e = Get-Content -Path '${escapePsSingle(filePath)}' -Raw`,
        `$s = ConvertTo-SecureString $e`,
        `$b = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($s)`,
        `try { [Runtime.InteropServices.Marshal]::PtrToStringAuto($b) } finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($b) }`,
      ].join("; ");
      const out = await run("powershell.exe", ["-NoProfile", "-Command", script], {
        timeoutMs: 4000,
      });
      return out.stdout.trim();
    } catch {
      return "";
    }
  }

  if (platform === "linux") {
    try {
      const out = await run("secret-tool", ["lookup", "service", SERVICE, "account", acct], {
        timeoutMs: 2000,
      });
      return out.stdout.trim();
    } catch {
      return "";
    }
  }

  if (platform === "ios" || platform === "android" || platform === "web") {
    const key = `stoa.secure.${acct}`;
    try {
      return (await Storage.getItem(key))?.trim() ?? "";
    } catch {
      return "";
    }
  }

  return "";
}

export async function loadAllProviderApiKeys(
  providerIds: string[],
): Promise<Record<string, string>> {
  const entries = await Promise.all(
    providerIds.map(async (id) => [id, await loadCloudApiKeySecure(id)] as const),
  );
  const out: Record<string, string> = {};
  for (const [id, key] of entries) {
    if (key) out[id] = key;
  }
  return out;
}

export async function saveSearchApiKeySecure(apiKey: string): Promise<boolean> {
  return saveCloudApiKeySecure(apiKey, "web-search");
}

export async function loadSearchApiKeySecure(): Promise<string> {
  return loadCloudApiKeySecure("web-search");
}
