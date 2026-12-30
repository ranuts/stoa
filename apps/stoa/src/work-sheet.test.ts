import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const openPhone = () => open("./work-sheet.fixture.tsx", { platform: "ios", width: 390, height: 844 });
const words = en.workSheet;

test("a paired phone asks the computer once, then shows each changed file", async () => {
  const app = await openPhone();
  await app.press("changes");
  expect(app.texts()).toContain(words.loading);
  expect(app.texts()).toContain("log ask:t:a1");
  await app.press("answer");
  expect(app.texts()).toContain("2 files changed");
  expect(app.texts()).toContain("app.ts");
  await app.press("label:docs/guide.md");
  expect(app.texts()).toContain("+ text of docs/guide.md");
  // The computer sends the content only for the replies opened last
  await app.press("forget");
  expect(app.texts()).toContain("+ text of docs/guide.md");
  expect(app.texts()).toContain("log ask:t:a1");
});

test("a page that was made opens with its content and can be copied", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("page");
  await app.press(en.workspace.codeTab);
  expect(app.texts()).toContain("<b>page source</b>");
  await app.press("back");
  await app.press("notes");
  expect(app.texts()).toContain("plain notes");
  expect(app.texts().includes(en.workspace.previewTab)).toBe(false);
});

test("without the computer it says so, and shows the content once it is back", async () => {
  const app = await openPhone();
  await app.press("offline");
  await app.press("changes");
  expect(app.texts()).toContain(words.offline);
  expect(app.texts()).toContain("log ");
  await app.press("online");
  expect(app.texts()).toContain("log ask:t:a1");
});

test("a refused request can be tried again", async () => {
  const app = await openPhone();
  await app.press("refuse");
  await app.press("changes");
  expect(app.texts()).toContain(words.failed);
  await app.press("accept");
  await app.press(en.task.retry);
  expect(app.texts()).toContain(words.loading);
  expect(app.texts()).toContain("log ask:t:a1,ask:t:a1");
});

test("a reply that dropped out of the phone's list is asked for as well", async () => {
  const app = await openPhone();
  await app.press("reply not listed");
  await app.press("changes");
  expect(app.texts()).toContain(words.loading);
  await app.press("answer");
  expect(app.texts()).toContain("2 files changed");
});

test("what is too long to send says where to read it", async () => {
  const app = await openPhone();
  await app.press("answer long");
  await app.press("page");
  expect(app.texts()).toContain(words.tooLong);
  await app.press("changes");
  await app.press("label:src/app.ts");
  expect(app.texts()).toContain(words.clipped);
});

test("back closes the page once, then is free for the rest of the app", async () => {
  const app = await openPhone();
  await app.press("changes");
  await app.press("back");
  expect(app.texts().includes(words.loading)).toBe(false);
  await app.press("back");
  expect(app.texts()).toContain("log ask:t:a1,back:true,back:false");
});

test("what this device made itself, and a code block, open without asking a computer", async () => {
  const app = await openPhone();
  await app.press("snippet");
  expect(app.texts()).toContain("own content");
  await app.press("own");
  await app.press("changes");
  await app.press("label:src/app.ts");
  expect(app.texts()).toContain("+ text of src/app.ts");
  expect(app.texts()).toContain("log ");
});

test("a link to a changed file opens that file, and any other link says it cannot", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("link");
  expect(app.texts()).toContain("log ask:t:a1,file:true:false");
  expect(app.texts()).toContain("+ text of docs/guide.md");
  expect(app.texts().includes("+ text of src/app.ts")).toBe(false);
});

test("a link never opens another file that only ends the same", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("same end");
  expect(app.texts()).toContain("log file:false:false");
  await app.press("full path");
  expect(app.texts()).toContain("+ text of src/app.ts");
});

test("a page published again while it is open shows the new version", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("page");
  await app.press(en.workspace.codeTab);
  await app.press("republish");
  expect(app.texts()).toContain("second version");
});

test("changes are undone and committed from the phone, one thing at a time", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("changes");
  expect(app.texts()).toContain(words.undoAtComputer);
  await app.press("can act");
  expect(app.texts()).not.toContain(words.undoAtComputer);
  await app.press(en.commit.start);
  expect(app.texts().join("\n")).toContain(en.commit.ownBranch);
  await app.press(en.commit.withPr);
  expect(app.texts().join("\n")).toContain("commit:Fix it:main:true");
  await app.press(en.task.undoAll);
  expect(app.texts().join("\n")).toContain("undo:all");
  // The computer is at it
  expect(app.texts()).toContain(en.commit.running);
  expect(app.texts()).not.toContain(en.commit.start);
});

test("a computer that may only look offers neither", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("can act");
  await app.press("only look");
  await app.press("changes");
  expect(app.texts()).toContain(words.onlyLooking);
  expect(app.texts()).not.toContain(en.commit.start);
  expect(app.texts()).not.toContain(en.task.undoAll);
});

test("each file says how much changed and what became of undoing it", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("can act");
  await app.press("changes");
  const count = (text: string) => app.texts().filter((t) => t === text).length;
  expect(count("+1")).toBe(2);
  await app.press(`${en.common.undo} >> nth=0`);
  expect(app.texts().join("\n")).toContain("undo:src/app.ts");
  expect(count(words.undoing)).toBe(1);
  await app.press("one undone");
  expect(count(words.undone)).toBe(1);
  await app.press("told");
  expect(count(words.undoing)).toBe(0);
  expect(count(words.undone)).toBe(1);
  expect(count("+1")).toBe(1);
});

test("undoing is still shown when the page is opened again, and not while the computer is away", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("can act");
  await app.press("changes");
  await app.press(`${en.common.undo} >> nth=0`);
  await app.press("back");
  await app.press("changes");
  expect(app.texts()).toContain(words.undoing);
  await app.press("offline");
  expect(app.texts()).not.toContain(words.undoing);
});
