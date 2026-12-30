import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const openAt = (width: number) => open("./reply-blocks.fixture.tsx", { platform: "macos", width, height: 900 });
type App = Awaited<ReturnType<typeof openAt>>;

function frame(app: App, selector: string) {
  const at = app.layout(selector);
  if (!at) throw new Error(`${selector} is not on screen`);
  return at;
}

test("steps keep their numbers around sub-items and code, which are moved in", async () => {
  const app = await openAt(700);
  const visible = app.texts();
  expect(visible.filter((t) => /^\d+\.$/.test(t))).toEqual(["1.", "2.", "3.", "4."]);
  const step = frame(app, "text:Set them up").x;
  const sub = frame(app, "text:pick a folder").x;
  expect(sub).toBeGreaterThan(step);
  expect(frame(app, "text:or make one").x).toBeGreaterThan(sub);
  expect(frame(app, `label:${en.a11y.copyCode}`).y).toBeGreaterThan(frame(app, "text:Start it").y);
  expect(frame(app, "text:Look at the result").x).toBe(step);
});

test("task items show whether they are done", async () => {
  const visible = (await openAt(700)).texts();
  expect(visible.indexOf("written") - visible.indexOf("☑")).toBe(1);
  expect(visible.indexOf("tested") - visible.indexOf("☐")).toBe(1);
  expect(visible.some((t) => t.includes("[x]") || t.includes("[ ]"))).toBe(false);
});

for (const width of [390, 700]) {
  test(`a small table ends with its last column, a wide one with the answer (${width})`, async () => {
    const app = await openAt(width);
    const copies = app.layoutTree().flatMap(function find(node): Array<{ id?: string | null; right: number }> {
      const table = node.testID === "small" || node.testID === "wide" ? node.children[0].children[0].children[0].children[0] : null;
      return table
        ? [{ id: node.testID, right: table.frame.x + table.frame.width }]
        : node.children.flatMap(find);
    });
    const lastColumn = frame(app, "text:State");
    const small = copies.find((c) => c.id === "small")?.right ?? 0;
    expect(small - lastColumn.x).toBeLessThan(100);
    expect(copies.find((c) => c.id === "wide")?.right).toBe(width - 16);
  });
}
