import { describe, expect, test } from "nsh/test";
import { describeToolCall } from "./components/ToolActivityTimeline";

const shown = (name: string, args: Record<string, string> = {}, locale: "en" | "zh" = "zh") => {
  const { verb, summary } = describeToolCall({ id: "1", name, args: JSON.stringify(args) }, locale);
  return [verb, summary].filter(Boolean).join(" ");
};

describe("the steps of a subscription program", () => {
  test("are named in the user's language, however the program writes them", () => {
    expect(["Read", "read_file", "Read File", "view_file"].map((name) => shown(name))).toEqual(
      Array(4).fill("读取文件"),
    );
    expect(["Bash", "run_command", "run_shell"].map((name) => shown(name, { command: "ls" }))).toEqual(
      Array(3).fill("运行命令 ls"),
    );
    expect(shown("run_command", { command: "ls" }, "en")).toBe("Run command ls");
    expect(shown("Grep", { path: "src", pattern: "todo" })).toBe("搜索文件内容 todo");
    expect(shown("ask_user", { question: "哪个目录？" })).toBe("向你提问 哪个目录？");
  });

  test("keep their own name when they are not known or come from another server", () => {
    expect(shown("some_new_tool")).toBe("some new tool");
    expect(shown("mcp_notes__read_file")).toBe("read file (notes)");
    expect(shown("cat read.txt")).toBe("cat read.txt");
  });
});
