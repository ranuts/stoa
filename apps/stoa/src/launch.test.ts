import { expect, open, test } from "nsh/test";

test("a message sent right after the start keeps its place next to the saved threads, also on disk", async () => {
  const app = await open("./launch.fixture.tsx", { platform: "ios", width: 390, height: 800 });
  // The keychain can take seconds; until then the threads are there and the message waits
  await app.waitFor("text:threads: , Saved thread");
  expect(app.texts()).toContain("waiting: sent early");
  await app.press("unlock");
  // Nothing listens at the address of the model, so the request ends as failed, but it is there
  await app.waitFor("text:open: sent early, failed");
  expect(app.texts()).toContain("threads: sent early, Saved thread");
  expect(app.texts()).toContain("waiting: ");
  await app.press("read disk");
  await app.waitFor("text:on disk: Saved thread, sent early");
});
