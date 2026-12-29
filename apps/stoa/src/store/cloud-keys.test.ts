import { expect, test } from "nsh/test";
import { tr } from "../i18n";
import type { SecretRead } from "../keychain";
import { createCloudKeys, replaceKeyInUse, switchCloudModel } from "./cloud-keys";
import { type AppStore, createAppStore } from "./useAppStore";

const SHARED = "";
const CUSTOM_URL = "https://llm.example.com/v1";
const DEEPSEEK_URL = "https://api.deepseek.com";
const FAILED: SecretRead = { status: "failed", error: "timed out" };

/** A keychain with these entries; `broken` lists the ones it does not answer for. */
function fakeKeychain(entries: Record<string, string>, broken: string[] = []) {
  const keychain = {
    entries,
    broken,
    read: async (id = SHARED): Promise<SecretRead> => {
      if (keychain.broken.includes(id)) return FAILED;
      return entries[id] ? { status: "found", value: entries[id] } : { status: "missing" };
    },
    save: async (key: string, id = SHARED) => {
      if (key) entries[id] = key;
      else delete entries[id];
      return true;
    },
  };
  return keychain;
}

/** Starts the app with this endpoint in use, as far as its keys are concerned. */
async function launch(
  baseUrl: string,
  keychain: ReturnType<typeof fakeKeychain>,
  customUrl?: string,
) {
  const store = createAppStore(true);
  store.locale.set("en");
  store.cloudConfig.set({ baseUrl, model: "m", apiKey: "" });
  store.routeTarget.set("cloud");
  if (customUrl) store.cloudProviderUrls.set({ custom: customUrl });
  const notices: string[] = [];
  const keys = createCloudKeys(store, (msg) => notices.push(msg), keychain);
  await keys.read();
  keys.applyAtLaunch();
  keys.dispose();
  return { store, keys, notices };
}

const inUse = (store: AppStore) => [store.routeTarget(), store.cloudConfig().apiKey];

test("switching to an endpoint without a key removes the previous provider's key", async () => {
  const keychain = fakeKeychain({ [SHARED]: "sk-openai", openai: "sk-openai" });
  const store = createAppStore(true);
  switchCloudModel(store, { baseUrl: CUSTOM_URL, apiKey: "", model: "m" }, keychain.save);
  expect(inUse(store)).toEqual(["cloud", ""]);
  expect(keychain.entries).toEqual({ openai: "sk-openai" });
});

test("a key left by another provider is not sent to the user's own endpoint after a restart", async () => {
  const stale = { [SHARED]: "sk-openai", openai: "sk-openai" };
  const { store } = await launch(CUSTOM_URL, fakeKeychain(stale), CUSTOM_URL);
  expect(inUse(store)).toEqual(["cloud", ""]);
  // Nor when the provider's own entry is gone, so that nothing shows whose key it was
  const orphan = await launch(CUSTOM_URL, fakeKeychain({ [SHARED]: "sk-openai" }), CUSTOM_URL);
  expect(inUse(orphan.store)).toEqual(["cloud", ""]);
  // The endpoint's own key comes before the one left behind
  const own = await launch(CUSTOM_URL, fakeKeychain({ ...stale, custom: "sk-own" }), CUSTOM_URL);
  expect(inUse(own.store)).toEqual(["cloud", "sk-own"]);
  const known = await launch(DEEPSEEK_URL, fakeKeychain({ ...stale, deepseek: "sk-deep" }));
  expect(inUse(known.store)).toEqual(["cloud", "sk-deep"]);
});

test("a key that an older version kept only in the shared entry still works and gets its own entry", async () => {
  const keychain = fakeKeychain({ [SHARED]: "sk-deep" });
  const { store } = await launch(DEEPSEEK_URL, keychain);
  expect(inUse(store)).toEqual(["cloud", "sk-deep"]);
  expect(store.cloudProviderKeys().deepseek).toBe("sk-deep");
  expect(keychain.entries.deepseek).toBe("sk-deep");
  // Another provider has the same key, so it is not this one's
  const other = await launch(DEEPSEEK_URL, fakeKeychain({ [SHARED]: "sk-openai", openai: "sk-openai" }));
  expect(inUse(other.store)).toEqual(["local", ""]);
});

test("a keychain that does not answer keeps the cloud model in use, and its key arrives later", async () => {
  const keychain = fakeKeychain({ deepseek: "sk-deep", openai: "sk-openai" }, ["deepseek"]);
  const { store, keys, notices } = await launch(DEEPSEEK_URL, keychain);
  expect(inUse(store)).toEqual(["cloud", ""]);
  expect(notices).toEqual([tr("en", "notices.cloudKeyUnreadable")]);
  await keys.readAgain();
  expect(inUse(store)).toEqual(["cloud", ""]);
  // The user may change other keys in the meantime
  store.cloudProviderKeys.set({ openai: "sk-new" });
  keychain.broken = [];
  await keys.readAgain();
  expect(inUse(store)).toEqual(["cloud", "sk-deep"]);
  expect(store.cloudProviderKeys()).toEqual({ openai: "sk-new", deepseek: "sk-deep" });
  expect(notices.length).toBe(1);
});

test("a cloud model whose key is really gone gives way to the local one", async () => {
  const { store, notices } = await launch(DEEPSEEK_URL, fakeKeychain({}));
  expect(inUse(store)).toEqual(["local", ""]);
  expect(notices).toEqual([]);
  // Also when that only turns out at the second try
  const keychain = fakeKeychain({}, ["deepseek"]);
  const late = await launch(DEEPSEEK_URL, keychain);
  expect(inUse(late.store)).toEqual(["cloud", ""]);
  keychain.broken = [];
  await late.keys.readAgain();
  expect(inUse(late.store)).toEqual(["local", ""]);
});

test("a key removed while a local model is in use does not come back after a restart", async () => {
  const keychain = fakeKeychain({ [SHARED]: "sk-deepseek", deepseek: "sk-deepseek" });
  const { store } = await launch(DEEPSEEK_URL, keychain);
  store.routeTarget.set("local");
  expect(replaceKeyInUse(store, "openai", "")).toBe(false);
  expect(store.cloudConfig().apiKey).toBe("sk-deepseek");

  await keychain.save("", "deepseek");
  if (replaceKeyInUse(store, "deepseek", "")) await keychain.save("");
  expect(store.cloudConfig().apiKey).toBe("");

  const next = await launch(DEEPSEEK_URL, keychain);
  expect(next.store.cloudConfig().apiKey).toBe("");
  expect(next.store.cloudProviderKeys().deepseek ?? "").toBe("");
  expect(keychain.entries).toEqual({});
});
