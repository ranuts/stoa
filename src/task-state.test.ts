import { describe, expect, test } from "nsh/test";
import { changedFiles, groupTasks, taskHeading, taskStateOf, toTurns } from "./task-state";
import type { ChatMessage, Session } from "./types";

const msg = (id: string, role: "user" | "assistant", extra: Partial<ChatMessage> = {}): ChatMessage => ({
  id,
  role,
  content: id,
  ...extra,
});
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  id,
  title: id,
  messages: [msg(`${id}-u`, "user")],
  updatedAt: 1,
  ...extra,
});

describe("Items and their states", () => {
  test("puts an item where the user has to look for it", () => {
    const activity = { generatingSessionId: "a", needsUser: true, queuedSessionIds: ["b"] };
    expect(taskStateOf("a", activity)).toBe("waiting");
    expect(taskStateOf("a", { ...activity, needsUser: false })).toBe("running");
    expect(taskStateOf("b", activity)).toBe("queued");
    expect(taskStateOf("c", activity)).toBe("done");

    const groups = groupTasks(
      [
        session("blank", { messages: [] }),
        session("lazy", { messages: [], messagesLoaded: false, updatedAt: 5 }),
        session("b"),
        session("old", { updatedAt: 2, pinned: true }),
        session("new", { updatedAt: 9 }),
        session("a"),
      ],
      { ...activity, needsUser: false },
    );
    expect(groups.waiting).toEqual([]);
    expect(groups.active.map((s) => s.id)).toEqual(["a", "b"]);
    expect(groups.done.map((s) => s.id)).toEqual(["old", "new", "lazy"]);
  });

  test("keeps an item that stopped on an error apart from the finished ones", () => {
    const activity = { generatingSessionId: null, needsUser: false, queuedSessionIds: [] };
    const groups = groupTasks(
      [
        session("ok"),
        session("bad", { messages: [msg("u", "user"), msg("a", "assistant", { error: "boom" })] }),
        session("bad-unread", { messages: [], messagesLoaded: false, failed: true }),
      ],
      activity,
    );
    expect(groups.failed.map((s) => s.id)).toEqual(["bad", "bad-unread"]);
    expect(groups.done.map((s) => s.id)).toEqual(["ok"]);
  });

  test("pairs requests with replies and shows the full request as the heading", () => {
    const turns = toTurns([msg("u1", "user"), msg("a1", "assistant"), msg("u2", "user")]);
    expect(turns.map((t) => [t.user?.id, t.reply?.id])).toEqual([
      ["u1", "a1"],
      ["u2", undefined],
    ]);
    const text = "登录接口偶发 401，帮我看看刷新逻辑，找到原因就修掉，再补上测试";
    const messages = [msg("u", "user", { content: text })];
    expect(taskHeading(session("s", { title: `${text.slice(0, 20)}…`, messages }))).toBe(text);
    expect(taskHeading(session("s", { title: "登录问题", messages }))).toBe("登录问题");
  });

  test("lists each written file once with its writes in order, without refused ones", () => {
    const write = (id: string, name: string, path: string, result = '{"ok":true}') => ({
      id,
      name,
      args: JSON.stringify({ path, content: "x" }),
      result,
    });
    const files = changedFiles(
      msg("a", "assistant", {
        toolCalls: [
          write("1", "write_text_file", "a.ts"),
          write("2", "edit_file", "b.ts", 'User denied execution of "edit_file".'),
          write("3", "edit_file", "a.ts"),
          write("4", "run_shell", "c.ts"),
        ],
      }),
    );
    expect(files.map((f) => [f.path, f.writes.map((w) => w.id)])).toEqual([["a.ts", ["1", "3"]]]);
  });
});
