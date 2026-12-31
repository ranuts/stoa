import { isContextOverflowError } from "../secret-mask";
import { describe, expect, test } from "nsh/test";
import { CLOUD_PROVIDERS, detectCloudProvider, quickModels } from "./cloud-presets";
import {
  buildCompliantFailoverCandidates,
  getProviderFailoverOrder,
  getProviderHealth,
  isFailoverEligibleError,
  isProviderCoolingDown,
  recordProviderFailure,
  recordProviderSuccess,
  resetProviderPoolForTests,
  setProviderFailoverOrder,
} from "./provider-pool";

describe("Compliant multi-provider pool, presets & gateway translation", () => {
  test("detectCloudProvider recognizes OpenRouter, GLM Coding Plan, Kimi Code, and Local Gateway", () => {
    expect(detectCloudProvider("https://openrouter.ai/api/v1")?.id).toBe("openrouter");
    expect(detectCloudProvider("https://open.bigmodel.cn/api/coding/paas/v4")?.id).toBe("glm");
    expect(detectCloudProvider("https://api.moonshot.cn/v1")?.id).toBe("kimi");
    expect(detectCloudProvider("http://127.0.0.1:11434/v1")?.id).toBe("local-gateway");

    const openrouter = CLOUD_PROVIDERS.find((p) => p.id === "openrouter");
    expect(openrouter?.supportsOAuth).toBe(true);
    const localGw = CLOUD_PROVIDERS.find((p) => p.id === "local-gateway");
    expect(localGw?.allowEmptyKey).toBe(true);
  });

  test("isFailoverEligibleError matches 429/5xx/quota/network errors and ignores 401 auth errors", () => {
    expect(isFailoverEligibleError("Cloud API HTTP 429: rate limit exceeded")).toBe(true);
    expect(isFailoverEligibleError("Anthropic API HTTP 529: overloaded")).toBe(true);
    expect(isFailoverEligibleError("insufficient_quota on billing account")).toBe(true);
    expect(isFailoverEligibleError("fetch failed: ECONNREFUSED")).toBe(true);
    expect(isFailoverEligibleError("Cloud API timed out: no answer for 240s")).toBe(true);
    expect(isFailoverEligibleError("Stream stalled: no data received for 90s")).toBe(true);
    expect(isFailoverEligibleError("Cloud API HTTP 401: invalid api key")).toBe(false);
    expect(isFailoverEligibleError("Cloud API HTTP 400: max_tokens is over 500 for this network")).toBe(false);
    expect(isFailoverEligibleError("Anthropic API HTTP 400: Your credit balance is too low")).toBe(true);
    expect(isFailoverEligibleError("Cloud API HTTP 401: invalid api key, see quota page")).toBe(false);
    expect(isFailoverEligibleError("Cloud API HTTP 400: max_tokens limit reached")).toBe(false);
    expect(isFailoverEligibleError("Cloud API HTTP 403: usage limit exceeded")).toBe(true);
    expect(isFailoverEligibleError("Cloud API HTTP 403: rate limit page is not for this key")).toBe(false);
  });

  test("buildCompliantFailoverCandidates orders configured backup providers and skips cooling-down ones", () => {
    resetProviderPoolForTests();
    const now = 1_700_000_000_000;

    // DeepSeek hits 429 -> enters 60s cooldown
    const cd = recordProviderFailure("deepseek", "Cloud API HTTP 429: rate limit", now);
    expect(cd).toBe(60_000);
    expect(isProviderCoolingDown("deepseek", now + 10_000)).toBe(true);

    const candidates = buildCompliantFailoverCandidates({
      primaryBaseUrl: "https://openrouter.ai/api/v1",
      primaryModel: "anthropic/claude-sonnet-4",
      providerKeys: {
        openrouter: "sk-or-1",
        deepseek: "sk-ds-1",
        glm: "zhipu-key-1",
        kimi: "sk-kimi-1",
      },
      now: now + 10_000,
    });

    // Primary (openrouter) and cooling-down (deepseek) are excluded; glm and kimi remain
    expect(candidates.map((c) => c.providerId)).toEqual(["glm", "kimi"]);

    // After cooldown expires, deepseek is eligible again
    const afterCooldown = buildCompliantFailoverCandidates({
      primaryBaseUrl: "https://openrouter.ai/api/v1",
      primaryModel: "anthropic/claude-sonnet-4",
      providerKeys: {
        openrouter: "sk-or-1",
        deepseek: "sk-ds-1",
        glm: "zhipu-key-1",
      },
      now: now + 65_000,
    });
    expect(afterCooldown.map((c) => c.providerId)).toEqual(["deepseek", "glm"]);
  });

  test("setProviderFailoverOrder customizes backup provider priority and resets cleanly", () => {
    resetProviderPoolForTests();
    setProviderFailoverOrder(["kimi", "glm"]);
    expect(getProviderFailoverOrder()).toEqual(["kimi", "glm"]);

    const candidates = buildCompliantFailoverCandidates({
      primaryBaseUrl: "https://openrouter.ai/api/v1",
      primaryModel: "anthropic/claude-sonnet-4",
      providerKeys: {
        openrouter: "sk-or-1",
        deepseek: "sk-ds-1",
        glm: "zhipu-key-1",
        kimi: "sk-kimi-1",
      },
      now: 1_700_000_000_000,
    });
    expect(candidates.map((c) => c.providerId)).toEqual(["kimi", "glm", "deepseek"]);

    resetProviderPoolForTests();
    expect(getProviderFailoverOrder()).toEqual([]);
  });

  test("recordProviderSuccess tracks daily requests, output tokens, and clears cooldown", () => {
    resetProviderPoolForTests();
    const now = 1_700_000_000_000;
    recordProviderFailure("glm", "HTTP 503", now);
    expect(isProviderCoolingDown("glm", now + 1000)).toBe(true);

    recordProviderSuccess("glm", { wallMs: 820, predictedN: 350 }, now + 2000);
    const st = getProviderHealth("glm", now + 2000);
    expect(st.cooldownUntil).toBe(0);
    expect(st.requestsToday).toBe(1);
    expect(st.outputTokensToday).toBe(350);
    expect(st.lastLatencyMs).toBe(820);
  });
});

test("a short model list keeps the one in use and the known ones, however many a provider offers", () => {
  const openrouter = CLOUD_PROVIDERS.find((p) => p.id === "openrouter");
  if (!openrouter) throw new Error("no OpenRouter preset");
  const known = openrouter.models[0];
  const fetched = [...Array.from({ length: 300 }, (_, i) => `vendor/model-${i}`), known];
  const quick = quickModels(openrouter, fetched, "vendor/model-250");
  expect(quick.slice(0, 2)).toEqual(["vendor/model-250", known]);
  expect(quick.length).toBe(8);
});

test("a Claude request that is too long is known as such", () => {
  expect(isContextOverflowError("prompt is too long: 1204000 tokens > 1000000 maximum")).toBe(true);
});
