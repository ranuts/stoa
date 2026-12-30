import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const openPhone = () => open("./result-card.fixture.tsx", { platform: "ios", width: 390, height: 844 });
const afterSoon = () => new Promise((done) => setTimeout(done, 2000));
const NOT_COMMITTED = en.result.notCommitted.replace("{{branch}}", "main");

test("the newest reply says at once what it changed and by how much, without being asked", async () => {
  const app = await openPhone();
  expect(app.texts()).toContain("log ask:t:a1");
  expect(app.texts()).toContain("Done. 4 files changed");
  expect(app.texts()).toContain("login.ts");
  expect(app.texts()).toContain(en.result.more.replace("{{count}}", "1"));
  expect(app.texts()).not.toContain(en.commit.start);
  await app.press("answer");
  expect(app.texts()).toContain("+8");
  expect(app.texts().filter((t) => t === "+2").length).toBe(3);
  await app.press("label:src/session.ts, +2 −0");
  await app.press(en.task.seeChanges);
  expect(app.texts()).toContain("log ask:t:a1,open:src/session.ts,open:all");
});

test("it is committed from its card, which then says so", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("can commit");
  expect(app.texts()).toContain(NOT_COMMITTED);
  await app.press(en.commit.start);
  expect(app.texts()).toContain(en.result.commitTitle);
  await app.press(en.commit.only);
  expect(app.texts().join("\n")).toContain("commit:Keep people signed in:main:false");
  expect(app.texts()).not.toContain(en.result.commitTitle);
  expect(app.texts()).toContain(en.commit.running);
  expect(app.texts()).not.toContain(en.commit.start);
  await app.press("committed");
  expect(app.texts()).toContain("Committed abc on main");
  expect(app.texts()).not.toContain(en.commit.start);
});

test("a changed message is still there after a commit was refused", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("can commit");
  await app.press(en.commit.start);
  await app.type(`label:${en.commit.message}`, " again");
  await app.press(en.commit.only);
  await app.press("refused");
  await app.press(en.commit.start);
  await app.press(en.commit.withPr);
  expect(app.texts().join("\n")).toContain("commit:Keep people signed in again:main:true");
});

test("undone files do not count, and a computer that may only look offers no commit", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("one undone");
  expect(app.texts()).toContain("+6");
  expect(app.texts()).toContain(en.workSheet.undone);
  await app.press("only look");
  expect(app.texts()).not.toContain(en.commit.start);
  expect(app.texts()).toContain(en.task.seeChanges);
});

test("it asks again when the computer is back, and a stopped reply does not say done", async () => {
  const app = await openPhone();
  await app.press("offline");
  await app.press("online");
  expect(app.texts()).toContain("log ask:t:a1,ask:t:a1");
  await app.press("stopped");
  expect(app.texts()).toContain(en.task.stoppedWithFiles.replace("{{count}}", "4"));
});

test("a changed message survives new states and a refusal, also on a reply that was committed before", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("committed before");
  expect(app.texts()).toContain(NOT_COMMITTED);
  await app.press("same state soon");
  await app.press(en.commit.start);
  await app.type(`label:${en.commit.message}`, " again");
  await afterSoon();
  await app.press(en.commit.only);
  await app.press("refused");
  await app.press(en.commit.start);
  await app.press(en.commit.withPr);
  expect(app.texts().join("\n")).toContain("commit:Keep people signed in again:main:true");
});

test("a message that was committed is not suggested for the next commit", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("can commit");
  await app.press(en.commit.start);
  await app.type(`label:${en.commit.message}`, " again");
  await app.press(en.commit.only);
  await app.press("committed");
  await app.press("committed before");
  await app.press(en.commit.start);
  await app.press(en.commit.withPr);
  expect(app.texts().join("\n")).toContain("commit:Keep people signed in:main:true");
});

test("the commit form does not wait for the diffs", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("can commit");
  await app.press("without diffs");
  expect(app.texts()).toContain("+8");
  await app.press(en.commit.start);
  expect(app.texts()).toContain(en.commit.only);
});

test("files that were not kept show no lines", async () => {
  const app = await openPhone();
  await app.press("discarded");
  expect(app.texts()).toContain(en.task.discardedFiles.replace("{{count}}", "4"));
  expect(app.texts().some((t) => t.startsWith("+"))).toBe(false);
});

test("a computer that only looks from now on says so in an open commit form", async () => {
  const app = await openPhone();
  await app.press("answer");
  await app.press("can commit");
  await app.press("only look soon");
  await app.press(en.commit.start);
  expect(app.texts()).toContain(en.commit.only);
  await afterSoon();
  expect(app.texts()).toContain(en.workSheet.onlyLooking);
});
