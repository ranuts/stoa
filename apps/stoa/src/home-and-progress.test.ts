import { describe, expect, open, test } from "nsh/test";
import en from "../locales/en.json";
import { greetingKey, lastWords } from "./components/task/HomeIntro";
import { formatClock } from "./components/task/RunningSteps";
import { clockGapOf } from "./remote-sessions";
import { makeSession } from "./store/useAppStore";
import { changedFiles } from "./task-state";
import type { ChatMessage, ToolCallRecord } from "./types";

const reply = (toolCalls: ToolCallRecord[]): ChatMessage => ({ id: "a", role: "assistant", content: "", toolCalls });
const step = (over: Partial<ToolCallRecord>): ToolCallRecord => ({ id: "t", name: "Edit", args: "{}", status: "done", ...over });

describe("The home page", () => {
  test("greets by the time of day", () => {
    expect([5, 11, 12, 17, 18, 22, 23, 4].map(greetingKey)).toEqual([
      "home.morning",
      "home.morning",
      "home.afternoon",
      "home.afternoon",
      "home.evening",
      "home.evening",
      "home.night",
      "home.night",
    ]);
  });

  test("shows the first readable line of the newest message without its marks", () => {
    const saying = (content: string) =>
      lastWords({ ...makeSession("t"), messages: [{ id: "u", role: "user", content: "Ask" }, { id: "a", role: "assistant", content }] });
    expect(saying("---\n## **Three** places changed\nmore")).toBe("Three places changed");
    expect(saying("See [the page](https://a.example/x)")).toBe("See the page");
    expect(saying("")).toBe("Ask");
  });
});

test("the time a reply takes is shown as a clock", () => {
  expect([0, 9_900, 65_000, 3_600_000 + 62_000].map(formatClock)).toEqual(["0:00", "0:09", "1:05", "1:01:02"]);
});

describe("The files a program changed", () => {
  test("come from the steps of Claude Code", () => {
    const args = JSON.stringify({ file_path: "/p/a.ts", old_string: "1", new_string: "2" });
    expect(changedFiles(reply([step({ args })])).map((f) => f.path)).toEqual(["/p/a.ts"]);
    expect(changedFiles(reply([step({ args, status: "error" })]))).toEqual([]);
    expect(changedFiles(reply([step({ args, status: "running" })]))).toEqual([]);
    expect(changedFiles(reply([step({ name: "Read", args })]))).toEqual([]);
  });

  test("come from the changes it reports, each under its own file", () => {
    const edits = [
      { path: "/p/a.ts", before: "", after: "1" },
      { path: "/p/b.ts", before: "2", after: "" },
    ];
    const files = changedFiles(reply([step({ name: "apply_patch", edits })]));
    expect(files.map((f) => [f.path, f.writes[0]?.edits?.length])).toEqual([
      ["/p/a.ts", 1],
      ["/p/b.ts", 1],
    ]);
  });
});

test("the clocks of a phone and a computer count as equal while the difference may be the way", () => {
  expect([900, 600_000, -600_000].map(clockGapOf)).toEqual([0, 600_000, -600_000]);
});

describe("The card of a running reply", () => {
  const nowSays = async (...changes: string[]) => {
    const app = await open("./running-steps.fixture.tsx", { width: 600, height: 400 });
    for (const change of changes) await app.press(change);
    return app.texts();
  };

  test("says that the answer is written only while it grows", async () => {
    expect(await nowSays("write")).toContain(en.task.nowWriting);
    expect(await nowSays("write", "step")).not.toContain(en.task.nowWriting);
    expect(await nowSays("write", "step", "save")).not.toContain(en.task.nowWriting);
    expect(await nowSays("write", "step", "write", "save")).toContain(en.task.nowWriting);
  });

  test("counts a step without any output as done", async () => {
    expect(await nowSays("step")).toContain("✓");
  });
});

test("a name that was not changed is not saved", async () => {
  const app = await open("./running-steps.fixture.tsx", { width: 600, height: 400 });
  await app.press("rename");
  await app.keyboard.press("enter");
  expect(app.texts()).toContain("saved null");
});

test("on a phone the files a reply changed come after its text", async () => {
  const app = await open("./message-list.fixture.tsx", { platform: "ios", width: 390, height: 844 });
  await app.press("changed a file");
  const texts = app.texts();
  const card = texts.findIndex((t) => t.includes("login.ts"));
  expect(card).toBeGreaterThan(texts.indexOf("Two things."));
});
