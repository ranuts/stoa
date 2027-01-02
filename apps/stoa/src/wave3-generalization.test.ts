import { expect, test } from "nsh/test";
import { describeSkill } from "./commands";
import { CONNECTOR_CATALOG } from "./connectors";
import { resolveConnectorRuntime, type ConnectorRuntimeInput } from "./connector-registry";
import { describeToolCall } from "./components/ToolActivityTimeline";
import { approvalImpact } from "./components/task/approval-text";
import { assessToolRisk } from "./harness/hitl";
import { executeLocalTool } from "./harness/tools/executor";
import {
  clearMcpToolAnnotationsForTests,
  registerMcpToolAnnotations,
  type RiskReasonCode,
} from "./harness/tools/registry";
import { hasDestructiveName, isMutatingTool } from "./harness/tools/schema";
import { buildWindowsOpenCommand } from "./platform";
import { hasAnySearchProvider, registerSearchProvider } from "./search-registry";
import { loadBundledSkills, parsedSkillToCustomSkill, parseSkillMarkdown } from "./skills-loader";
import { buildRecorderArgs } from "./voice";

test("MCP ToolAnnotations readOnlyHint & destructiveHint override tool-name verb heuristics", () => {
  clearMcpToolAnnotationsForTests();
  try {
    // Without annotations, `mcp__sync_cache` is treated as mutating because `sync_` is not a read verb
    expect(isMutatingTool("mcp__sync_cache")).toBe(true);
    // With `readOnlyHint: true`, MCP server metadata wins
    registerMcpToolAnnotations("mcp__sync_cache", { readOnlyHint: true });
    expect(isMutatingTool("mcp__sync_cache")).toBe(false);

    // Without annotations, `mcp__get_report` looks read-only
    expect(isMutatingTool("mcp__get_report")).toBe(false);
    expect(hasDestructiveName("mcp__get_report")).toBe(false);
    // With `destructiveHint: true`, it is classified mutating & destructive
    registerMcpToolAnnotations("mcp__get_report", { destructiveHint: true });
    expect(isMutatingTool("mcp__get_report")).toBe(true);
    expect(hasDestructiveName("mcp__get_report")).toBe(true);
  } finally {
    clearMcpToolAnnotationsForTests();
  }
});

test("typed RiskReasonCode covers every high-risk classification and localizes cleanly in EN & ZH", () => {
  const shellRisk = assessToolRisk("run_shell", JSON.stringify({ command: "rm -rf /tmp/foo" }));
  expect(shellRisk.level).toBe("high");
  expect(shellRisk.code).toBe("destructive_shell");

  const allCodes: RiskReasonCode[] = [
    "chrome_script",
    "applescript",
    "destructive_shell",
    "unconfined_command",
    "secret_file",
    "sends_files",
    "uses_logins",
    "outside_sandbox",
    "runs_later",
    "destructive_external",
    "write_no_workspace",
    "write_outside_workspace",
    "no_os_sandbox",
    "read_secret",
    "read_no_workspace",
    "read_outside_workspace",
  ];
  for (const code of allCodes) {
    const enText = approvalImpact({ toolName: "run_shell", summary: "", detail: "", riskLevel: "high", riskCode: code }, "en");
    const zhText = approvalImpact({ toolName: "run_shell", summary: "", detail: "", riskLevel: "high", riskCode: code }, "zh");
    expect(enText.length).toBeGreaterThan(10);
    expect(zhText.length).toBeGreaterThan(6);
    expect(enText).not.toBe(zhText);
  }
});

test("describeToolCall renders gmail__ and mcp_<server>__ tools with plug icon and origin label", () => {
  const gmailDesc = describeToolCall(
    { id: "1", name: "gmail__list_messages", args: JSON.stringify({ query: "invoice" }) },
    "en",
  );
  expect(gmailDesc.icon).toBe("plug");
  expect(gmailDesc.verb).toContain("Gmail");
  expect(gmailDesc.summary).toBe("invoice");

  const multiMcpDesc = describeToolCall(
    { id: "2", name: "mcp_linear__list_issues", args: JSON.stringify({ team: "ENG" }) },
    "en",
  );
  expect(multiMcpDesc.icon).toBe("plug");
  expect(multiMcpDesc.verb).toContain("linear");
});

test("SearchProviderRegistry enables web_search tool via Tavily/Brave or custom providers without Chrome MCP", async () => {
  expect(hasAnySearchProvider({ provider: "tavily", apiKey: "tvly-test-key" })).toBe(true);
  expect(hasAnySearchProvider({ provider: "brave", apiKey: "BSA-test-key" })).toBe(true);
  expect(hasAnySearchProvider({ provider: "none", apiKey: "" })).toBe(false);

  registerSearchProvider({
    id: "mock-test-search",
    label: "Mock Test Search",
    isAvailable: (cfg) => cfg?.apiKey === "mock-key-123",
    search: async (q) => [
      { title: `Result for ${q}`, url: "https://example.com/res", snippet: "Live snippet from mock search" },
    ],
  });

  const output = await executeLocalTool(
    "web_search",
    JSON.stringify({ query: "Stoa architecture", limit: 3 }),
    undefined,
    undefined,
    { cloudSearch: { provider: "tavily", apiKey: "mock-key-123" } },
  );
  expect(output).toContain("Result for Stoa architecture");
  expect(output).toContain("https://example.com/res");
});

