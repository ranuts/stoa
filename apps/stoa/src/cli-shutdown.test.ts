import { expect, test } from "nsh/test";
import { shutdownAllAcpClients, ShutdownError, type AgentProcess, type startProgram } from "./acp-client";
import { streamCliBackend } from "./cli-backend";

type Behavior = "answers" | "hangs" | "exits";

/** A computer with fakes for both ways to run Claude Code: `claude-agent-acp` and `claude`. */
function computer(adapter: Behavior | null, pipe: Behavior, onFind?: () => void) {
  const started: string[] = [];
  const killed: string[] = [];
  const start: typeof startProgram = ({ binaryPath }) => {
    const isPipe = binaryPath.endsWith("/claude");
    const name = isPipe ? "pipe" : "adapter";
    const does = isPipe ? pipe : adapter;
    started.push(name);
    const on: { stdout?: (line: string) => void; exit?: (res: { code: number }) => void } = {};
    const say = (message: object) => void Promise.resolve().then(() => on.stdout?.(JSON.stringify(message)));
    const child = {
      on: (event: "stdout" | "exit", fn: () => void) => void (on[event] = fn),
      write: (text: string) => {
        if (isPipe || does !== "answers") {
          if (does === "exits") void Promise.resolve().then(() => on.exit?.({ code: 1 }));
          return;
        }
        const { id, method } = JSON.parse(text) as { id?: number; method: string };
        if (id === undefined || method === "session/prompt") return;
        say({ jsonrpc: "2.0", id, result: method === "session/new" ? { sessionId: "s" } : { protocolVersion: 1 } });
      },
      end: () => {
        if (!isPipe || does !== "answers") return;
        say({ type: "result", subtype: "success", result: "from the pipe" });
        setTimeout(() => on.exit?.({ code: 0 }), 5);
      },
      kill: () => void killed.push(name),
    };
    return child as unknown as AgentProcess;
  };
  const find = async (name: string) => {
    onFind?.();
    return { path: name === "claude" ? "/fake/claude" : adapter ? `/fake/${name}` : null, isKnown: true };
  };
  let said = "";
  const ask = (signal?: AbortSignal) =>
    streamCliBackend(
      { agent: "claude", history: [{ id: "u", role: "user", content: "hi" }], signal, onDelta: (d) => (said += d.content ?? "") },
      { find, start },
    ).then(
      () => said,
      (err: unknown) => err,
    );
  const until = async (count: number) => {
    for (let i = 0; i < 100 && started.length < count; i++) await new Promise((r) => setTimeout(r, 5));
    // Time for the adapter to get the question
    await new Promise((r) => setTimeout(r, 20));
    expect(started.length).toBe(count);
  };
  return { ask, started, killed, until };
}

test("closing the app before the first output does not ask the same again another way", async () => {
  for (const adapter of ["answers", "hangs"] as const) {
    const c = computer(adapter, "answers");
    const answer = c.ask();
    await c.until(1);
    shutdownAllAcpClients();
    expect((await answer) instanceof ShutdownError).toBe(true);
    expect([c.started, c.killed]).toEqual([["adapter"], ["adapter"]]);
  }
});

test("a CLI without an adapter is stopped too, and what is asked afterwards is answered", async () => {
  const c = computer(null, "hangs");
  const answer = c.ask();
  await c.until(1);
  shutdownAllAcpClients();
  expect((await answer) instanceof ShutdownError).toBe(true);
  expect([c.started, c.killed]).toEqual([["pipe"], ["pipe"]]);
  expect(await computer(null, "answers").ask()).toBe("from the pipe");
});

test("nothing starts when the app closes while the program is looked for", async () => {
  const c = computer("answers", "answers", () => shutdownAllAcpClients());
  expect((await c.ask()) instanceof ShutdownError).toBe(true);
  expect(c.started).toEqual([]);
});

test("an adapter that breaks still gives way to the plain CLI", async () => {
  const c = computer("exits", "answers");
  expect(await c.ask()).toBe("from the pipe");
  expect(c.started).toEqual(["adapter", "pipe"]);
});

test("stopping a reply is not taken for closing the app", async () => {
  const c = computer(null, "hangs");
  const stop = new AbortController();
  const answer = c.ask(stop.signal);
  await c.until(1);
  stop.abort();
  const err = await answer;
  expect([err instanceof ShutdownError, String(err), c.killed]).toEqual([false, "Error: Request aborted", ["pipe"]]);
});

// Last, since nothing starts any more
test("after quitting nothing starts, also when the rest is cleaned up", async () => {
  shutdownAllAcpClients(true);
  shutdownAllAcpClients();
  const c = computer("answers", "answers");
  expect((await c.ask()) instanceof ShutdownError).toBe(true);
  expect(c.started).toEqual([]);
});
