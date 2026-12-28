import { describe, expect, test } from "nsh/test";
import en from "../locales/en.json";
import {
  checkAndDownloadOta,
  OTA_RESUME_MIN_INTERVAL_MS,
  otaReadyInfo,
  otaState,
  shouldCheckOtaOnResume,
} from "./ota-updater";

test("a restart for an update waits for a second press while a reply is being written", async () => {
  const notices: string[] = [];
  let replying = true;
  const press = () =>
    checkAndDownloadOta({
      locale: "en",
      desktop: true,
      onNotice: (msg) => notices.push(msg),
      isReplying: () => replying,
    });
  otaState.set("ready");
  otaReadyInfo.set({ version: "9.9.9", build: 99 });

  await press();
  expect(notices).toEqual([en.ota.restartCutsReply]);
  // This host cannot restart, which shows that a restart was tried
  const tried = en.ota.restartFailed.split("{{")[0];
  await press();
  expect(notices[1]).toContain(tried);
  await press();
  expect(notices[2]).toBe(en.ota.restartCutsReply);
  replying = false;
  await press();
  expect(notices[3]).toContain(tried);
});

describe("OTA updater resume & polling throttle", () => {
  test("shouldCheckOtaOnResume allows first check and stale resume, blocks active/ready and recent checks", () => {
    const t0 = 1_700_000_000_000;
    expect(shouldCheckOtaOnResume(t0, 0, "idle")).toBe(true);
    expect(shouldCheckOtaOnResume(t0 + 60_000, t0, "up-to-date")).toBe(false);
    expect(shouldCheckOtaOnResume(t0 + OTA_RESUME_MIN_INTERVAL_MS, t0, "up-to-date")).toBe(true);
    expect(shouldCheckOtaOnResume(t0 + OTA_RESUME_MIN_INTERVAL_MS, t0, "error")).toBe(true);

    // Never re-check while checking, downloading, or already downloaded & waiting for restart
    expect(shouldCheckOtaOnResume(t0 + OTA_RESUME_MIN_INTERVAL_MS, 0, "checking")).toBe(false);
    expect(shouldCheckOtaOnResume(t0 + OTA_RESUME_MIN_INTERVAL_MS, 0, "downloading")).toBe(false);
    expect(shouldCheckOtaOnResume(t0 + OTA_RESUME_MIN_INTERVAL_MS, 0, "ready")).toBe(false);
  });
});
