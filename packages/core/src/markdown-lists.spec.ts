import { describe, expect, test } from "bun:test";
import { parseContentBlocks } from "./markdown";

/** Each block as a reader sees it: its text behind its marker, two dashes for every level it is in. */
function outline(source: string): string[] {
  return parseContentBlocks(source).flatMap((b) => {
    const pad = "--".repeat(b.depth ?? 0);
    if (b.type !== "list") return [`${pad}${b.type}: ${"content" in b ? b.content : ""}`];
    return b.items.map((runs, i) => {
      const check = b.checks?.[i];
      const mark = b.ordered ? `${(b.start ?? 1) + i}.` : "•";
      return `${pad}${typeof check === "boolean" ? (check ? "[x]" : "[ ]") : mark} ${runs.map((r) => r.text).join("")}`;
    });
  });
}

describe("lists", () => {
  test("code on the line of its step stays with that step", () => {
    expect(outline("1. ```bash\nnpm install\n```\n2. ```bash\nnpm start\n```\n3. Open the page")).toEqual([
      "1. ",
      "--code: npm install",
      "2. ",
      "--code: npm start",
      "3. Open the page",
    ]);
  });

  test("a list that counts up on its own never shows a number twice", () => {
    expect(outline("1. a\n\n1. x\n2. y\n3. z")).toEqual(["1. a", "2. x", "3. y", "4. z"]);
  });

  test("a formula at the start of a sentence does not take what follows", () => {
    expect(outline("$$E=mc$$, where E is energy.\n\nNext\n\n1. a")).toEqual([
      "text: $E=mc$, where E is energy.",
      "text: Next",
      "1. a",
    ]);
  });

  test("very long lists and code are read in full and in time", () => {
    const start = performance.now();
    expect(outline("- [ ] x\n".repeat(16_000))).toHaveLength(16_000);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(outline(`- a\n\`\`\`\n${"l\n".repeat(130_000)}\`\`\``)).toHaveLength(2);
  });

  test("numbers go on after sub-items, which are one level in", () => {
    expect(outline("1. a\n2. b\n   - sub\n     1. deep\n3. c")).toEqual([
      "1. a",
      "2. b",
      "--• sub",
      "----1. deep",
      "3. c",
    ]);
  });

  test("a step keeps its code, text and quote, and the next step its number", () => {
    const steps = "1. Install\n\n   ```sh\n   if x\n     go\n   ```\n\n2. Run\n   it now\n\n   More.\n   > Note\n\n3. Done";
    expect(outline(steps)).toEqual([
      "1. Install",
      "--code: if x\n  go",
      "2. Run\nit now",
      "--text: More.",
      "--quote: Note",
      "3. Done",
    ]);
    expect(outline("1. Install\n```sh\nmake\n```\n2. Run")).toEqual(["1. Install", "code: make", "2. Run"]);
  });

  test("a list numbered 1. 1. 1. counts up, and a second list starts again", () => {
    expect(outline("1. a\n1. b\n   - s\n1. c")).toEqual(["1. a", "2. b", "--• s", "3. c"]);
    expect(outline("1. a\n2. b\n\n1. x\n2. y")).toEqual(["1. a", "2. b", "1. x", "2. y"]);
    expect(outline("1. a\n\nThen:\n\n1. x")).toEqual(["1. a", "text: Then:", "1. x"]);
  });

  test("sub-items are found with two, three or four spaces or a tab", () => {
    for (const pad of ["  ", "   ", "    ", "\t"]) {
      expect(outline(`1. a\n${pad}- b\n${pad}${pad}- c\n2. d`)).toEqual(["1. a", "--• b", "----• c", "2. d"]);
    }
  });

  test("task items carry whether they are done", () => {
    expect(outline("- [ ] open\n- [x] **done**\n- plain")).toEqual(["[ ] open", "[x] done", "• plain"]);
    expect(outline("- [site](https://a.b)")).toEqual(["• site"]);
  });

  test("what only looks like an item inside code, a formula, a table or a rule is left alone", () => {
    expect(outline("- a\n\n```\n- b\n1. c\n```")).toEqual(["• a", "code: - b\n1. c"]);
    expect(outline("- a\n\n- - -\n\n$$\nx\n- y\n$$").slice(1).map((l) => l.split(":")[0])).toEqual(["hr", "math"]);
    expect(parseContentBlocks("- a\n\na | b\n--- | ---\n- c | d")[1]).toEqual({
      type: "table",
      headers: ["a", "b"],
      rows: [["- c", "d"]],
    });
  });

  test("a long list is parsed quickly", () => {
    const long = Array.from({ length: 4000 }, (_, i) => `${i + 1}. step\n   - **part** of \`it\``).join("\n");
    const startedAt = performance.now();
    expect(parseContentBlocks(long).length).toBe(8000);
    expect(performance.now() - startedAt).toBeLessThan(1000);
  });
});
