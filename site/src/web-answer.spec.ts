import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { isBeingWritten, runAnswer } from "./web-answer";
import type { Incomplete, StreamCallbacks, WebMessage } from "./web-providers";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

/** An answer in progress, and what a reload of the page would find. */
function start(content = "") {
  const msg: WebMessage = { id: "a", role: "assistant", content, createdAt: 0 };
  const abort = new AbortController();
  const { promise, resolve, reject } = Promise.withResolvers<Incomplete>();
  let saved = "";
  let cb: StreamCallbacks | undefined;
  const done = runAnswer(msg, abort.signal, (c) => ((cb = c), promise), {
    change: () => undefined,
    save: () => (saved = JSON.stringify(msg)),
  });
  return {
    write: (text: string) => cb?.onDelta(text),
    stored: (): WebMessage => JSON.parse(saved),
    abort,
    resolve,
    reject,
    done,
  };
}

test("a page closed mid-answer leaves what was written, marked as cut off", () => {
  const answer = start();
  expect(answer.stored()).toMatchObject({ content: "", incomplete: "cut-off" });
  answer.write("half an ans");
  jest.advanceTimersByTime(1000);
  expect(answer.stored()).toMatchObject({ content: "half an ans", incomplete: "cut-off" });
});

test("an answer belongs to the tab that writes it, also while the model is silent, and no longer after that", async () => {
  const answer = start();
  jest.advanceTimersByTime(60_000);
  expect(isBeingWritten(answer.stored())).toBe(true);
  // As after a crash: nobody renews it
  expect(isBeingWritten(answer.stored(), Date.now() + 10_000)).toBe(false);
  answer.resolve(undefined);
  await answer.done;
  expect(isBeingWritten(answer.stored())).toBe(false);
});

test("a finished answer is saved without the mark", async () => {
  const answer = start();
  answer.write("all of it");
  answer.resolve(undefined);
  await answer.done;
  expect(answer.stored().content).toBe("all of it");
  expect(answer.stored().incomplete).toBeUndefined();
});

test.each(["resolve", "reject"] as const)("an answer that was stopped can be continued (%s)", async (how) => {
  const answer = start();
  answer.write("half");
  answer.abort.abort();
  if (how === "resolve") answer.resolve(undefined);
  else answer.reject(new DOMException("Aborted", "AbortError"));
  await answer.done;
  expect(answer.stored()).toMatchObject({ content: "half", incomplete: "cut-off" });
  expect(answer.stored().error).toBeUndefined();
});

test("a failed answer tells the error, and is cut off only when it has a beginning", async () => {
  for (const [text, incomplete] of [["", undefined], ["half", "cut-off"]] as const) {
    const answer = start();
    if (text) answer.write(text);
    answer.reject(new Error("API 500"));
    await answer.done;
    expect(answer.stored().error).toBe("API 500");
    expect(answer.stored().incomplete).toBe(incomplete);
  }
});
