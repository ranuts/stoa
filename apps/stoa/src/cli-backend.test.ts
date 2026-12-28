import { describe, expect, test } from "nsh/test";
import {
  buildCliConversationPrompt,
  buildCliSpawnArgs,
  parseAgyModelsOutput,
  parseAgyStreamLine,
  parseClaudeAuthStatusOutput,
  parseClaudeStreamLine,
  parseCliBaseUrl,
  parseCodexLoginStatusOutput,
  parseCodexModelsCache,
  parseCodexStreamLine,
  parseGeminiModelsOutput,
  parseGeminiStreamLine,
} from "./cli-backend";
import { detectCloudProvider } from "./inference/cloud-presets";
import {
  buildCompliantFailoverCandidates,
  isFailoverEligibleError,
  resetProviderPoolForTests,
} from "./inference/provider-pool";

describe("Official CLI subprocess backends (Route B: claude / codex / gemini)", () => {
  test("parses cli:// URLs and maps them to built-in cli-agent presets", () => {
    expect(parseCliBaseUrl("cli://claude")).toBe("claude");
    expect(parseCliBaseUrl("cli://codex")).toBe("codex");
    expect(parseCliBaseUrl("cli://gemini")).toBe("gemini");
    expect(parseCliBaseUrl("https://api.openai.com")).toBeNull();
    expect(parseCliBaseUrl("http://127.0.0.1:11434/v1")).toBeNull();

    expect(detectCloudProvider("cli://claude")?.id).toBe("claude-cli");
    expect(detectCloudProvider("cli://codex")?.id).toBe("codex-cli");
    expect(detectCloudProvider("cli://gemini")?.id).toBe("gemini-cli");
  });

  test("formats multi-turn Stoa history into a self-contained stateless CLI prompt", () => {
    const prompt = buildCliConversationPrompt(
      [
        { id: "1", role: "user", content: "What is 2+2?" },
        { id: "2", role: "assistant", content: "4" },
        { id: "3", role: "user", content: "Multiply by 3" },
      ],
      "Be concise.",
    );
    expect(prompt).toContain("[System Instructions]\nBe concise.");
    expect(prompt).toContain("[Conversation History]");
    expect(prompt).toContain("User:\nWhat is 2+2?");
    expect(prompt).toContain("Assistant:\n4");
    expect(prompt).toContain("[Current User Message]\nMultiply by 3");
  });

  test("builds safe argv arrays for claude, codex, and gemini respecting permissionMode and workspaceDir", () => {
    const claudeSpec = buildCliSpawnArgs({
      agent: "claude",
      binaryPath: "/opt/homebrew/bin/claude",
      model: "sonnet",
      systemPrompt: "Use TS",
      prompt: "Hello",
      workspaceDir: "/tmp/repo",
      permissionMode: "readonly",
    });
    expect(claudeSpec.args).toContain("-p");
    expect(claudeSpec.args).toContain("--no-session-persistence");
    expect(claudeSpec.args).toContain("--include-partial-messages");
    expect(claudeSpec.args).toContain("plan");
    expect(claudeSpec.args).toContain("--add-dir");
    expect(claudeSpec.args).toContain("/tmp/repo");
    expect(claudeSpec.stdinText).toBe("Hello");

    const codexSpec = buildCliSpawnArgs({
      agent: "codex",
      binaryPath: "/opt/homebrew/bin/codex",
      model: "gpt-5.4",
      prompt: "Fix tests",
      workspaceDir: "/tmp/repo",
      permissionMode: "auto",
    });
    expect(codexSpec.args[0]).toBe("exec");
    expect(codexSpec.args).toContain("--json");
    expect(codexSpec.args).toContain("--ephemeral");
    expect(codexSpec.args).toContain("workspace-write");
    expect(codexSpec.args).toContain("-C");
    expect(codexSpec.args[codexSpec.args.length - 1]).toBe("-");

    const geminiSpec = buildCliSpawnArgs({
      agent: "gemini",
      binaryPath: "/usr/local/bin/gemini",
      model: "gemini-2.5-pro",
      prompt: "Summarize",
    });
    expect(geminiSpec.args).toContain("--output-format");
    expect(geminiSpec.args).toContain("stream-json");
    expect(geminiSpec.args).toContain("gemini-2.5-pro");
  });

  test("parses Claude, Codex, and Gemini stream-json events including deltas, reasoning, usage, and errors", () => {
    const claudeDelta = parseClaudeStreamLine(
      JSON.stringify({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text: "Hello " } },
      }),
    );
    expect(claudeDelta?.contentDelta).toBe("Hello ");

    const claudeThinking = parseClaudeStreamLine(
      JSON.stringify({
        type: "stream_event",
        event: {
          type: "content_block_delta",
          delta: { type: "thinking_delta", thinking: "Step 1" },
        },
      }),
    );
    expect(claudeThinking?.reasoningDelta).toBe("Step 1");

    const claudeResult = parseClaudeStreamLine(
      JSON.stringify({
        type: "result",
        is_error: false,
        result: "Hello world",
        usage: { input_tokens: 120, output_tokens: 45 },
      }),
    );
    expect(claudeResult?.finalContent).toBe("Hello world");
    expect(claudeResult?.promptTokens).toBe(120);
    expect(claudeResult?.outputTokens).toBe(45);

    const codexReasoning = parseCodexStreamLine(
      JSON.stringify({
        type: "item.completed",
        item: { type: "reasoning", text: "Checking files" },
      }),
    );
    expect(codexReasoning?.reasoningDelta).toContain("Checking files");

    const codexMsg = parseCodexStreamLine(
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: "All tests pass." },
      }),
    );
    expect(codexMsg?.finalContent).toBe("All tests pass.");

    const codexUsage = parseCodexStreamLine(
      JSON.stringify({
        type: "turn.completed",
        usage: { input_tokens: 500, output_tokens: 80 },
      }),
    );
    expect(codexUsage?.outputTokens).toBe(80);

    const geminiDelta = parseGeminiStreamLine(
      JSON.stringify({
        type: "message",
        role: "assistant",
        delta: true,
        content: "Hi from Gemini",
      }),
    );
    expect(geminiDelta?.contentDelta).toBe("Hi from Gemini");
  });

  test("subscription usage limits trigger compliant failover between CLI and API backups", () => {
    resetProviderPoolForTests();
    expect(isFailoverEligibleError("Claude Code CLI: You hit your usage limit")).toBe(true);
    expect(isFailoverEligibleError("OpenAI Codex CLI: rate limit reached")).toBe(true);

    const candidates = buildCompliantFailoverCandidates({
      primaryBaseUrl: "cli://claude",
      primaryModel: "sonnet",
      providerKeys: {
        "claude-cli": "cli-session",
        "codex-cli": "cli-session",
        openrouter: "sk-or-1",
      },
      providerUrls: {
        "claude-cli": "cli://claude",
        "codex-cli": "cli://codex",
      },
    });
    expect(candidates.map((c) => c.providerId)).toEqual(["codex-cli", "openrouter"]);
  });

  test("supports Claude --resume / session_id extraction and image attachments across CLI backends", () => {
    const resumeSpec = buildCliSpawnArgs({
      agent: "claude",
      binaryPath: "/opt/homebrew/bin/claude",
      model: "sonnet",
      prompt: "Follow-up",
      resumeSessionId: "sess_abc123",
      persistSession: true,
      imagePaths: ["/tmp/stoa-img-1.png"],
    });
    expect(resumeSpec.args).toContain("--resume");
    expect(resumeSpec.args).toContain("sess_abc123");
    expect(resumeSpec.args).not.toContain("--no-session-persistence");
    expect(resumeSpec.args).toContain("--add-dir");
    expect(resumeSpec.stdinText).toContain("/tmp/stoa-img-1.png");

    const initEvt = parseClaudeStreamLine(
      JSON.stringify({ type: "system", subtype: "init", session_id: "sess_xyz789" }),
    );
    expect(initEvt?.sessionId).toBe("sess_xyz789");

    const codexImgSpec = buildCliSpawnArgs({
      agent: "codex",
      binaryPath: "/opt/homebrew/bin/codex",
      model: "gpt-5.4",
      prompt: "Describe image",
      imagePaths: ["/tmp/a.png", "/tmp/b.jpg"],
    });
    const iFlags = codexImgSpec.args.filter((a) => a === "-i");
    expect(iFlags.length).toBe(2);
    expect(codexImgSpec.args).toContain("/tmp/a.png");
    expect(codexImgSpec.args).toContain("/tmp/b.jpg");

    const codexResumeSpec = buildCliSpawnArgs({
      agent: "codex",
      binaryPath: "/opt/homebrew/bin/codex",
      model: "gpt-5.4",
      prompt: "Next step",
      resumeSessionId: "thr_codex_99",
      persistSession: true,
    });
    expect(codexResumeSpec.args.slice(0, 3)).toEqual(["exec", "resume", "thr_codex_99"]);
    expect(codexResumeSpec.args).not.toContain("--ephemeral");

    const codexThreadEvt = parseCodexStreamLine(
      JSON.stringify({ type: "thread.started", thread_id: "thr_codex_99" }),
    );
    expect(codexThreadEvt?.sessionId).toBe("thr_codex_99");

    const geminiResumeSpec = buildCliSpawnArgs({
      agent: "gemini",
      binaryPath: "/usr/local/bin/gemini",
      model: "gemini-2.5-pro",
      prompt: "Continue",
      resumeSessionId: "gem_sess_42",
    });
    expect(geminiResumeSpec.args).toContain("--resume");
    expect(geminiResumeSpec.args).toContain("gem_sess_42");

    const geminiInitEvt = parseGeminiStreamLine(
      JSON.stringify({ type: "init", session_id: "gem_sess_42" }),
    );
    expect(geminiInitEvt?.sessionId).toBe("gem_sess_42");
  });

  test("parses official CLI auth status outputs and local Codex models_cache.json without reading secrets", () => {
    const claudeOk = parseClaudeAuthStatusOutput(
      JSON.stringify({
        loggedIn: true,
        email: "dev@example.com",
        subscriptionType: "max",
      }),
    );
    expect(claudeOk.authStatus).toBe("ready");
    expect(claudeOk.accountLabel).toBe("Max · dev@example.com");

    const claudeNo = parseClaudeAuthStatusOutput(JSON.stringify({ loggedIn: false }));
    expect(claudeNo.authStatus).toBe("needs_login");

    expect(parseCodexLoginStatusOutput(1, "Not logged in").authStatus).toBe("needs_login");
    const codexOk = parseCodexLoginStatusOutput(0, "Logged in using ChatGPT");
    expect(codexOk.authStatus).toBe("ready");
    expect(codexOk.accountLabel).toBe("ChatGPT");

    const models = parseCodexModelsCache(
      JSON.stringify({
        models: [
          { slug: "gpt-5.4", visibility: "list" },
          { slug: "hidden-internal", visibility: "hide" },
          { slug: "gpt-5.3-codex", visibility: "list" },
        ],
      }),
    );
    expect(models).toEqual(["gpt-5.4", "gpt-5.3-codex"]);
  });

  test("parses live Gemini CLI model lists (JSON and plain text) and passes reasoningEffort to Claude/Codex CLIs", () => {
    const jsonModels = parseGeminiModelsOutput(
      `Loaded cached credentials.\n[{"modelId":"auto"},{"id":"gemini-2.5-pro"},{"modelId":"gemini-3.5-flash"}]`,
    );
    expect(jsonModels).toEqual(["auto", "gemini-2.5-pro", "gemini-3.5-flash"]);

    const textModels = parseGeminiModelsOutput(
      "Loaded cached credentials.\nAvailable Gemini Models:\n\nauto (Auto)\n  Description: Auto\n\ngemini-2.5-pro (gemini-2.5-pro)\n  Context limit: 1M\n",
    );
    expect(textModels).toEqual(["auto", "gemini-2.5-pro"]);

    const claudeEffort = buildCliSpawnArgs({
      agent: "claude",
      binaryPath: "/opt/homebrew/bin/claude",
      model: "opus",
      prompt: "Analyze",
      reasoningEffort: "xhigh",
    });
    expect(claudeEffort.args).toContain("--effort");
    expect(claudeEffort.args).toContain("xhigh");

    const codexEffort = buildCliSpawnArgs({
      agent: "codex",
      binaryPath: "/opt/homebrew/bin/codex",
      model: "gpt-5.4",
      prompt: "Analyze",
      reasoningEffort: "high",
    });
    expect(codexEffort.args).toContain("-c");
    expect(codexEffort.args).toContain("model_reasoning_effort=high");
  });

  test("supports Antigravity (agy) CLI driver: URL parsing, live models, spawn args, and stream-json", () => {
    expect(parseCliBaseUrl("cli://agy")).toBe("agy");
    const models = parseAgyModelsOutput(
      "\r⠋ Fetching available models...\r\nFailed to connect to server\ngemini-4-neon-high\tGemini Neon (High)\nclaude-opus-5-5-high\tClaude Opus 5.5 (High)\nsingle-slug-model\n",
    );
    expect(models).toEqual(["gemini-4-neon-high", "claude-opus-5-5-high", "single-slug-model"]);

    const spec = buildCliSpawnArgs({
      agent: "agy",
      binaryPath: "/Users/me/.local/bin/agy",
      model: "gemini-4-neon-high",
      prompt: "Summarize diff",
      workspaceDir: "/Users/me/repo",
      permissionMode: "ask",
      reasoningEffort: "xhigh",
      resumeSessionId: "conv-123",
    });
    expect(spec.args).toContain("--input-format");
    expect(spec.args).toContain("text");
    expect(spec.args).toContain("--output-format");
    expect(spec.args).toContain("stream-json");
    expect(spec.args).toContain("--model");
    expect(spec.args).toContain("gemini-4-neon-high");
    expect(spec.args).toContain("--effort");
    expect(spec.args).toContain("xhigh");
    expect(spec.args).toContain("--mode");
    expect(spec.args).toContain("plan");
    expect(spec.args).toContain("--resume");
    expect(spec.args).toContain("conv-123");
    expect(spec.args).toContain("--add-dir");
    expect(spec.args).toContain("/Users/me/repo");
    expect(spec.stdinText).toBe("Summarize diff");

    const autoSpec = buildCliSpawnArgs({
      agent: "agy",
      binaryPath: "/Users/me/.local/bin/agy",
      prompt: "Apply patch",
      permissionMode: "auto",
    });
    expect(autoSpec.args).toContain("accept-edits");

    const initEvt = parseAgyStreamLine(
      JSON.stringify({ event: "init", conversation_id: "conv-123" }),
    );
    expect(initEvt?.sessionId).toBe("conv-123");

    const deltaEvt = parseAgyStreamLine(
      JSON.stringify({
        event: "step_update",
        step_update: {
          conversation_id: "conv-123",
          text_delta: "Hello",
          usage: { input_tokens: 100, output_tokens: 12 },
        },
      }),
    );
    expect(deltaEvt?.contentDelta).toBe("Hello");
    expect(deltaEvt?.promptTokens).toBe(100);
    expect(deltaEvt?.outputTokens).toBe(12);

    const errEvt = parseAgyStreamLine(
      JSON.stringify({
        event: "result",
        result: { status: "error", error: "quota exceeded" },
      }),
    );
    expect(errEvt?.error).toBe("quota exceeded");

    const topErrEvt = parseAgyStreamLine(
      JSON.stringify({ event: "error", message: "auth expired" }),
    );
    expect(topErrEvt?.error).toBe("auth expired");
  });

  test("bridges Claude tool_use/tool_result, permission_denials, api errors, expired auth, and Codex tool events", () => {
    const expiredAuth = parseClaudeAuthStatusOutput(
      JSON.stringify({
        loggedIn: true,
        email: "dev@example.com",
        loginExpiresAt: "2020-01-01T00:00:00.000Z",
      }),
    );
    expect(expiredAuth.authStatus).toBe("needs_login");

    const claudeAskSpec = buildCliSpawnArgs({
      agent: "claude",
      binaryPath: "/opt/homebrew/bin/claude",
      prompt: "Check repo",
      permissionMode: "ask",
    });
    expect(claudeAskSpec.args).toContain("plan");
    expect(claudeAskSpec.args).not.toContain("default");

    const claudeApiErr = parseClaudeStreamLine(
      JSON.stringify({
        type: "assistant",
        is_api_error_message: true,
        error: "account_on_hold",
        message: { content: [{ type: "text", text: "Account restricted" }] },
      }),
    );
    expect(claudeApiErr?.error).toContain("Account restricted");

    const claudeToolStart = parseClaudeStreamLine(
      JSON.stringify({
        type: "assistant",
        message: {
          content: [
            { type: "tool_use", id: "tu-1", name: "Edit", input: { file_path: "/repo/a.ts" } },
          ],
        },
      }),
    );
    expect(claudeToolStart?.toolEvents?.[0]?.name).toBe("Edit");
    expect(claudeToolStart?.toolEvents?.[0]?.filePath).toBe("/repo/a.ts");
    expect(claudeToolStart?.toolEvents?.[0]?.isEdit).toBe(true);

    const claudeToolDone = parseClaudeStreamLine(
      JSON.stringify({
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "tu-1", content: "Updated a.ts" }],
        },
      }),
    );
    expect(claudeToolDone?.toolEvents?.[0]?.phase).toBe("complete");
    expect(claudeToolDone?.toolEvents?.[0]?.result).toBe("Updated a.ts");

    const claudeDenied = parseClaudeStreamLine(
      JSON.stringify({
        type: "result",
        is_error: false,
        result: "Done",
        permission_denials: [{ tool_name: "Bash" }],
      }),
    );
    expect(claudeDenied?.authoritativeFinal).toBe(true);
    expect(claudeDenied?.permissionDenials).toEqual(["Bash"]);

    const codexCmd = parseCodexStreamLine(
      JSON.stringify({
        type: "item.completed",
        item: {
          id: "cmd-1",
          type: "command_execution",
          command: "bun test",
          aggregated_output: "10 passed",
          exit_code: 0,
        },
      }),
    );
    expect(codexCmd?.toolEvents?.[0]?.name).toBe("run_shell");
    expect(codexCmd?.toolEvents?.[0]?.phase).toBe("complete");
  });
});
