import * as fs from "fs/promises";
import os from "os";
import process, { run } from "process";
import { detectPlatform } from "./platform";

const SERVICE = "com.chaxus.stoa";
const ACCOUNT = "cloud-api-key";

function escapePsSingle(val: string): string {
  return val.replace(/'/g, "''");
}

function windowsSecretPath(): string {
  const base = process.dataDir ?? `${os.homedir()}/AppData/Local/Stoa`;
  return `${base}/cloud-api-key.dpapi`;
}

/**
 * Stores the Cloud API key using the OS native secret store so secrets are
 * never written in plaintext to stoa-state.json:
 * - macOS: Keychain (`/usr/bin/security`)
 * - Windows: DPAPI user-scoped encrypted blob via PowerShell `ConvertFrom-SecureString`
 * - Linux: Freedesktop Secret Service (`secret-tool`)
 */
export async function saveCloudApiKeySecure(apiKey: string): Promise<boolean> {
  const platform = detectPlatform();
  const trimmed = apiKey.trim();

  if (platform === "macos") {
    try {
      if (!trimmed) {
        await run("/usr/bin/security", ["delete-generic-password", "-s", SERVICE, "-a", ACCOUNT], {
          timeoutMs: 2000,
        }).catch(() => undefined);
        return true;
      }
      await run(
        "/usr/bin/security",
        ["add-generic-password", "-U", "-s", SERVICE, "-a", ACCOUNT, "-w", trimmed],
        { timeoutMs: 2000 },
      );
      return true;
    } catch {
      return false;
    }
  }

  if (platform === "windows") {
    const filePath = windowsSecretPath();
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
        await run("secret-tool", ["clear", "service", SERVICE, "account", ACCOUNT], {
          timeoutMs: 2000,
        }).catch(() => undefined);
        return true;
      }
      await run(
        "sh",
        [
          "-c",
          `printf '%s' "$1" | secret-tool store --label="Stoa Cloud API Key" service "${SERVICE}" account "${ACCOUNT}"`,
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

export async function loadCloudApiKeySecure(): Promise<string> {
  const platform = detectPlatform();

  if (platform === "macos") {
    try {
      const out = await run(
        "/usr/bin/security",
        ["find-generic-password", "-s", SERVICE, "-a", ACCOUNT, "-w"],
        { timeoutMs: 2000 },
      );
      return out.stdout.trim();
    } catch {
      return "";
    }
  }

  if (platform === "windows") {
    const filePath = windowsSecretPath();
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
      const out = await run("secret-tool", ["lookup", "service", SERVICE, "account", ACCOUNT], {
        timeoutMs: 2000,
      });
      return out.stdout.trim();
    } catch {
      return "";
    }
  }

  return "";
}
