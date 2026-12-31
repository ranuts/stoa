import { afterEach, expect, test } from "nsh/test";
import { AcpClient, type AcpTurnCallbacks, type AgentProcess } from "./acp-client";
import { cliOfferedModes, cliRefusedModels, detectedCliAgents, listCliAgentDrivers } from "./cli-backend";
import { isCutOff, isRefusal } from "./inference/client";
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
  const notifications: string[] = [];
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
      if (id === undefined && method) notifications.push(method);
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
    mode: string | undefined | (() => string | undefined),
    set: { modelId?: string; reasoningEffort?: ReasoningEffort; resume?: string } = {},
    callbacks: AcpTurnCallbacks = {},
  ) =>
    client.runPromptTurn({
      launch,
      buildPromptBlocks: () => [{ type: "text", text: "hi" }],
      mode: typeof mode === "function" ? mode : () => mode,
      modelId: set.modelId,
      reasoningEffort: set.reasoningEffort,
      resumeSessionId: set.resume,
      callbacks,
    });
  const sent = (method: string) => calls.filter((c) => c.method === method).map((c) => c.params);
  return { client, turn, sent, say, notified: () => notifications };
}

const settings = (a: ReturnType<typeof agent>) =>
  a.sent("session/set_config_option").map((p) => `${String(p.configId)}=${String(p.value)}`);

afterEach(() => detectedCliAgents.set(null));

test("the chosen model is really set, and only when it is not the current one", async () => {
  const a = agent();
  const refused: string[] = [];
  const callbacks = { onModel: (_: string, used: string | null) => void (used !== null && refused.push(used)) };
  await a.turn(undefined, { modelId: "opus" }, callbacks);
  await a.turn(undefined, { modelId: "Haiku" }, callbacks);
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
  await a.turn(undefined, { modelId: "gone" }, { onModel: (...names) => void refused.push(names) });
  expect(refused).toEqual([["gone", "opus"]]);
  a.client.close();
});

test("turning thinking off gives back the user's own effort instead of the lowest", async () => {
  const a = agent();
  let id = "";
  const callbacks = { onSessionId: (sid: string) => void (id = sid) };
  await a.turn(undefined, { reasoningEffort: "none" }, callbacks);
  expect(settings(a)).toEqual([]);
  await a.turn(undefined, { reasoningEffort: "high", resume: id }, callbacks);
  await a.turn(undefined, { reasoningEffort: "none", resume: id }, callbacks);
  expect(settings(a)).toEqual(["effort=high", "effort=medium"]);
  a.client.close();
});

test("a CLI runs in the mode its user set until another one is picked, and goes back to it", async () => {
  const a = agent();
  let id = "";
  const own: Array<string | undefined> = [];
  const callbacks: AcpTurnCallbacks = {
    onSessionId: (sid) => void (id = sid),
    onModes: (offered, mode) => void own.push(offered.map((m) => m.id).join(), mode),
  };
  await a.turn(undefined, {}, callbacks);
  await a.turn("plan", { resume: id });
  await a.turn(undefined, { resume: id });
  expect(a.sent("session/set_mode").map((p) => p.modeId)).toEqual(["auto", "plan", "auto"]);
  expect(own).toEqual(["default,acceptEdits,plan,auto", "auto"]);
  a.client.close();
});

test("a picked mode the program does not take stops the turn instead of running in another one", async () => {
  const refusing = agent({
    "session/set_mode": () => {
      throw new Error("Invalid mode");
    },
  });
  await expect(refusing.turn("plan")).rejects.toThrow("Invalid mode");
  expect(refusing.sent("session/prompt")).toEqual([]);
  refusing.client.close();
  const a = agent();
  await expect(a.turn("gone")).rejects.toThrow("gone");
  expect(a.sent("session/prompt")).toEqual([]);
  a.client.close();
});

test("a picked mode the program takes but replaces by another stops the turn", async () => {
  const a = agent({
    "session/set_mode": ({ sessionId }) => {
      a.say({
        method: "session/update",
        params: { sessionId, update: { sessionUpdate: "current_mode_update", currentModeId: "auto" } },
      });
      return {};
    },
  });
  await expect(a.turn("plan")).rejects.toThrow("auto");
  expect(a.sent("session/prompt")).toEqual([]);
  a.client.close();
});

test("a session that cannot be put back to the program's own mode does not go on in the picked one", async () => {
  const modes = { availableModes: [{ id: "read-only" }, { id: "full-access" }], currentModeId: "full-access" };
  const a = agent({
    initialize: () => ({ protocolVersion: 1, agentCapabilities: { loadSession: true } }),
    "session/new": () => {
      throw new Error("busy");
    },
    "session/load": () => ({ modes }),
  });
  await expect(a.turn(undefined, { resume: "old" })).rejects.toThrow("own permission mode");
  expect(a.sent("session/prompt")).toEqual([]);
  a.client.close();
});

