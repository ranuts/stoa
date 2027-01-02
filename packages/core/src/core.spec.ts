import { describe, expect, test } from "bun:test";
import { parseInlineRuns } from "./markdown";
import {
  matchAcpThoughtLevelOption,
  normalizeAcpSessionUpdate,
  selectAcpPermissionOption,
} from "./protocol/acp";
import { createPromptMemory } from "./protocol/prompt-repeats";
import { joinSessionParts, sessionPartsSince } from "./protocol/session-parts";
import { continuesText, heldOf, joinText, type StreamedText, textSince } from "./protocol/streamed-text";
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

  test("isContextOverflowError knows the words of each provider, and no limit that a shorter conversation does not lift", () => {
    for (const said of [
      "Your input exceeds the context window of this model. Please adjust your input and try again.",
      "Please reduce the length of the messages or completion.",
      "The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).",
      "input length and `max_tokens` exceed context limit: 190000 + 20000 > 200000",
      "This model's maximum prompt length is 131072 but the request contains 200000 tokens.",
      "Invalid request: Your request exceeded model token limit: 8192",
      "HTTP 429: context_length_exceeded",
      "Input is too long for requested model.",
      "length of prompt_tokens (9000) must be less than max_seq_len (8192).",
    ]) {
      expect({ said, isOverflow: isContextOverflowError(said) }).toEqual({ said, isOverflow: true });
    }
    for (const said of [
      "max_tokens is too large: 100000. This model supports at most 16384 completion tokens.",
      "'max_tokens' or 'max_completion_tokens' is too large: 8000. This model's maximum context length is 4096 tokens",
      "max_tokens: 100000 > 8192, which is the maximum allowed number of output tokens",
      "HTTP 429: Too many tokens, please wait",
      "Too many tokens, please wait before trying again.",
      "HTTP 413: Request too large for model `m` on tokens per minute (TPM): Limit 6000, Requested 7000",
      "Too many tokens per day (rate_limit_exceeded)",
    ]) {
      expect({ said, isOverflow: isContextOverflowError(said) }).toEqual({ said, isOverflow: false });
    }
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

    const reported = normalizeAcpSessionUpdate({
      sessionUpdate: "tool_call_update",
      toolCallId: "tc-2",
      status: "completed",
      content: [{ type: "diff", path: "/repo/a.ts", oldText: null, newText: "const a = 1;" }],
    });
    expect(reported?.kind).toBe("tool");
    if (reported?.kind === "tool") {
      expect(reported.tool.filePath).toBe("/repo/a.ts");
      expect(reported.tool.edits).toEqual([{ path: "/repo/a.ts", before: "", after: "const a = 1;" }]);
    }
    const editsOf = (oldText: string, newText: string) => {
      const update = normalizeAcpSessionUpdate({
        sessionUpdate: "tool_call_update",
        toolCallId: "tc-3",
        status: "completed",
        content: [{ type: "diff", path: "/repo/b.ts", oldText, newText }],
      });
      return update?.kind === "tool" ? update.tool.edits : undefined;
    };
    // A program may send the whole file; only what differs is kept, with a few lines around it
    const lines = Array.from({ length: 100 }, (_, i) => `line ${i}`);
    const changed = lines.with(50, "new");
    expect(editsOf(lines.join("\n"), changed.join("\n"))).toEqual([
      { path: "/repo/b.ts", before: lines.slice(47, 54).join("\n"), after: changed.slice(47, 54).join("\n") },
    ]);
    expect(editsOf("a", "b".repeat(30_000))).toEqual([{ path: "/repo/b.ts", before: "", after: "" }]);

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

  test("a prompt sent again is known for half an hour, and old ones make room", () => {
    let now = 0;
    const memory = createPromptMemory(() => now);
    memory.add("first");
    now = 29 * 60_000;
    expect([memory.has("first"), memory.has("other")]).toEqual([true, false]);
    now = 31 * 60_000;
    expect(memory.has("first")).toBe(false);
    for (let i = 0; i < 250; i++) memory.add(`p${i}`);
    expect([memory.has("p0"), memory.has("p249")]).toEqual([false, true]);
  });

  test("a growing text arrives in parts, and a part with a gap before it is not shown", () => {
    const text = (content: string, reasoning = "", run = "r1"): StreamedText => ({ msgId: "m", content, reasoning, run });
    const part = textSince(text("Hello world", "why not"), heldOf(text("Hello", "why")));
    expect([part.content, part.reasoning]).toEqual([" world", " not"]);
    expect(joinText(text("Hello", "why"), part)).toEqual(text("Hello world", "why not"));
    // Held a little more than the sender knew
    expect(joinText(text("Hello wo", "why"), part)?.content).toBe("Hello world");
    for (const held of [null, text("Hel", "why"), text("Hello", "why", "r0")]) expect(joinText(held, part)).toBe(null);
    // Another run, or a phone that has more than there is, gets the whole text
    expect(textSince(text("Hello"), { run: "r0", content: 2, reasoning: 0 })).toEqual(text("Hello"));
    expect(textSince(text("Hello"), { run: "r1", content: 9, reasoning: 0 })).toEqual(text("Hello"));
    expect([continuesText(text("a"), text("ab")), continuesText(text("ab"), text("b"))]).toEqual([true, false]);
    // Negative, NaN, or fractional offsets must fall back safely instead of slicing from end
    for (const bad of [-1, -5, Number.NaN, 1.5, Number.POSITIVE_INFINITY]) {
      expect(textSince(text("Hello"), { run: "r1", content: bad, reasoning: 0 })).toEqual(text("Hello"));
      expect(joinText(text("Hello"), { msgId: "m", content: "!", reasoning: "", run: "r1", after: { content: bad, reasoning: 0 } })).toBe(null);
    }
  });

  test("secret-mask rejects spoofed data:image/ prefix, handles trailing hyphen/underscore tokens, and masks redis/https URI creds", () => {
    const pureImg = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    const pureRes = maskSecretsInPayload({ image_url: { url: pureImg } });
    expect(pureRes.image_url.url).toBe(pureImg);

    const spoofed = "data:image/png;base64,AAAA sk-1234567890abcdef1234567890abcdef";
    const spoofRes = maskSecretsInPayload({ content: spoofed });
    expect(spoofRes.content).toContain("[REDACTED_OPENAI_KEY]");
    expect(spoofRes.content).not.toContain("sk-1234567890abcdef");

    // Token ending in '-' followed by space (previously missed by trailing \b)
    const hyphenKey = maskSecretsForCloud("key sk-1234567890abcdef1234567- done");
    expect(hyphenKey.maskedCount).toBe(1);
    expect(hyphenKey.text).toContain("[REDACTED_OPENAI_KEY]");

    const redis = maskSecretsForCloud("cache=rediss://default:s3cr3tp@redis.internal:6379/0");
    expect(redis.maskedCount).toBe(1);
    expect(redis.text).toContain("[REDACTED_URI_CREDENTIAL]");
    expect(redis.text).not.toContain("s3cr3tp");

    const httpsCred = maskSecretsForCloud("git clone https://alice:ghp_secret123@example.com/repo.git");
    expect(httpsCred.maskedCount).toBe(1);
    expect(httpsCred.text).toContain("[REDACTED_URI_CREDENTIAL]");
    expect(httpsCred.text).not.toContain("ghp_secret123");

    const jsonSecrets = maskSecretsForCloud(
      '{"api_key": "my-opaque-secret-1234", "password": "correcthorsebattery", "ok": true}',
    );
    expect(jsonSecrets.maskedCount).toBe(2);
    expect(jsonSecrets.text).not.toContain("my-opaque-secret-1234");
    expect(jsonSecrets.text).not.toContain("correcthorsebattery");
    expect(JSON.parse(jsonSecrets.text)).toEqual({
      api_key: "[REDACTED_ENV_SECRET]",
      password: "[REDACTED_ENV_SECRET]",
      ok: true,
    });
  });

  test("maskSecretsInPayload preserves signed thinking blocks, base64 image data, and provider signature keys", () => {
    const payload = {
      messages: [
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "sk-1234567890abcdef1234567890abcdef", signature: "sig_sk-1234567890abcdef1234567890abcdef" },
            { type: "redacted_thinking", data: "sk-1234567890abcdef1234567890abcdef" },
            { type: "image", source: { type: "base64", media_type: "image/png", data: "AAAA_sk-1234567890abcdef1234567890abcdef" } },
            { type: "text", text: "Leaked key sk-1234567890abcdef1234567890abcdef" },
          ],
          reasoning_details: [{ type: "reasoning.encrypted", data: "enc_sk-1234567890abcdef1234567890abcdef" }],
          extra_content: { thought_signature: "ts_sk-1234567890abcdef1234567890abcdef" },
        },
      ],
    };
    const masked = maskSecretsInPayload(payload);
    const msg = masked.messages[0]!;
    expect(msg.content[0]).toEqual(payload.messages[0]!.content[0]);
    expect(msg.content[1]).toEqual(payload.messages[0]!.content[1]);
    expect(msg.content[2]).toEqual(payload.messages[0]!.content[2]);
    expect((msg.content[3] as { text: string }).text).toContain("[REDACTED_OPENAI_KEY]");
    expect(msg.reasoning_details).toEqual(payload.messages[0]!.reasoning_details);
    expect(msg.extra_content).toEqual(payload.messages[0]!.extra_content);
  });

  test("secret-mask redacts Stripe live/test secret keys and AWS STS ASIA temporary access keys", () => {
    const fakeStripeLive = ["sk", "live", "51AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("_");
    const stripeLive = maskSecretsForCloud(`STRIPE=${fakeStripeLive}`);
    expect(stripeLive.maskedCount).toBe(1);
    expect(stripeLive.text).toContain("[REDACTED_STRIPE_KEY]");
    expect(stripeLive.text).not.toContain(fakeStripeLive);

    const fakeStripeTest = ["sk", "test", "51AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("_");
    const stripeTest = maskSecretsForCloud(`STRIPE=${fakeStripeTest}`);
    expect(stripeTest.maskedCount).toBe(1);
    expect(stripeTest.text).toContain("[REDACTED_STRIPE_KEY]");

    const fakeAwsSts = ["ASIA", "IOSFODNN7EXAMPLE"].join("");
    const awsSts = maskSecretsForCloud(`AWS_ACCESS_KEY_ID=${fakeAwsSts}`);
    expect(awsSts.maskedCount).toBe(1);
    expect(awsSts.text).toContain("[REDACTED_AWS_ACCESS_KEY]");
    expect(awsSts.text).not.toContain(fakeAwsSts);
  });

  test("sessionPartsSince structural diff matches round-trip without JSON.stringify overhead", () => {
    const before = [
      {
        id: "s1",
        title: "First",
        messages: [
          {
            id: "m1",
            role: "user" as const,
            content: "hello",
          },
          {
            id: "m2",
            role: "assistant" as const,
            content: "hi",
            toolCalls: [
              { id: "t1", name: "read_text_file", args: "{}", status: "done" as const, result: "ok" },
            ],
          },
        ],
      },
      {
        id: "s2",
        title: "Unchanged",
        messages: [{ id: "m3", role: "user" as const, content: "stay" }],
      },
    ];
    const now = [
      {
        id: "s1",
        title: "First",
        messages: [
          { id: "m1", role: "user" as const, content: "hello" },
          {
            id: "m2",
            role: "assistant" as const,
            content: "hi updated",
            toolCalls: [
              { id: "t1", name: "read_text_file", args: "{}", status: "done" as const, result: "ok" },
              { id: "t2", name: "search_workspace", args: "{\"q\":\"a\"}", status: "running" as const },
            ],
          },
        ],
      },
      {
        id: "s2",
        title: "Unchanged",
        messages: [{ id: "m3", role: "user" as const, content: "stay" }],
      },
    ];
    const parts = sessionPartsSince("rev-1", before, now);
    expect(parts.sessions[1]).toBe("s2");
    const s1Part = parts.sessions[0];
    expect(typeof s1Part).toBe("object");
    if (typeof s1Part === "object") {
      expect(s1Part.messages[0]).toBe("m1");
      const m2Part = s1Part.messages[1];
      expect(typeof m2Part).toBe("object");
      if (typeof m2Part === "object") {
        expect(m2Part.toolCalls?.[0]).toBe("t1");
        expect(typeof m2Part.toolCalls?.[1]).toBe("object");
      }
    }
    expect(joinSessionParts(before, parts)).toEqual(now);
  });
});