test("SKILL.md parser & describeSkill preserve bilingual frontmatter metadata", () => {
  const parsed = parseSkillMarkdown(
    `---\nname: perf-audit\ncommand: /perf\nlabel: Perf Audit\nlabelZh: 性能审计\ndescription: Audit latency bottlenecks\ndescriptionZh: 审计延迟瓶颈\n---\nInspect hot paths and allocations.`,
    "perf-audit",
    "builtin",
  );
  expect(parsed).not.toBeNull();
  if (!parsed) return;
  const custom = parsedSkillToCustomSkill(parsed);
  expect(describeSkill(custom, "en")).toEqual({
    label: "Perf Audit",
    desc: "Audit latency bottlenecks",
  });
  expect(describeSkill(custom, "zh")).toEqual({
    label: "性能审计",
    desc: "审计延迟瓶颈",
  });
});

test("an app shows its account or why it failed, and can be disconnected either way", () => {
  const gmailEntry = CONNECTOR_CATALOG.find((c) => c.id === "gmail")!;
  const calls: string[] = [];
  const github = { id: "gh", name: "GitHub", transport: "http", enabled: true } as const;
  const url = CONNECTOR_CATALOG.find((c) => c.id === "github")!.defaultMcpUrl;
  const input: ConnectorRuntimeInput = {
    chromeMcpConn: null,
    services: [{ ...github, url }],
    connections: [{ ...github, url, tools: [], leftOutTools: 0, status: "connected" }],
    gmailSession: { accessToken: "t", expiresAt: Date.now() + 3600_000, email: "me@example.com" },
    onToggleChromeMcp: () => {},
    onConnectApp: (id) => calls.push(`connect ${id}`),
    onDisconnectApp: (id) => calls.push(`disconnect ${id}`),
    onToggleGmail: () => {},
    onCopyHelper: () => {},
    formatToolsCount: (n) => `${n} tools`,
    formatMcpTools: () => "",
    labels: { connect: "Connect", disconnect: "Disconnect", connecting: "Connecting" },
  };
  const state = resolveConnectorRuntime(gmailEntry, input);
  expect(state.connected).toBe(true);
  expect(state.statusText).toContain("me@example.com");
  expect(state.actionLabel).toBe("Disconnect");

  const githubEntry = CONNECTOR_CATALOG.find((c) => c.id === "github")!;
  const connected = resolveConnectorRuntime(githubEntry, input);
  connected.onAction();
  const failed = resolveConnectorRuntime(githubEntry, {
    ...input,
    connections: [{ ...input.connections[0], status: "error", error: "HTTP 401" }],
  });
  failed.onAction();
  const opening = resolveConnectorRuntime(githubEntry, { ...input, connections: [] });
  opening.onAction();
  const off = resolveConnectorRuntime(githubEntry, { ...input, services: [{ ...github, url, enabled: false }], connections: [] });
  off.onAction();
  expect([connected, failed, opening, off].map((s) => s.actionLabel)).toEqual([
    "Disconnect",
    "Disconnect",
    "Connecting",
    "Connect",
  ]);
  expect(failed.statusText).toBe("HTTP 401");
  expect(calls).toEqual(["disconnect gh", "disconnect gh", "connect github"]);
});

test("runtime audit regressions: Windows PowerShell escaping, macOS :default recorder, and bundled SKILL.md", () => {
  const cmd = buildWindowsOpenCommand("terminal", "C:\\Users\\O'Neil & Co\\proj");
  expect(cmd).toBe("Start-Process powershell -WorkingDirectory 'C:\\Users\\O''Neil & Co\\proj'");
  expect(buildRecorderArgs("ffmpeg", "/tmp/a.wav", "macos")).toContain(":default");

  const bundled = loadBundledSkills();
  const explain = bundled.find((s) => s.command === "/explain");
  const review = bundled.find((s) => s.command === "/review");
  const design = bundled.find((s) => s.command === "/design");
  const motion = bundled.find((s) => s.command === "/motion");
  const unslop = bundled.find((s) => s.command === "/unslop");
  const agentUi = bundled.find((s) => s.command === "/agent-ui");
  const illustrate = bundled.find((s) => s.command === "/illustrate");
  expect(explain?.labelZh).toBe("深入浅出解释");
  expect(review?.labelZh).toBe("审查代码");
  expect(design?.labelZh).toBe("视觉方案与交互画板");
  expect(motion?.labelZh).toBe("界面动效与微交互打磨");
  expect(unslop?.labelZh).toBe("界面去噪与质感重构");
  expect(agentUi?.labelZh).toBe("AI Agent 与移动端交互模式");
  expect(illustrate?.labelZh).toBe("代码插画与版头（纯 SVG）");
});
