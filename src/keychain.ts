import { run } from "process";
import { detectPlatform } from "./platform";

const SERVICE = "com.chaxus.stoa";
const ACCOUNT = "cloud-api-key";

/**
 * Stores the Cloud API key in macOS Keychain so secrets are never written in
 * plaintext to stoa-state.json.
 */
export async function saveCloudApiKeySecure(apiKey: string): Promise<boolean> {
  if (detectPlatform() !== "macos") return false;
  const trimmed = apiKey.trim();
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

export async function loadCloudApiKeySecure(): Promise<string> {
  if (detectPlatform() !== "macos") return "";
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
