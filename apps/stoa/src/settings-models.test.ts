import { expect, open, type StubResponse, test } from "nsh/test";
import { keyCheckState, recordKeyCheck } from "./components/settings/key-check";

const DEEPSEEK_KEY = "sk-0123456789abcdef";
const openSettings = (network: Record<string, StubResponse> = {}) =>
  open("./settings-models.fixture.tsx", { platform: "macos", width: 860, height: 3000, network });

test("a program that is not signed in offers the sign-in command, and is checked again on return", async () => {
  const app = await openSettings();
  expect(app.shows("text:Connect")).toBe(false);
  await app.press("Copy sign-in command");
  expect(await app.clipboard()).toBe("codex login");
  await app.waitFor("notice Copied: codex login\nPaste it in a terminal and sign in, then come back. Stoa checks again when you return.");
  const before = Number(app.texts().find((t) => t.startsWith("scans "))?.slice(6));
  await app.setLifecycle("inactive");
  await app.setLifecycle("active");
  await app.waitFor(`scans ${before + 1}`);
  await app.press("sign in elsewhere");
  expect(app.shows("text:Connect")).toBe(true);
});

test("local downloads lead to subscriptions and keys", async () => {
  const app = await openSettings();
  expect(app.shows("DeepSeek")).toBe(false);
  await app.press("Set up");
  await app.waitFor("DeepSeek");
});

for (const [status, badge, line] of [
  [200, "Key works", "DeepSeek accepted this key."],
  [401, "Key refused", "DeepSeek refused this key. Make sure it is complete and still valid."],
  [403, "Saved", "Saved, but the key could not be checked. Your first message will show whether it works."],
  [500, "Saved", "Saved, but the key could not be checked. Your first message will show whether it works."],
] as const) {
  test(`a pasted key is checked once with its own provider: ${status}`, async () => {
    const app = await openSettings({
      "GET https://api.deepseek.com/*": { status, body: JSON.stringify({ data: [{ id: "m" }] }) },
    });
    await app.press("text:Cloud providers");
    await app.press("DeepSeek");
    await app.paste("label:DeepSeek API key", { text: DEEPSEEK_KEY });
    await app.waitFor(line);
    expect(app.shows(badge)).toBe(true);
    await app.press("text:Cloud providers");
    expect(app.requests().map((r) => new URL(r.url).host)).toEqual(["api.deepseek.com"]);
  });
}

test("typing a key asks nobody until it is entered, and a custom service needs its own address", async () => {
  const app = await openSettings({
    "GET https://api.deepseek.com/*": { status: 200, body: '{"data":[]}' },
  });
  await app.press("text:Cloud providers");
  await app.press("DeepSeek");
  await app.type("label:DeepSeek API key", "sk-1");
  expect(app.shows("Saved. This key has not been checked yet.")).toBe(true);
  expect(app.requests().length).toBe(0);
  await app.submit("label:DeepSeek API key");
  await app.waitFor("Key works");
  await app.press("Custom (OpenAI-Compatible)");
  await app.paste("label:Custom (OpenAI-Compatible) API key", { text: DEEPSEEK_KEY });
  await app.wait(50);
  expect(app.requests().length).toBe(1);
});

test("a delete button that waits for the second press says so to a screen reader", async () => {
  const app = await openSettings();
  await app.press("label:Delete notes");
  expect(app.shows("label:Delete notes: Really?")).toBe(true);
});

test("only an address known to check keys proves one, and Grok refuses with 400", () => {
  const state = (providerId: string, url: string, answer: { ok: boolean; error?: string }) => {
    const target = { providerId, url, key: "k" };
    recordKeyCheck(target, answer);
    return keyCheckState(target);
  };
  expect(state("openai", "https://api.openai.com/v1", { ok: true })).toBe("accepted");
  expect(state("openai", "https://proxy.example/v1", { ok: true })).toBe("unknown");
  expect(state("custom", "https://openrouter.ai/api/v1", { ok: true })).toBe("unknown");
  expect(state("grok", "https://api.x.ai", { ok: false, error: "HTTP 400" })).toBe("refused");
});

test("a model says in words whether it fits, and a downloaded one offers its missing vision file", async () => {
  const app = await openSettings();
  expect(app.texts().filter((t) => /(Fits|Tight|Too big) \(\d+(\.\d+)? GB\)/.test(t)).length).toBe(4);
  expect(app.shows("Add image reading (0.9 GB)")).toBe(false);
  await app.press("finish a download");
  await app.press("Add image reading (0.9 GB)");
  expect(app.shows("notice download qwen3.5-9b")).toBe(true);
});
