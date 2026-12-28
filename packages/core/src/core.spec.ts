import { describe, expect, test } from "bun:test";
import { isContextOverflowError, maskSecretsForCloud, maskSecretsInPayload } from "./secret-mask";

describe("@stoa/core pure package", () => {
  test("maskSecretsForCloud redacts API keys, PEM blocks (incl. ED25519/PKCS8), and tokens without touching normal prose", () => {
    const res = maskSecretsForCloud("key=sk-1234567890abcdef1234567890abcdef and ok");
    expect(res.maskedCount).toBe(1);
    expect(res.text).toContain("[REDACTED_OPENAI_KEY]");
    expect(res.text).not.toContain("sk-1234567890abcdef");

    const ed = maskSecretsForCloud(
      "-----BEGIN ED25519 PRIVATE KEY-----\nabc123\n-----END ED25519 PRIVATE KEY-----",
    );
    expect(ed.maskedCount).toBe(1);
    expect(ed.text).toBe("[REDACTED_PRIVATE_KEY]");

    const pkcs8 = maskSecretsForCloud(
      "-----BEGIN PKCS8 PRIVATE KEY-----\nxyz789\n-----END PKCS8 PRIVATE KEY-----",
    );
    expect(pkcs8.maskedCount).toBe(1);
    expect(pkcs8.text).toBe("[REDACTED_PRIVATE_KEY]");

    const ant = maskSecretsForCloud("token sk-ant-api03-1234567890abcdef123456");
    expect(ant.maskedCount).toBe(1);
    expect(ant.text).toContain("[REDACTED_OPENAI_KEY]");
  });

  test("maskSecretsInPayload recursively masks nested fields while preserving data:image URIs", () => {
    const out = maskSecretsInPayload({
      image: "data:image/png;base64,sk-1234567890abcdef1234567890abcdef",
      messages: [{ content: "Authorization: Bearer 1234567890abcdefghij12345" }],
    }) as { image: string; messages: Array<{ content: string }> };
    expect(out.image).toStartWith("data:image/png;base64,");
    expect(out.messages[0].content).toBe("Authorization: Bearer [REDACTED_BEARER_TOKEN]");
  });

  test("isContextOverflowError detects canonical local & cloud context limit errors", () => {
    expect(isContextOverflowError("request exceeds the available context size")).toBe(true);
    expect(isContextOverflowError("context_length_exceeded")).toBe(true);
    expect(isContextOverflowError("network timeout")).toBe(false);
  });
});
