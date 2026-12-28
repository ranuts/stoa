import { expect, test } from "nsh/test";
import { RepeatCallGuard } from "./";
import { canRunToolInParallel, executeToolCallBatch } from "./turn-batch";

test("canRunToolInParallel allows workspace reads and blocks sensitive or mutating tools", () => {
  expect(
    canRunToolInParallel(
      { name: "read_text_file", args: JSON.stringify({ path: "/workspace/stoa/README.md" }) },
      "/workspace/stoa",
    ),
  ).toBe(true);
  expect(
    canRunToolInParallel(
      { name: "read_text_file", args: JSON.stringify({ path: "/workspace/stoa/.env" }) },
      "/workspace/stoa",
    ),
  ).toBe(false);
  expect(
    canRunToolInParallel(
      { name: "write_text_file", args: JSON.stringify({ path: "/workspace/stoa/a.txt", content: "hi" }) },
      "/workspace/stoa",
    ),
  ).toBe(false);
});

test("executeToolCallBatch serializes mutating barriers and preserves orphan tool_call guard on abort", async () => {
  const order: string[] = [];
  const extraMessages: Array<Record<string, unknown>> = [];
  const ac = new AbortController();

  await executeToolCallBatch({
    toolCalls: [
      { id: "c1", name: "calculate", args: JSON.stringify({ expression: "1+1" }) },
      { id: "c2", name: "calculate", args: JSON.stringify({ expression: "2+2" }) },
      { id: "c3", name: "write_text_file", args: JSON.stringify({ path: "/ws/a.txt", content: "x" }) },
      { id: "c4", name: "calculate", args: JSON.stringify({ expression: "3+3" }) },
    ],
    workspaceDir: "/ws",
    abortSignal: ac.signal,
    guard: new RepeatCallGuard("en"),
    extraMessages,
    runTool: async (tc) => {
      order.push(`start:${tc.id}`);
      if (tc.id === "c3") {
        ac.abort();
      }
      order.push(`end:${tc.id}`);
      return `ok:${tc.id}`;
    },
  });

  // c1 and c2 both finish before mutating c3 starts; c4 is aborted but still gets a tool result
  expect(order.indexOf("end:c1")).toBeLessThan(order.indexOf("start:c3"));
  expect(order.indexOf("end:c2")).toBeLessThan(order.indexOf("start:c3"));
  expect(extraMessages.length).toBe(4);
  expect(extraMessages[0].content).toBe("ok:c1");
  expect(extraMessages[2].content).toBe("ok:c3");
  expect(extraMessages[3].content).toBe("[Aborted before tool execution completed]");
});
