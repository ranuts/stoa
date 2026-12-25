import { describe, expect, test } from "nsh/test";
import { CLOUD_PROVIDERS, detectCloudProvider } from "./cloud-presets";
import { EMBEDDED_GATEWAY_SCRIPT } from "./gateway";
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
    expect(isFailoverEligibleError("Cloud API HTTP 401: invalid api key")).toBe(false);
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

  test("embedded local gateway supports /v1/messages Anthropic protocol and x-api-key auth", () => {
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain('url.startsWith("/v1/messages")');
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain('req.headers["x-api-key"]');
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("content_block_delta");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("tool_use");
  });
});
