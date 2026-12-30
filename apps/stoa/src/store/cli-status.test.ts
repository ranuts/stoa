import { signal } from "nsh";
import { describe, expect, test } from "nsh/test";
import {
  type CliAuthStatus,
  type DetectedCliAgent,
  parseCodexLoginStatusOutput,
  readyCliProviderIds,
} from "../cli-backend";
import { refreshCliStatus, registerCliStatus, registerFirstModel } from "./cli-status";
import { createAppStore, type AppStore } from "./useAppStore";

const claude = (authStatus: CliAuthStatus): DetectedCliAgent => ({
  id: "claude",
  providerId: "claude-cli",
  baseUrl: "cli://claude",
  defaultModel: "sonnet",
  label: "Claude",
  labelZh: "Claude",
  installed: true,
  authStatus,
  discoveredModels: ["sonnet"],
  binaryPath: "/bin/claude",
  version: "1",
  installCmd: "",
  loginCmd: "",
});
const scanFinds = (status: CliAuthStatus) => refreshCliStatus({ detect: async () => [claude(status)] });

test("signing in and out of a CLI shows everywhere, and a scan without an answer changes nothing", async () => {
  const store = createAppStore(true);
  const shown = () => [readyCliProviderIds()["claude-cli"], store.readyClis().length];
  await scanFinds("needs_login");
  expect(shown()).toEqual([false, 0]);
  await scanFinds("ready");
  expect(shown()).toEqual([true, 1]);
  await scanFinds("unknown");
  expect(shown()).toEqual([true, 1]);
  await scanFinds("needs_login");
  expect(shown()).toEqual([false, 0]);
  // An answer that never came is no proof of a login either
  await scanFinds("unknown");
  expect(shown()).toEqual([false, 0]);
});

test("a login check that was cut off does not count as signed out", () => {
  expect(parseCodexLoginStatusOutput(-1, "").authStatus).toBe("unknown");
  expect(parseCodexLoginStatusOutput(1, "").authStatus).toBe("needs_login");
});

test("scans do not overlap, and a recent one is enough", async () => {
  let scans = 0;
  let finish = () => {};
  const detect = () => {
    scans++;
    return new Promise<DetectedCliAgent[]>((resolve) => {
      finish = () => resolve([claude("ready")]);
    });
  };
  const first = refreshCliStatus({ detect });
  const second = refreshCliStatus({ detect });
  finish();
  expect(await second).toEqual(await first);
  expect(scans).toBe(1);
  await refreshCliStatus({ detect, minAgeMs: 60_000 });
  expect(scans).toBe(1);
  // One that failed does not block the next
  await expect(refreshCliStatus({ detect: () => Promise.reject(new Error("broken")) })).rejects.toThrow("broken");
  await scanFinds("ready");
  expect(readyCliProviderIds()["claude-cli"]).toBe(true);
});

test("the status is refreshed when the user comes back or opens the model menu", async () => {
  const store = createAppStore(true);
  const state = signal("active");
  let refreshes = 0;
  const refresh = async () => {
    refreshes++;
  };
  const since = (act: () => void) => {
    refreshes = 0;
    act();
    return refreshes;
  };
  registerCliStatus(store, refresh, state);
  expect(refreshes).toBe(0);
  expect(since(() => store.hydrated.set(true))).toBeGreaterThan(0);
  expect(since(() => state.set("inactive"))).toBe(0);
  expect(since(() => state.set("active"))).toBe(1);
  expect(since(() => store.activePopover.set("model"))).toBe(1);
  expect(since(() => store.activePopover.set(null))).toBe(0);
  await scanFinds("ready");
  expect(store.cloudProviderModels()["claude-cli"]).toEqual(["sonnet"]);
});

describe("at the first use, a signed-in subscription answers without being chosen", () => {
  const start = (prepare: (store: AppStore) => void = () => {}) => {
    const store = createAppStore(false);
    prepare(store);
    const picked: string[] = [];
    registerFirstModel(store, () => store.readyClis()[0] ?? null, (cli) => picked.push(cli.id));
    store.hydrated.set(true);
    expect(picked).toEqual([]);
    store.isFirstUse.set(true);
    return { store, picked };
  };

  test("once, as soon as it is found", async () => {
    await scanFinds("needs_login");
    const { picked } = start();
    expect(picked).toEqual([]);
    await scanFinds("ready");
    expect(picked).toEqual(["claude"]);
    await scanFinds("needs_login");
    await scanFinds("ready");
    expect(picked).toEqual(["claude"]);
  });

  test("not over what the user already uses", async () => {
    await scanFinds("ready");
    const talked = start((store) =>
      store.sessions.set([{ id: "s", title: "s", messages: [{ id: "u", role: "user", content: "Hi" }] }]),
    );
    expect(talked.picked).toEqual([]);
    expect(start((store) => store.cloudProviderKeys.set({ deepseek: "sk-saved" })).picked).toEqual([]);
    expect(start((store) => store.runningModelId.set("qwen")).picked).toEqual([]);
  });
});
