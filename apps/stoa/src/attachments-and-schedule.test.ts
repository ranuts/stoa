import { expect, test } from "nsh/test";
import { whenRun } from "./components/ScheduledPage";
import { handleDroppedFileUris } from "./controllers/session-actions";
import { isBinaryText } from "./harness/rag";
import { createAppStore } from "./store/useAppStore";

test("a dropped file that gives no text is named instead of ignored", async () => {
  const store = createAppStore(false);
  store.locale.set("en");
  const notices: string[] = [];
  await handleDroppedFileUris({
    uris: ["file:///missing/scan%201.pdf", "file:///missing/photo.png"],
    store,
    onImportGguf: async () => undefined,
    showNotice: (m) => void notices.push(m),
  });
  expect(notices.length).toBe(1);
  expect(notices[0]).toContain("scan 1.pdf, photo.png");
  expect(store.attachedDocs()).toEqual([]);
});

test("binary files are told from text in any language", () => {
  expect(isBinaryText("%PDF-1.7 ...")).toBe(true);
  expect(isBinaryText("PK\u0003\u0004word/document.xml")).toBe(true);
  expect(isBinaryText("a\uFFFD\uFFFDb\uFFFD")).toBe(true);
  expect(isBinaryText("中文笔记 and code {}")).toBe(false);
  expect(isBinaryText(`${"long text ".repeat(20)}\uFFFD`)).toBe(false);
});

test("a run on another day shows its date", () => {
  const now = new Date(2026, 11, 29, 12, 0).getTime();
  expect(whenRun(new Date(2026, 11, 29, 9, 5).getTime(), now)).toBe("09:05");
  expect(whenRun(new Date(2026, 11, 22, 9, 5).getTime(), now)).toBe("12-22 09:05");
});
