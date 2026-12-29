import { describe, expect, test } from "bun:test";
import { parseInlineRuns } from "./markdown";
import {
  matchAcpModeId,
  matchAcpThoughtLevelOption,
  normalizeAcpSessionUpdate,
  selectAcpPermissionOption,
} from "./protocol/acp";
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

  test("maskSecretsForCloud hides the values of an env file, however short, and also in grep output", () => {
    const secrets = [
      "DB_PASS=hunter2",
      "JWT_SECRET=abc.def.ghi",
      "STRIPE_SECRET='whsec_0123456789abcdef0123'",
      "TOKEN=glpat-0123456789abcdefghij",
      "./.env:3:export ADMIN_PASSWORD=Summer(2024)",
      'API_KEY="two words"',
      "API_KEY=SG.abcdef12.ghijkl34",
      "password: correcthorsebattery",
      "DB_PASSWORD=$ecretPassw0rd123",
      "ACCESS_TOKEN=123456789012345678",
      'password: "$uperSecret12345"',
      "password: Tr0ub4dor(3)xyz",
      "password: <Str0ngPassw0rd!!>",
      "password: Summerholiday(2024",
    ];
    for (const line of secrets) {
      const value = line.slice(line.search(/=|: /) + 1).replace(/["' ]/g, "");
      const masked = maskSecretsForCloud(line).text;
      expect(masked).toContain("[REDACTED_");
      expect(masked.replace(/["' ]/g, "")).not.toContain(value);
    }
  });

  test("maskSecretsForCloud leaves code that only refers to a secret as it is", () => {
    const code = [
      "const API_KEY = process.env.OPENAI_API_KEY;",
      "password: z.string().min(8),",
      "apiKey: this.config.credentials,",
      "API_KEY=$OPENAI_API_KEY make",
      "PASSWORD=${DB_PASSWORD}",
      "const ACCESS_TOKEN = await(loadToken())",
      "password: hash(input.password, salt)",
      'password: crypto.randomBytes(32).toString("hex"),',
      "PASSWORD=<your password>",
      "PWD=/Users/me/project",
      "const MAX_TOKEN=4096",
      'if (TOKEN==other) return',
      "MAX_TOKENS=4096 COMPASS=north BYPASS=true",
    ];
    for (const line of code) expect(maskSecretsForCloud(line)).toEqual({ text: line, maskedCount: 0 });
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

  test("ACP v1 protocol helpers normalize updates, map permission options, and match modes", () => {
    expect(
      normalizeAcpSessionUpdate({
        sessionUpdate: "agent_message_chunk",
        content: { type: "text", text: "Hello ACP" },
      }),
    ).toEqual({ kind: "content", text: "Hello ACP" });

    expect(
      normalizeAcpSessionUpdate({
        sessionUpdate: "agent_thought_chunk",
        content: { type: "text", text: "Reasoning..." },
      }),
    ).toEqual({ kind: "reasoning", text: "Reasoning..." });

    const toolStart = normalizeAcpSessionUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "tc-1",
      title: "Edit App.tsx",
      kind: "edit",
      locations: [{ path: "/repo/App.tsx" }],
      rawInput: { path: "/repo/App.tsx" },
    });
    expect(toolStart?.kind).toBe("tool");
    if (toolStart?.kind === "tool") {
      expect(toolStart.tool.phase).toBe("start");
      expect(toolStart.tool.filePath).toBe("/repo/App.tsx");
      expect(toolStart.tool.isEdit).toBe(true);
    }

    const plan = normalizeAcpSessionUpdate({
      sessionUpdate: "plan",
      entries: [
        { content: "Inspect tests", status: "completed" },
        { content: "Patch parser", status: "in_progress" },
      ],
    });
    expect(plan).toEqual({
      kind: "plan",
      entries: [
        { title: "Inspect tests", status: "done" },
        { title: "Patch parser", status: "in_progress" },
      ],
    });

    const opts = [
      { optionId: "opt-once", name: "Allow once", kind: "allow_once" },
      { optionId: "opt-always", name: "Allow always", kind: "allow_always" },
      { optionId: "opt-reject", name: "Reject", kind: "reject_once" },
    ];
    expect(selectAcpPermissionOption(opts, "allow-once")).toBe("opt-once");
    expect(selectAcpPermissionOption(opts, "allow-session")).toBe("opt-always");
    expect(selectAcpPermissionOption(opts, "deny")).toBe("opt-reject");

    const modes = [
      { id: "plan", name: "Plan" },
      { id: "default", name: "Default" },
      { id: "accept-edits", name: "Accept Edits" },
    ];
    expect(matchAcpModeId("readonly", modes)).toBe("plan");
    expect(matchAcpModeId("ask", modes)).toBe("default");
    expect(matchAcpModeId("auto", modes)).toBe("accept-edits");
    expect(matchAcpModeId("auto", [{ id: "auto", name: "Auto" }])).toBe("auto");
    // Automatic follows the agent's own setting; a limit chosen in Stoa does not
    const own = [...modes, { id: "auto", name: "Auto" }];
    expect(matchAcpModeId("auto", own, "auto")).toBe("auto");
    expect(matchAcpModeId("auto", own, "default")).toBe("default");
    expect(matchAcpModeId("auto", own, "gone")).toBe("accept-edits");
    expect(matchAcpModeId("ask", own, "auto")).toBe("default");
    expect(matchAcpModeId("readonly", own, "auto")).toBe("plan");
    // "own" is the user's setting itself; unknown, it falls back to asking
    expect(matchAcpModeId("own", own, "auto")).toBe("auto");
    expect(matchAcpModeId("own", own, undefined)).toBe("default");

    const cfgOpts = [
      {
        id: "thought_level",
        category: "thought_level",
        options: [
          { value: "low", name: "Low" },
          { value: "medium", name: "Medium" },
          { value: "high", name: "High" },
        ],
      },
    ];
    expect(matchAcpThoughtLevelOption("high", cfgOpts)).toEqual({
      configId: "thought_level",
      value: "high",
    });
    expect(matchAcpThoughtLevelOption("xhigh", cfgOpts)).toEqual({
      configId: "thought_level",
      value: "high",
    });
    // Where thinking cannot be turned off, the user's own level comes back, never the lowest one
    expect(matchAcpThoughtLevelOption("none", cfgOpts)).toBe(null);
    expect(matchAcpThoughtLevelOption("none", cfgOpts, "medium")).toEqual({
      configId: "thought_level",
      value: "medium",
    });
    expect(
      matchAcpThoughtLevelOption("none", [
        {
          id: "thought_level",
          category: "thought_level",
          options: [
            { value: "off", name: "Off" },
            { value: "high", name: "High" },
          ],
        },
      ]),
    ).toEqual({
      configId: "thought_level",
      value: "off",
    });

    const namedTool = normalizeAcpSessionUpdate({
      sessionUpdate: "tool_call",
      toolCallId: "tc-2",
      name: "run_command",
      title: "ls -la /very/long/command/line",
      rawInput: { CommandLine: "ls -la" },
    });
    expect(namedTool?.kind).toBe("tool");
    if (namedTool?.kind === "tool") {
      expect(namedTool.tool.name).toBe("run_command");
    }
  });

  test("parseInlineRuns unwraps inline code and links nested inside bold/italic spans", () => {
    expect(parseInlineRuns("**`@stoa/app`**")).toEqual([{ type: "code", text: "@stoa/app" }]);
    expect(parseInlineRuns("**[apps/stoa](file:///x)**")).toEqual([
      { type: "link", text: "apps/stoa", url: "file:///x" },
    ]);
    expect(parseInlineRuns("**hello `world`!**")).toEqual([
      { type: "bold", text: "hello " },
      { type: "code", text: "world" },
      { type: "bold", text: "!" },
    ]);
    expect(parseInlineRuns("**plain bold**")).toEqual([{ type: "bold", text: "plain bold" }]);
  });
});
