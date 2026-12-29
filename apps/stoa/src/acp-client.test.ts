import { afterEach, expect, test } from "nsh/test";
import type { CliPermission } from "@stoa/core/protocol";
import { AcpClient, type AcpTurnCallbacks, type AgentProcess } from "./acp-client";
import { cliRefusedModels, detectedCliAgents, listCliAgentDrivers } from "./cli-backend";
import { createAppStore } from "./store/useAppStore";
import type { ReasoningEffort } from "./types";

type Params = Record<string, unknown>;
const launch = { key: "claude", binaryPath: "agent", args: [], cwd: "/w" };
const option = (id: string, currentValue: string, values: string[]) => ({
  id,
  currentValue,
  options: values.map((value) => ({ value, name: value })),
});

/** An agent set up by its user: mode `auto`, model `opus`, effort `medium`. */
function agent(over: Record<string, (params: Params) => unknown> = {}, ownMode = "auto") {
  const calls: Array<{ method: string; params: Params }> = [];
  const listeners: Record<string, (line: string) => void> = {};
  const say = (message: object) => listeners.stdout(JSON.stringify({ jsonrpc: "2.0", ...message }));
  let options = [
    option("model", "opus", ["default", "opus", "haiku"]),
    option("effort", "medium", ["low", "medium", "high"]),
  ];
  const answers: Record<string, (params: Params) => unknown> = {
    initialize: () => ({ protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } } }),
    "session/new": () => ({
      sessionId: `s${calls.length}`,
      modes: {
        currentModeId: ownMode,
        availableModes: ["default", "acceptEdits", "plan", "auto"].map((id) => ({ id, name: id })),
      },
      configOptions: options,
    }),
    "session/set_config_option": ({ configId, value }) => {
      options = options.map((o) => (o.id === configId ? { ...o, currentValue: String(value) } : o));
      return { configOptions: options };
    },
    "session/set_model": () => {
      throw new Error("Method not found");
    },
    "session/prompt": () => ({ stopReason: "end_turn" }),
    ...over,
  };
  const child = {
    on: (event: string, fn: (line: string) => void) => {
      listeners[event] = fn;
    },
    write: (line: string) => {
      const { id, method, params } = JSON.parse(line) as { id?: number; method: string; params: Params };
      if (id === undefined || !method) return;
      calls.push({ method, params });
      void Promise.resolve()
        .then(() => (answers[method] ?? (() => ({})))(params))
        .then(
          (result) => say({ id, result }),
          (err: Error) => say({ id, error: { code: -32601, message: err.message } }),
        );
    },
    end: () => undefined,
    kill: () => undefined,
  } as unknown as AgentProcess;
  const client = new AcpClient(launch, [], undefined, child);
  const turn = (
    permission: CliPermission,
    set: { modelId?: string; reasoningEffort?: ReasoningEffort; resume?: string } = {},
    callbacks: AcpTurnCallbacks = {},
  ) =>
    client.runPromptTurn({
      launch,
      buildPromptBlocks: () => [{ type: "text", text: "hi" }],
      permissionMode: () => permission,
      modelId: set.modelId,
      reasoningEffort: set.reasoningEffort,
      resumeSessionId: set.resume,
      callbacks,
    });
  const sent = (method: string) => calls.filter((c) => c.method === method).map((c) => c.params);
  return { client, turn, sent, say };
}

const settings = (a: ReturnType<typeof agent>) =>
  a.sent("session/set_config_option").map((p) => `${String(p.configId)}=${String(p.value)}`);

afterEach(() => detectedCliAgents.set(null));

test("the chosen model is really set, and only when it is not the current one", async () => {
  const a = agent();
  const refused: string[] = [];
  const callbacks = { onModel: (_: string, used: string | null) => void (used !== null && refused.push(used)) };
  await a.turn("own", { modelId: "opus" }, callbacks);
  await a.turn("own", { modelId: "Haiku" }, callbacks);
  expect(settings(a)).toEqual(["model=haiku"]);
  expect(refused).toEqual([]);
  a.client.close();
});

test("a model the agent does not take is reported with the one that answers", async () => {
  const a = agent({
    "session/set_config_option": () => {
      throw new Error("Invalid value");
    },
  });
  const refused: Array<Array<string | null>> = [];
  await a.turn("own", { modelId: "gone" }, { onModel: (...names) => void refused.push(names) });
  expect(refused).toEqual([["gone", "opus"]]);
  a.client.close();
});

test("turning thinking off gives back the user's own effort instead of the lowest", async () => {
  const a = agent();
  let id = "";
  const callbacks = { onSessionId: (sid: string) => void (id = sid) };
  await a.turn("own", { reasoningEffort: "none" }, callbacks);
  expect(settings(a)).toEqual([]);
  await a.turn("own", { reasoningEffort: "high", resume: id }, callbacks);
  await a.turn("own", { reasoningEffort: "none", resume: id }, callbacks);
  expect(settings(a)).toEqual(["effort=high", "effort=medium"]);
  a.client.close();
});

test("following the CLI runs it in the mode its user set, and a limit still limits it", async () => {
  const a = agent();
  const own: string[] = [];
  await a.turn("own", {}, { onOwnMode: (mode) => void own.push(mode) });
  await a.turn("ask");
  await a.turn("readonly");
  expect(a.sent("session/set_mode").map((p) => p.modeId)).toEqual(["auto", "default", "plan"]);
  expect(own).toEqual(["auto"]);
  a.client.close();
});

