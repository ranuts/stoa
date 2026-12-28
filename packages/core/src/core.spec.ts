import { describe, expect, test } from "bun:test";
import { isContextOverflowError, maskSecretsForCloud } from "./secret-mask";

describe("@stoa/core pure package", () => {
  test("maskSecretsForCloud redacts API keys and tokens without touching normal prose", () => {
    const res = maskSecretsForCloud("key=sk-1234567890abcdef1234567890abcdef and ok");
    expect(res.maskedCount).toBe(1);
    expect(res.text).toContain("[REDACTED_OPENAI_KEY]");
    expect(res.text).not.toContain("sk-1234567890abcdef");
  });

  test("isContextOverflowError detects canonical local & cloud context limit errors", () => {
    expect(isContextOverflowError("request exceeds the available context size")).toBe(true);
    expect(isContextOverflowError("context_length_exceeded")).toBe(true);
    expect(isContextOverflowError("network timeout")).toBe(false);
  });
});
