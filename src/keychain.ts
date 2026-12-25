import * as fs from "fs/promises";
import os from "os";
import process, { run } from "process";
import { detectPlatform } from "./platform";

const SERVICE = "com.chaxus.stoa";
const ACCOUNT = "cloud-api-key";

function escapePsSingle(val: string): string {
  return val.replace(/'/g, "''");
}

function accountName(providerId?: string): string {
  return providerId ? `${ACCOUNT}-${providerId}` : ACCOUNT;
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
      await run(
        "/usr/bin/security",
        ["add-generic-password", "-U", "-s", SERVICE, "-a", acct, "-w", trimmed],
        { timeoutMs: 2000 },
      );
      return true;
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
      const script = [
        `$s = ConvertTo-SecureString '${escapePsSingle(trimmed)}' -AsPlainText -Force`,
        `$e = ConvertFrom-SecureString $s`,
        `Set-Content -Path '${escapePsSingle(filePath)}' -Value $e -NoNewline`,
      ].join("; ");
      await run("powershell.exe", ["-NoProfile", "-Command", script], { timeoutMs: 4000 });
      return true;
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
      await run(
        "sh",
        [
          "-c",
          `printf '%s' "$1" | secret-tool store --label="Stoa Cloud API Key" service "${SERVICE}" account "${acct}"`,
          "--",
          trimmed,
        ],
        { timeoutMs: 2500 },
      );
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
        `[Runtime.InteropServices.Marshal]::PtrToStringAuto($b)`,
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
