import { expect, test } from "nsh/test";
import { parseContentBlocks } from "./markdown";
import { createStreamPacer, parseStreamingBlocksCached } from "./stream-smooth";

test("a fast model's output is shown soon after it stops writing", async () => {
  let shown = "";
  const pacer = createStreamPacer((c) => {
    shown += c;
  }, 10);
  pacer.push("x".repeat(4000));
  // At the old cap of 95 characters per second this would take 26 seconds
  const deadline = Date.now() + 8000;
  while (shown.length <= 2500 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 50));
  expect(shown.length).toBeGreaterThan(2500);
  pacer.stop();
});

test("a growing message parses the same as parsing it in one go", () => {
  const full = "# Title\n\nFirst.\n\n```ts\nconst a = 1;\n\nconst b = 2;\n```\n\nLast.\n\nEnd.";
  for (let i = 1; i <= full.length; i++) parseStreamingBlocksCached(full.slice(0, i));
  expect(JSON.stringify(parseStreamingBlocksCached(full))).toBe(JSON.stringify(parseContentBlocks(full)));
  const other = "Other\n\nmessage.";
  expect(JSON.stringify(parseStreamingBlocksCached(other))).toBe(JSON.stringify(parseContentBlocks(other)));
});
