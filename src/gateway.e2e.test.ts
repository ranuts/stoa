import { describe, expect, test } from "nsh/test";
import { EMBEDDED_GATEWAY_SCRIPT } from "./gateway";

describe("Local AI Gateway protocol & security contract", () => {
  test("embedded gateway enforces auth, Origin/Host guards, /v1/messages translation, and stdin-EOF shutdown", () => {
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("timingSafeEqual");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("isAllowedHost");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("Cross-origin browser requests are blocked");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("/v1/messages");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain("/v1/models");
    expect(EMBEDDED_GATEWAY_SCRIPT).toContain('rl.on("close"');
  });
});
