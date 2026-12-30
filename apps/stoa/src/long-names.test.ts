import { describe, expect, open, test } from "nsh/test";
import en from "../locales/en.json";
import { LONG } from "./long-names";

type App = Awaited<ReturnType<typeof open>>;
type Node = ReturnType<App["layoutTree"]>[number];

const WINDOWS = [
  { platform: "ios", width: 375 },
  { platform: "macos", width: 620 },
  { platform: "macos", width: 860 },
  { platform: "macos", width: 1000 },
] as const;
const PAGES = ["scheduled", "changed files", "steps", "local models", "cloud models", "formula", "notice"];

const openPages = (at: (typeof WINDOWS)[number]) => open("./long-names.fixture.tsx", { ...at, height: 900 });

function find(nodes: Node[], testID: string): Node | null {
  for (const node of nodes) {
    const hit = node.testID === testID ? node : find(node.children, testID);
    if (hit) return hit;
  }
  return null;
}

const at = ({ frame: f }: Node) =>
  `${Math.round(f.x)},${Math.round(f.y)} ${Math.round(f.width)}x${Math.round(f.height)}`;
const covers = (a: Node, b: Node) => {
  const across = Math.min(a.frame.x + a.frame.width, b.frame.x + b.frame.width) - Math.max(a.frame.x, b.frame.x);
  const down = Math.min(a.frame.y + a.frame.height, b.frame.y + b.frame.height) - Math.max(a.frame.y, b.frame.y);
  return across > 1 && down > 1;
};

/** Whatever sticks out of the view it is in, and whatever lies over its neighbour. */
function misplaced(node: Node): string[] {
  const right = node.frame.x + node.frame.width;
  const shown = node.children.filter((c) => !c.hidden && c.frame.width > 0 && c.frame.height > 0);
  return shown.flatMap((child, i) => [
    ...(child.frame.x < node.frame.x - 1 || child.frame.x + child.frame.width > right + 1
      ? [`${child.type} ${at(child)} leaves ${node.type} ${at(node)}`]
      : []),
    ...shown.slice(i + 1).flatMap((other) =>
      covers(child, other) ? [`${child.type} ${at(child)} covers ${other.type} ${at(other)}`] : [],
    ),
    ...misplaced(child),
  ]);
}

describe("very long names stay in their row and off its controls", () => {
  for (const page of PAGES) {
    for (const size of WINDOWS) {
      test(`${page} at ${size.width}`, async () => {
        const app = await openPages(size);
        await app.press(`open ${page}`);
        if (page === "cloud models") await app.press("DeepSeek");
        const root = find(app.layoutTree(), "page");
        if (!root) throw new Error("the page is not on screen");
        expect(root.frame.width).toBe(size.width);
        expect(misplaced(root)).toEqual([]);
      });
    }
  }
});

test("a changed file shows its name, however long the folders before it are", async () => {
  for (const size of WINDOWS) {
    const app = await openPages(size);
    await app.press("open changed files");
    await app.press(en.task.seeChanges);
    const name = await app.layout("text:stream_guard_settings.fixture.ts");
    if (!name) throw new Error(`the file name is not on screen at ${size.width}`);
    expect(name.x > 0 && name.x + name.width < size.width).toBe(true);
    expect(app.shows(`label:${LONG.path}`)).toBe(true);
  }
});

test("a long command is cut in its row and whole once that is opened", async () => {
  const app = await openPages(WINDOWS[2]);
  await app.press("open steps");
  const before = app.count(`text:${LONG.command}`);
  await app.press(`id:timeline >> text:${LONG.command}`);
  expect(app.count(`text:${LONG.command}`)).toBe(before + 1);
});

test("a short notice is seen and a long one can be read to its end", async () => {
  for (const size of WINDOWS) {
    const app = await openPages(size);
    await app.press("open notice");
    const short = await app.layout("text:Saved");
    const long = await app.layout(`text:Could not save ${LONG.path}: ${LONG.words}`);
    expect((short?.width ?? 0) > 20).toBe(true);
    // More than the two lines a notice once had
    expect((long?.height ?? 0) > 40).toBe(true);
  }
});
