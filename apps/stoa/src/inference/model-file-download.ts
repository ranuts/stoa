import * as fs from "fs/promises";
import { run } from "process";
import { detectPlatform } from "../platform";
import { sha256OfFile } from "../runtime-installer";

/** What Hugging Face says about one file of a repository right now. */
export interface HfFileInfo {
  revision: string;
  size: number;
  sha256: string;
}

export interface ModelDownloadIo {
  /** The response headers of a HEAD request, unredirected; rejects when there is no answer. */
  headers: (url: string) => Promise<string>;
  /** Downloads into `path`, going on where an earlier attempt stopped. */
  fetchTo: (url: string, path: string) => Promise<void>;
  sha256: (path: string) => Promise<string>;
  size: (path: string) => Promise<number | null>;
  rename: (from: string, to: string) => Promise<void>;
  unlink: (path: string) => Promise<void>;
}

const HEADERS_RETRY_MS = 1000;
const HASH_TIMEOUT_MS = 30 * 60_000;

export const modelDownloadIo: Omit<ModelDownloadIo, "fetchTo"> = {
  headers: async (url) => {
    const res = await run("curl", ["-sSI", "--connect-timeout", "15", "--max-time", "30", url], {
      timeoutMs: 35_000,
    });
    if (res.code !== 0) throw new Error(res.stderr.trim() || `curl exited with code ${res.code}`);
    return res.stdout;
  },
  sha256: (path) => sha256OfFile(path, detectPlatform(), { run }, HASH_TIMEOUT_MS),
  size: async (path) => (await fs.stat(path).catch(() => null))?.size ?? null,
  rename: fs.rename,
  unlink: fs.unlink,
};

export function hfFileUrl(repo: string, path: string, revision = "main"): string {
  return `https://huggingface.co/${repo}/resolve/${revision}/${path}`;
}

/** Reads Hugging Face's own headers; null when any is missing, as for files outside its large-file storage. */
export function parseHfFileHeaders(raw: string): HfFileInfo | null {
  const header = (name: string) =>
    new RegExp(`^${name}:\\s*"?([^"\\r\\n]+)"?\\s*$`, "im").exec(raw)?.[1].trim() ?? "";
  const revision = header("x-repo-commit");
  const size = Number(header("x-linked-size"));
  const sha256 = header("x-linked-etag").toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(revision) || !/^[0-9a-f]{64}$/.test(sha256) || !(size > 0)) return null;
  return { revision, size, sha256 };
}

async function matches(path: string, info: HfFileInfo, io: ModelDownloadIo): Promise<boolean> {
  return (await io.size(path)) === info.size && (await io.sha256(path)) === info.sha256;
}

/**
 * Downloads one repository file to `destPath`, which only ever holds a complete, checked file.
 * Returns the revision it came from so the other parts of a split model can be taken from the same one.
 * When Hugging Face does not describe the file, it is downloaded as it is, unchecked.
 */
export async function downloadHfFile(
  file: { repo: string; path: string; destPath: string; revision?: string; keepExisting: boolean },
  io: ModelDownloadIo,
  onVerify: () => void = () => {},
): Promise<string | undefined> {
  const { repo, path, destPath, keepExisting } = file;
  const hasDest = keepExisting && (await io.size(destPath)) !== null;
  const describe = async () => {
    const raw = await io.headers(hfFileUrl(repo, path, file.revision));
    // The last one counts: a proxy may answer first
    const status = Number([...raw.matchAll(/^HTTP\/[\d.]+ (\d{3})/gim)].at(-1)?.[1] ?? 0);
    if (status < 200 || status >= 400) throw new Error(`Hugging Face did not describe the file (HTTP ${status})`);
    return raw;
  };
  // Without an answer nothing could be checked, so that is an error, not a reason to go on unchecked
  const info = parseHfFileHeaders(
    await describe().catch(async () => {
      await new Promise((r) => setTimeout(r, HEADERS_RETRY_MS));
      return describe();
    }),
  );

  if (!info) {
    if (hasDest) return file.revision;
    // What is there may come from another upload, and nothing would tell
    await io.unlink(`${destPath}.part`).catch(() => undefined);
    await io.fetchTo(hfFileUrl(repo, path, file.revision), `${destPath}.part`);
    await io.rename(`${destPath}.part`, destPath);
    return file.revision;
  }

  if (hasDest) {
    onVerify();
    if (await matches(destPath, info, io)) return info.revision;
  }
  // Named after the content, so a newer upload never continues an older download
  const partPath = `${destPath}.${info.sha256.slice(0, 12)}.part`;
  if ((await io.size(partPath)) === null && (await io.size(`${destPath}.part`)) !== null) {
    await io.rename(`${destPath}.part`, partPath);
  }
  for (;;) {
    const had = (await io.size(partPath)) ?? 0;
    // curl reports an error when asked to continue a file that is already whole
    if (had < info.size) await io.fetchTo(hfFileUrl(repo, path, info.revision), partPath);
    onVerify();
    if (await matches(partPath, info, io)) break;
    await io.unlink(partPath);
    if (had === 0) {
      throw new Error("The downloaded file is damaged (checksum mismatch) and was removed. Try again.");
    }
    // What an earlier attempt left was not this file: once more from the start
  }
  await io.rename(partPath, destPath);
  return info.revision;
}
