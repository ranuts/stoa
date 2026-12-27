import * as fs from "fs/promises";
import os from "os";
import { spawn } from "process";
import { isDesktopPlatform } from "./platform";

export type PermissionId =
  | "chrome_data"
  | "files_folders"
  | "automation"
  | "screen_recording"
  | "accessibility";
export type PermissionState = "granted" | "denied" | "needs_setup" | "unknown";

export interface SystemPermissionStatus {
  id: PermissionId;
  status: PermissionState;
  settingsUrl: string;
}

export const MACOS_PRIVACY_URLS: Record<PermissionId, string> = {
  chrome_data: "x-apple.systempreferences:com.apple.preference.security?Privacy_AllFiles",
  files_folders: "x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders",
  automation: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation",
  screen_recording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
};

function isPermissionDeniedError(err: unknown): boolean {
  const msg = err instanceof Error ? `${(err as { code?: string }).code ?? ""} ${err.message}` : String(err);
  const lower = msg.toLowerCase();
  return (
    lower.includes("eperm") ||
    lower.includes("eacces") ||
    lower.includes("operation not permitted") ||
    lower.includes("permission denied")
  );
}

/**
 * Detects whether a Chrome MCP error message indicates macOS TCC blocked
 * reading Chrome's DevToolsActivePort file.
 */
export function isMacOsChromePermissionError(text: string): boolean {
  const lower = text.toLowerCase();
  return (
    lower.includes("macos blocked reading devtoolsactiveport") ||
    lower.includes("could not read devtoolsactiveport") ||
    lower.includes("privacy & security > files & folders")
  );
}

/**
 * Probes the key macOS TCC permissions Stoa relies on:
 * 1. Chrome App Data / Full Disk Access (for Chrome MCP live web search)
 * 2. Files & Folders (for bound workspace / Desktop access)
 * 3. Automation (for optional Chrome tab & macOS app control)
 * 4. Screen Recording and Accessibility (for seeing and using this screen from a phone); neither can be probed
 */
export async function checkSystemPermissions(
  workspaceDir?: string,
): Promise<SystemPermissionStatus[]> {
  if (!isDesktopPlatform()) return [];
  const home = os.homedir();

  // 1. Chrome DevToolsActivePort (Chrome MCP auto-connect)
  let chromeStatus: PermissionState = "unknown";
  const chromeDir = `${home}/Library/Application Support/Google/Chrome`;
  const activePortFile = `${chromeDir}/DevToolsActivePort`;
  try {
    await fs.readFile(activePortFile, "utf8");
    chromeStatus = "granted";
  } catch (err) {
    if (isPermissionDeniedError(err)) {
      chromeStatus = "denied";
    } else {
      // DevToolsActivePort missing: verify whether the Chrome directory itself is readable
      try {
        await fs.readdir(chromeDir);
        chromeStatus = "needs_setup";
      } catch (dirErr) {
        chromeStatus = isPermissionDeniedError(dirErr) ? "denied" : "needs_setup";
      }
    }
  }

  // 2. Files & Folders — only probe an explicitly bound workspaceDir (never touch ~/Desktop unprompted!)
  let filesStatus: PermissionState = "unknown";
  const boundDir = workspaceDir?.trim();
  if (boundDir) {
    try {
      await fs.readdir(boundDir);
      filesStatus = "granted";
    } catch (err) {
      filesStatus = isPermissionDeniedError(err) ? "denied" : "unknown";
    }
  }

  // 3. Automation (Apple Events / Chrome tab reader — macOS prompts on first use)
  const automationStatus: PermissionState = "unknown";

  return [
    { id: "chrome_data", status: chromeStatus, settingsUrl: MACOS_PRIVACY_URLS.chrome_data },
    { id: "files_folders", status: filesStatus, settingsUrl: MACOS_PRIVACY_URLS.files_folders },
    { id: "automation", status: automationStatus, settingsUrl: MACOS_PRIVACY_URLS.automation },
    { id: "screen_recording", status: "unknown", settingsUrl: MACOS_PRIVACY_URLS.screen_recording },
    { id: "accessibility", status: "unknown", settingsUrl: MACOS_PRIVACY_URLS.accessibility },
  ];
}

export async function openSystemPermissionSettings(url: string): Promise<void> {
  if (!isDesktopPlatform()) return;
  const allowedUrls = new Set<string>(Object.values(MACOS_PRIVACY_URLS));
  if (!allowedUrls.has(url)) return;
  try {
    await new Promise<void>((resolve) => {
      const child = spawn("/usr/bin/open", [url]);
      child.on("exit", () => resolve());
    });
  } catch {
    // ignore on headless / unsupported platforms
  }
}