test("what a followed CLI asks goes to the user, also when it is harmless", async () => {
  let answered: unknown;
  const a = agent(
    {
      "session/prompt": ({ sessionId }) => {
        a.say({
          id: 900,
          method: "session/request_permission",
          params: {
            sessionId,
            toolCall: { toolCallId: "t", title: "Read notes.txt", kind: "read" },
            options: [
              { optionId: "yes", name: "Allow", kind: "allow_once" },
              { optionId: "no", name: "Reject", kind: "reject_once" },
            ],
          },
        });
        return new Promise((resolve) => setTimeout(() => resolve({ stopReason: "end_turn" }), 20));
      },
    },
    "default",
  );
  await a.turn("own", {}, {
    onPermissionRequest: async (req) => {
      answered = req.riskLevel;
      return "allow-once";
    },
  });
  expect(answered).toBe("normal");
  a.client.close();
});

test("a dangerous command is rated as one in the shape Claude Code asks in", async () => {
  const levels: Array<string | undefined> = [];
  const calls = [
    { toolCallId: "t1", title: "rm -rf ~/Documents", rawInput: { command: "rm -rf ~/Documents" } },
    { toolCallId: "t2", title: "`rm -rf ~/Documents`", kind: "execute" },
    { toolCallId: "t3", title: "Run", rawInput: { command: ["bash", "-lc", "rm -rf ~/Documents"] } },
    { toolCallId: "t5", title: "Run", rawInput: { command: ["git", "-c", "a=b", "push", "--force"] } },
    { toolCallId: "t6", title: "Run", rawInput: { command: ["sudo", "bash", "-lc", "ls"] } },
    { toolCallId: "t7", title: "Run", rawInput: { cmd: "rm -rf ~/Documents" } },
    { toolCallId: "t8", title: "mcp__srv__delete_record", rawInput: { command: "nginx" } },
    { toolCallId: "t4", title: "ls", kind: "execute", rawInput: { command: "ls" } },
  ];
  const a = agent({
    "session/prompt": ({ sessionId }) => {
      calls.forEach((toolCall, i) =>
        a.say({
          id: 900 + i,
          method: "session/request_permission",
          params: {
            sessionId,
            toolCall,
            options: [
              { optionId: "yes", name: "Allow", kind: "allow_once" },
              { optionId: "no", name: "Reject", kind: "reject_once" },
            ],
          },
        }),
      );
      return new Promise((resolve) => setTimeout(() => resolve({ stopReason: "end_turn" }), 50));
    },
  }, "default");
  await a.turn("ask", {}, {
    onPermissionRequest: async (req) => {
      levels.push(req.riskLevel);
      return "deny";
    },
  });
  expect(levels).toEqual([...Array(7).fill("high"), "normal"]);
  a.client.close();
});

test("a model listed in a group is found", async () => {
  const model = {
    id: "model",
    currentValue: "opus",
    options: [{ group: "claude", options: [{ value: "opus" }, { value: "haiku", name: "Haiku 4" }] }],
  };
  const a = agent({
    "session/new": () => ({ sessionId: "s", configOptions: [model] }),
    "session/set_config_option": () => ({}),
  });
  await a.turn("own", { modelId: "haiku 4" });
  expect(settings(a)).toEqual(["model=haiku"]);
  a.client.close();
});

test("the composer names the model that answers, not one that was refused", () => {
  const store = createAppStore(true);
  store.routeTarget.set("cloud");
  store.cloudConfig.set({ baseUrl: "cli://claude", apiKey: "cli-session", model: "haiku" });
  const chosen = store.currentModelDisplay();
  cliRefusedModels.set({ "claude-cli": { wanted: "haiku", used: "opus" } });
  expect(store.currentModelDisplay()).toBe("Claude Opus");
  // An agent that does not say which one answers is named itself
  cliRefusedModels.set({ "claude-cli": { wanted: "haiku", used: "" } });
  expect(store.currentModelDisplay()).toContain("Claude Code");
  // The refusal says nothing about the next choice
  cliRefusedModels.set({ "claude-cli": { wanted: "sonnet", used: "opus" } });
  expect(store.currentModelDisplay()).toBe(chosen);
  cliRefusedModels.set({});
});

test("before the program is found, its permission can already be chosen", () => {
  const store = createAppStore(true);
  store.routeTarget.set("cloud");
  store.cloudConfig.set({ baseUrl: "cli://claude", apiKey: "cli-session", model: "opus" });
  expect(store.permissionChoice()).toBe("own");
  store.choosePermission("ask");
  expect(store.cliPermission()).toBe("ask");
});

test("a CLI model follows its program until asking every time is chosen for it", () => {
  const store = createAppStore(true);
  expect(store.permissionChoice()).toBe("ask");
  // Chosen while an API model is active, it says nothing about the CLI
  store.choosePermission("ask");
  expect(store.cliPermission()).toBe("own");

  const { definition } = listCliAgentDrivers().find((d) => d.definition.id === "claude")!;
  detectedCliAgents.set([
    {
      ...definition,
      installed: true,
      authStatus: "ready",
      discoveredModels: ["opus"],
      binaryPath: "claude",
      version: "1",
    },
  ]);
  store.routeTarget.set("cloud");
  store.cloudConfig.set({ baseUrl: "cli://claude", apiKey: "cli-session", model: "opus" });
  expect(store.permissionChoice()).toBe("own");
  store.choosePermission("ask");
  expect(store.permissionChoice()).toBe("ask");
  store.choosePermission("readonly");
  expect(store.permissionChoice()).toBe("readonly");
  store.choosePermission("own");
  expect(store.permissionChoice()).toBe("own");
  expect(store.permissionMode()).toBe("ask");
});
