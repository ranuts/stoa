import * as fs from "fs/promises";
import os from "os";
import process from "process";
import { expect, test } from "nsh/test";
import { detectPlatform } from "../platform";
import {
  checkSystemPermissions,
  MACOS_PRIVACY_URLS,
  openSystemPermissionSettings,
} from "./permissions";

test("checkSystemPermissions reports expected permission IDs and probes readable bound workspace", async () => {
  if (detectPlatform() !== "macos") {
    expect(await checkSystemPermissions("")).toEqual([]);
    return;
  }
  const dir = `${process.dataDir || os.homedir()}/.stoa-perm-test-${Date.now().toString(36)}`;
  await fs.mkdir(dir, { recursive: true });
  try {
    const withWs = await checkSystemPermissions(dir);
    expect(withWs.map((p) => p.id)).toEqual([
      "chrome_data",
      "files_folders",
      "automation",
      "screen_recording",
      "accessibility",
    ]);
    const filesPerm = withWs.find((p) => p.id === "files_folders");
    expect(filesPerm?.status).toBe("granted");
    expect(filesPerm?.settingsUrl).toBe(MACOS_PRIVACY_URLS.files_folders);

    const withoutWs = await checkSystemPermissions("");
    expect(withoutWs.find((p) => p.id === "files_folders")?.status).toBe("unknown");
  } finally {
    await fs.rmdir(dir).catch(() => undefined);
  }
});

test("openSystemPermissionSettings ignores non-allowlisted URLs safely", async () => {
  // Must no-op without throwing or launching external processes
  await openSystemPermissionSettings("https://evil.example.com");
  await openSystemPermissionSettings("file:///etc/passwd");
  expect(Object.keys(MACOS_PRIVACY_URLS).length).toBe(5);
});