test("an own mode the program no longer takes gives way to its default one, which asks more", async () => {
  const a = agent({
    "session/set_mode": ({ modeId }) => {
      if (modeId === "auto") throw new Error("disabled by settings");
      return {};
    },
  });
  await a.turn(undefined);
  expect(a.sent("session/set_mode").map((p) => p.modeId)).toEqual(["auto", "default"]);
  expect(a.sent("session/prompt").length).toBe(1);
  a.client.close();
});

test("a mode picked while the program works is set at once, and one it refuses stops the turn", async () => {
  for (const isTaken of [true, false]) {
    let mode: string | undefined;
    const a = agent({
      "session/set_mode": ({ modeId }) => {
        if (modeId === "plan" && !isTaken) throw new Error("Invalid mode");
        return {};
      },
      "session/prompt": ({ sessionId }) =>
        new Promise((resolve) => {
          setTimeout(() => {
            mode = "plan";
            a.say({ method: "session/update", params: { sessionId, update: {} } });
          }, 5);
          setTimeout(() => resolve({ stopReason: "end_turn" }), 40);
        }),
    });
    const turn = a.turn(() => mode);
    if (isTaken) await turn;
    else await expect(turn).rejects.toThrow("Invalid mode");
    expect(a.sent("session/set_mode").map((p) => p.modeId)).toEqual(["auto", "plan"]);
    expect(a.notified().includes("session/cancel")).toBe(!isTaken);
    a.client.close();
  }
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
  await a.turn(undefined, {}, {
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
  await a.turn(undefined, {}, {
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
  await a.turn(undefined, { modelId: "haiku 4" });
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

const onCliModel = () => {
  const store = createAppStore(true);
  store.routeTarget.set("cloud");
  store.cloudConfig.set({ baseUrl: "cli://claude", apiKey: "cli-session", model: "opus" });
  return store;
};

test("a CLI has its own permissions, apart from Stoa's and from those of other CLIs", () => {
  const store = onCliModel();
  store.permissionMode.set("readonly");
  expect(store.cliPermission()?.picked).toBe(null);
  store.pickCliMode("claude", "acceptEdits");
  expect(store.cliPermission()?.picked).toBe("acceptEdits");
  expect(store.permissionMode()).toBe("readonly");
  store.cloudConfig.set({ baseUrl: "cli://agy", apiKey: "cli-session", model: "m" });
  expect(store.cliPermission()?.picked).toBe(null);
  store.pickCliMode("claude", null);
  expect(store.cliModes()).toEqual({});
  store.cloudConfig.set({ baseUrl: "https://api.openai.com/v1", apiKey: "k", model: "m" });
  expect(store.cliPermission()).toBe(null);
});

test("the modes to pick from are those the program tells, once it has told them", () => {
  const store = onCliModel();
  expect(store.cliPermission()?.modes).toContain("plan");
  cliOfferedModes.set({ claude: [{ id: "plan" }, { id: "brandNew" }] });
  expect(store.cliPermission()?.modes).toEqual(["plan", "brandNew"]);
  cliOfferedModes.set({});
});

test("a session opened while the question is typed is used once, by the turn it was opened for", async () => {
  const a = agent();
  await Promise.all([a.client.prepareSession("/w"), a.client.prepareSession("/w")]);
  await a.client.prepareSession("/w");
  expect(a.sent("session/new").length).toBe(1);
  await a.turn(undefined);
  expect(a.sent("session/new").length).toBe(1);
  await a.turn(undefined);
  expect(a.sent("session/new").length).toBe(2);
  const [first, second] = a.sent("session/prompt").map((p) => p.sessionId);
  expect(first === second).toBe(false);
  a.client.close();
});

test("a client is reserved for one conversation until its turn ends, also when that fails", async () => {
  const a = agent({
    "session/prompt": () => {
      throw new Error("overloaded");
    },
  });
  expect([a.client.claim(), a.client.claim()]).toEqual([true, false]);
  await expect(a.turn(undefined)).rejects.toThrow("overloaded");
  await Promise.resolve();
  expect(a.client.claim()).toBe(true);
  a.client.close();
  expect(a.client.claim()).toBe(false);
});

test("a session that could not be opened ahead is opened by the turn", async () => {
  let tries = 0;
  const a = agent({
    "session/new": () => {
      if (++tries === 1) throw new Error("not yet");
      return { sessionId: "ok" };
    },
  });
  await a.client.prepareSession("/w");
  await a.turn(undefined);
  expect([tries, a.sent("session/prompt").map((p) => p.sessionId)]).toEqual([2, ["ok"]]);
  a.client.close();
});

test("a turn that the agent declined or left unfinished says so", async () => {
  const endings: unknown[] = [];
  for (const stopReason of ["end_turn", "refusal", "max_tokens", "max_turn_requests", "cancelled"]) {
    const a = agent({ "session/prompt": () => ({ stopReason }) });
    const { finishReason, incomplete } = await a.turn(undefined);
    endings.push([isRefusal(finishReason), isCutOff(finishReason), Boolean(incomplete)]);
    a.client.close();
  }
  expect(endings).toEqual([
    [false, false, false],
    [true, false, false],
    [false, true, false],
    [false, true, false],
    [false, false, true],
  ]);
});
