import { describe, expect, test } from "nsh/test";
import { OTA_RESUME_MIN_INTERVAL_MS, shouldCheckOtaOnResume } from "./ota-updater";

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
