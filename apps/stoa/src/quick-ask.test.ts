import { expect, open, test } from "nsh/test";
import en from "../locales/en.json";

const words = en.quickAsk;

/** Asks a service that answers with these pieces, and returns what the window then shows. */
async function askFor(pieces: object[], finish: string | null) {
  const list = [...pieces.map((delta) => ({ delta })), ...(finish ? [{ delta: {}, finish_reason: finish }] : [])];
  const body = list.map((choice) => `data: ${JSON.stringify({ choices: [choice] })}\n\n`).join("");
  const app = await open("./quick-ask.fixture.tsx", {
    platform: "macos",
    network: { "POST https://fake.test/v1/chat/completions": { headers: { "content-type": "text/event-stream" }, body } },
  });
  await app.type(`text:${words.placeholder}`, "Why?");
  await app.press(words.send);
  const sent = JSON.parse(app.requests()[0].body ?? "{}") as { max_tokens?: number };
  return { texts: app.texts(), sent };
}

test("an answer that was cut off says so, and one that is whole does not", async () => {
  const cut = await askFor([{ content: "Half of it" }], "length");
  expect(cut.texts).toContain("Half of it");
  expect(cut.texts).toContain(words.cutOff);
  const whole = await askFor([{ content: "All of it" }], "stop");
  expect(whole.texts).toContain("All of it");
  expect(whole.texts.filter((t) => [words.cutOff, words.brokeOff].includes(t))).toEqual([]);
  // A long answer is not cut by this window
  expect((whole.sent.max_tokens ?? Infinity) >= 8192).toBe(true);
});

test("without an answer the window says why", async () => {
  expect((await askFor([{ reasoning_content: "Hmm" }], "length")).texts).toContain(words.emptyCutOff);
  expect((await askFor([], "stop")).texts).toContain(words.empty.replace("{{model}}", "M"));
  expect((await askFor([{ content: "Half" }], null)).texts).toContain(words.brokeOff);
});
