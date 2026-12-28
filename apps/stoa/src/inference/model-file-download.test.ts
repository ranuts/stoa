import { describe, expect, test } from "nsh/test";
import { downloadHfFile, parseHfFileHeaders, type ModelDownloadIo } from "./model-file-download";

const REV = "a".repeat(40);
const GOOD = "good-model";
const sha = (content: string) => (content === GOOD ? "b" : "c").repeat(64);
const HEADERS = `HTTP/2 302\r\nx-repo-commit: ${REV}\r\nx-linked-size: ${GOOD.length}\r\nx-linked-etag: "${sha(GOOD)}"\r\n`;
const DEST = "/m/x.gguf";
const PART = `${DEST}.${sha(GOOD).slice(0, 12)}.part`;

function fakeDisk(initial: Record<string, string>, headers: string | null, served = GOOD) {
  const files = new Map(Object.entries(initial));
  const urls: string[] = [];
  const io: ModelDownloadIo = {
    headers: async () => {
      if (headers === null) throw new Error("offline");
      return headers;
    },
    fetchTo: async (url, path) => {
      urls.push(url);
      const had = files.get(path) ?? "";
      files.set(path, had + served.slice(had.length));
    },
    sha256: async (path) => sha(files.get(path) ?? ""),
    size: async (path) => files.get(path)?.length ?? null,
    rename: async (from, to) => {
      files.set(to, files.get(from) ?? "");
      files.delete(from);
    },
    unlink: async (path) => {
      files.delete(path);
    },
  };
  const download = (keepExisting = false) =>
    downloadHfFile({ repo: "org/x", path: "x.gguf", destPath: DEST, keepExisting }, io);
  return { files, urls, download };
}

describe("model file download", () => {
  test("takes the pinned revision and keeps only a file with the right checksum", async () => {
    const { files, urls, download } = fakeDisk({}, HEADERS);
    expect(await download()).toBe(REV);
    expect(urls).toEqual([`https://huggingface.co/org/x/resolve/${REV}/x.gguf`]);
    expect([...files]).toEqual([[DEST, GOOD]]);
  });

  test("a damaged download never replaces the model and leaves nothing to resume", async () => {
    const { files, download } = fakeDisk({ [DEST]: "old" }, HEADERS, "evil-model");
    await expect(download()).rejects.toThrow(/checksum/);
    expect([...files]).toEqual([[DEST, "old"]]);
  });

  test("resumes an interrupted download, and starts over when the rest was another file", async () => {
    const resumed = fakeDisk({ [PART]: "good-" }, HEADERS);
    await resumed.download();
    expect(resumed.urls.length).toBe(1);
    expect(resumed.files.get(DEST)).toBe(GOOD);

    // Left by an app version that did not record which upload it was
    const mixed = fakeDisk({ [`${DEST}.part`]: "OLD!!" }, HEADERS);
    await mixed.download();
    expect(mixed.urls.length).toBe(2);
    expect([...mixed.files]).toEqual([[DEST, GOOD]]);
  });

  test("a finished part of a split model is kept only when it belongs to this revision", async () => {
    const same = fakeDisk({ [DEST]: GOOD }, HEADERS);
    await same.download(true);
    expect(same.urls.length).toBe(0);

    const older = fakeDisk({ [DEST]: "older-file" }, HEADERS);
    await older.download(true);
    expect(older.files.get(DEST)).toBe(GOOD);
  });

  test("nothing is downloaded unchecked because the site did not answer", async () => {
    const { files, urls, download } = fakeDisk({ [`${DEST}.part`]: "OLD!!" }, null);
    await expect(download()).rejects.toThrow(/offline/);
    expect(urls.length).toBe(0);
    expect([...files.keys()]).toEqual([`${DEST}.part`]);
  });

  test("a refusal is not taken for a file without a checksum", async () => {
    const { files, urls, download } = fakeDisk({ [`${DEST}.part`]: "OLD!!" }, "HTTP/2 429\r\n\r\n");
    await expect(download()).rejects.toThrow(/429/);
    expect(urls.length).toBe(0);
    expect([...files.keys()]).toEqual([`${DEST}.part`]);
  });

  test("a file without a published checksum is downloaded from the start", async () => {
    const { files, urls, download } = fakeDisk({ [`${DEST}.part`]: "OLD!!" }, "HTTP/2 200\r\n\r\n");
    await download();
    expect(urls[0]).toContain("/resolve/main/");
    expect(files.get(DEST)).toBe(GOOD);
    expect(parseHfFileHeaders("HTTP/2 200\r\netag: \"abc\"\r\n")).toBeNull();
  });
});
