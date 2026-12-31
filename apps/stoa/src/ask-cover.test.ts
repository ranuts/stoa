import { expect, open, test } from "nsh/test";

const openPhone = () => open("./ask-cover.fixture.tsx", { platform: "ios", width: 390, height: 844 });

test("a request that was seen is not raised over the next page, a new one is", async () => {
  const app = await openPhone();
  await app.press("ask one");
  await app.press("cover");
  expect(app.texts()).not.toContain("raised one");
  await app.press("ask two");
  expect(app.texts()).toContain("raised two");
});

test("a request that came while the page was covered counts as seen once the page is back", async () => {
  const app = await openPhone();
  await app.press("cover");
  await app.press("ask one");
  expect(app.texts()).toContain("raised one");
  await app.press("uncover");
  await app.press("cover");
  expect(app.texts()).not.toContain("raised one");
});

test("with several requests, each is raised only until it was seen", async () => {
  const app = await openPhone();
  await app.press("ask one");
  await app.press("ask two");
  await app.press("cover");
  await app.press("ask one");
  expect(app.texts()).not.toContain("raised one");
});

test("a request that came during a search is still raised over the next page", async () => {
  const app = await openPhone();
  await app.press("search");
  await app.press("ask one");
  expect(app.texts()).not.toContain("raised one");
  await app.press("cover");
  expect(app.texts()).toContain("raised one");
});

test("Escape closes the sidebar and leaves the request behind it alone", async () => {
  const app = await openPhone();
  await app.press("run");
  await app.press("ask one");
  await app.press("sidebar");
  await app.press("escape");
  expect(app.texts()).toContain("answers 0 sidebar false");
});
