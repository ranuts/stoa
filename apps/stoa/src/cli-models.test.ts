import { afterEach, expect, open, test } from "nsh/test";
import {
  claudePipeModeArgs,
  cliModelInfo,
  listCliAgentDrivers,
  parseClaudeModelsOutput,
  parseClaudeOwnMode,
  providerModelName,
  quickProviderModels,
} from "./cli-backend";
import { CLOUD_PROVIDERS } from "./inference/cloud-presets";
import { createAppStore } from "./store/useAppStore";

const answer = (models: unknown) =>
  JSON.stringify({
    type: "control_response",
    response: { subtype: "success", request_id: "models", response: { models } },
  });
const REPORTED = answer([
  { value: "default", displayName: "Default (recommended)" },
  { value: "opus", displayName: "Opus 9.1" },
  { value: "nova", displayName: "Nova 1" },
  { value: "claude-opus-9", displayName: "Opus 9", overflow: true },
]);
const claude = CLOUD_PROVIDERS.find((p) => p.id === "claude-cli")!;

afterEach(() => cliModelInfo.set({}));

test("the models and versions are the ones Claude Code reports, new families included", () => {
  const hook = JSON.stringify({ type: "system", subtype: "hook_started" });
  expect(parseClaudeModelsOutput(`${hook}\n${REPORTED}\n`)).toEqual([
    { id: "opus", name: "Opus 9.1", isOlder: false },
    { id: "nova", name: "Nova 1", isOlder: false },
    { id: "claude-opus-9", name: "Opus 9", isOlder: true },
  ]);
});

test("a Claude Code that cannot list its models gives none", () => {
  for (const raw of ["", "error: unknown option", '{"type":"control_response"', answer(undefined)]) {
    expect(parseClaudeModelsOutput(raw)).toEqual([]);
  }
});

test("a short list leaves out superseded models, except the one in use", () => {
  cliModelInfo.set({ "claude-cli": parseClaudeModelsOutput(REPORTED) });
  const all = ["opus", "nova", "claude-opus-9"];
  expect(quickProviderModels(claude, all)).toEqual(["opus", "nova"]);
  expect(quickProviderModels(claude, all, "claude-opus-9")).toEqual(["claude-opus-9", "opus", "nova"]);
});

test("the model in use shows its version once known, and a plain name before", () => {
  const store = createAppStore(true);
  store.routeTarget.set("cloud");
  store.cloudConfig.set({ baseUrl: "cli://claude", apiKey: "cli-session", model: "opus" });
  expect(store.currentModelDisplay()).toBe("Claude Opus");
  cliModelInfo.set({ "claude-cli": parseClaudeModelsOutput(REPORTED) });
  expect(store.currentModelDisplay()).toBe("Opus 9.1");
  // The same id at another provider is not Claude Code's
  expect(providerModelName("openrouter", "opus")).toBe("Claude Opus");
});

test("the phone lists current models first and older ones on request", async () => {
  const app = await open("./model-sheet.fixture.tsx", { platform: "ios" });
  expect(app.texts()).toContain("Opus 5.6");
  expect(app.texts()).toContain("Sonnet 5.6");
  expect(app.texts()).not.toContain("Opus 5.5");
  await app.press("Show all 3");
  await app.press("Opus 5.5");
  expect(app.texts()).toContain("picked cloud:claude-cli:claude-opus-5-5");
});

test("a new connection and a failover keep Claude Code's default, whatever it lists first", async () => {
  const claudeDriver = listCliAgentDrivers().find((d) => d.definition.id === "claude")!;
  const listed = answer([{ value: "opus" }, { value: "sonnet" }, { value: "claude-opus-9", overflow: true }]);
  const probe = await claudeDriver.probeAuthAndModels({
    binaryPath: "claude",
    programEnv: [],
    home: "",
    runProbe: async (_bin, args) => ({
      code: 0,
      stdout: args[0] === "auth" ? '{"loggedIn":true}' : args[0] === "--version" ? "9.9" : listed,
      stderr: "",
    }),
  });
  expect(probe.discoveredModels).toEqual(["sonnet", "opus", "claude-opus-9"]);
});

test("without an adapter, automatic uses the mode set in Claude Code when it can work unattended", () => {
  expect(parseClaudeOwnMode('{"response":{"current_permission_mode":"auto"}}')).toBe("auto");
  expect(parseClaudeOwnMode("error")).toBe("");
  expect(claudePipeModeArgs("auto", "auto")).toEqual([]);
  expect(claudePipeModeArgs("auto", "default")).toEqual(["--permission-mode", "acceptEdits"]);
  expect(claudePipeModeArgs("auto", "")).toEqual(["--permission-mode", "acceptEdits"]);
  expect(claudePipeModeArgs("ask", "auto")).toEqual(["--permission-mode", "plan"]);
  expect(claudePipeModeArgs("own", "default")).toEqual([]);
  expect(claudePipeModeArgs("readonly", "bypassPermissions")).toEqual(["--permission-mode", "plan"]);
});

test("a login check that gets no answer keeps the models known before", async () => {
  const claudeDriver = listCliAgentDrivers().find((d) => d.definition.id === "claude")!;
  cliModelInfo.set({ "claude-cli": parseClaudeModelsOutput(REPORTED) });
  const probe = (stdout: string) =>
    claudeDriver.probeAuthAndModels({
      binaryPath: "claude",
      programEnv: [],
      home: "",
      runProbe: async () => ({ code: 0, stdout, stderr: "" }),
    });
  expect((await probe("")).authStatus).toBe("unknown");
  expect(providerModelName("claude-cli", "opus")).toBe("Opus 9.1");
  await probe('{"loggedIn":false}');
  expect(providerModelName("claude-cli", "opus")).toBe("Claude Opus");
});
