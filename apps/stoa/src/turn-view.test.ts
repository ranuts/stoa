import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

for (const state of ["failed", "stop instead", "answer"]) {
  test(`every version of a reply stays one press away (${state})`, async () => {
    const app = await open("./turn-view.fixture.tsx", { platform: "macos", width: 700, height: 600 });
    if (state !== "failed") await app.press(state);
    expect(app.texts()).toContain("Version 2 of 2");
    expect(app.count(`label:${en.a11y.previousVersion}`)).toBe(1);
    await app.press(`label:${en.a11y.previousVersion}`);
    expect(app.texts()).toContain("log version:a:0");
  });
}

test("a program that is not signed in comes with the command that signs in", async () => {
  const app = await open("./turn-view.fixture.tsx", { platform: "macos", width: 700, height: 600 });
  expect(app.texts()).not.toContain(en.models.cliCopyLogin);
  await app.press("sign out");
  await app.press(en.models.cliCopyLogin);
  expect(app.texts().join("\n")).toContain("log Copied: claude login");
});
