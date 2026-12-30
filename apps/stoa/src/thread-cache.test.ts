import { expect, test } from "nsh/test";
import { compactThreadHistory, dropOldPictures } from "./harness/rag";
import { buildDynamicTurnReminder } from "./harness/turn-prompts";
import type { ChatMessage } from "./types";

const say = (i: number, chars = 500): ChatMessage => ({
  id: `m${i}`,
  role: i % 2 ? "assistant" : "user",
  content: `${i} `.padEnd(chars, "x"),
});
const talk = (count: number) => Array.from({ length: count }, (_, i) => say(i));

test("a compacted thread keeps its beginning for the next questions, until it is full again", () => {
  const first = compactThreadHistory("t", talk(30), 10_000);
  expect(first.length).toBeLessThan(30);
  const next = compactThreadHistory("t", talk(32), 10_000);
  expect(next.slice(0, first.length)).toEqual(first);
  expect(next.length).toBe(first.length + 2);

  const later = compactThreadHistory("t", talk(60), 10_000);
  expect(later.reduce((sum, m) => sum + m.content.length, 0)).toBeLessThan(10_001);
  expect(later.at(-1)).toEqual(say(59));
});

test("an edited beginning, another thread or more room do not get the old digest", () => {
  const first = compactThreadHistory("a", talk(30), 10_000);
  const edited = talk(30).map((m, i) => (i === 15 ? { ...m, content: "something else" } : m));
  expect(compactThreadHistory("a", edited, 10_000)[0].content).toContain("something else");
  expect(compactThreadHistory("b", talk(32), 10_000)[1]).not.toEqual(first[1]);
  expect(compactThreadHistory("a", talk(30), 100_000)).toEqual(talk(30));
});

test("old pictures are left out several at a time, the newest ones never", () => {
  const image = { id: "i", name: "a.png", mimeType: "image/png", dataUrl: "data:image/png;base64,AA==" };
  const shown = (count: number) =>
    dropOldPictures(talk(count).map((m) => ({ ...m, images: [image] }))).map((m) => (m.images ? 1 : 0)).join("");
  expect(shown(5)).toBe("11111");
  expect(shown(6)).toBe("000011");
  expect(shown(9)).toBe("000011111");
  expect(shown(10)).toBe("0000000011");
});

test("a question in another language than the thread says so next to the question", () => {
  const remind = (lang: "zh" | "en", threadLang: "zh" | "en") =>
    buildDynamicTurnReminder({ memories: [], lang, threadLang });
  expect(remind("en", "zh")).toContain("answer it in English");
  expect(remind("zh", "en")).toContain("简体中文");
  expect(remind("en", "en")).not.toContain("answer it in English");
});
