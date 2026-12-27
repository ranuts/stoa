import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import { createToasts, type Toast } from "./web-toasts";

beforeEach(() => void jest.useFakeTimers());
afterEach(() => void jest.useRealTimers());

function toasts() {
  let shown: readonly Toast[] = [];
  const show = createToasts((t) => (shown = t));
  return { show, texts: () => shown.map((t) => t.text), undo: (i: number) => shown[i].undo?.() };
}

test("Undo stays usable for its time while other messages come and go", () => {
  const { show, texts, undo } = toasts();
  const undone: string[] = [];
  show("Deleted one", () => undone.push("one"));
  jest.advanceTimersByTime(1000);
  show("Copied");
  show("Saved");
  show("Deleted two", () => undone.push("two"));
  expect(texts()).toEqual(["Deleted one", "Deleted two"]);
  show("Copied");
  jest.advanceTimersByTime(6000);
  expect(texts()).toEqual(["Deleted one", "Deleted two"]);
  undo(0);
  expect(undone).toEqual(["one"]);
  expect(texts()).toEqual(["Deleted two"]);
  jest.advanceTimersByTime(2000);
  expect(texts()).toEqual([]);
});
