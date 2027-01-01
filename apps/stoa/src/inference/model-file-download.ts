import * as fs from "fs/promises";
import { run } from "process";
import { detectPlatform, escapePsSingle } from "../platform";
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
  /** What still fits on the disk; null when it cannot be told, and then the download simply starts. */
  freeBytes?: () => Promise<number | null>;
  /** Optional content sanity check for unchecked downloads (e.g. GGUF magic header). */
  validateUnchecked?: (path: string) => Promise<void>;
}

/** The file is larger than what is left on the disk. */
export class DiskFullError extends Error {
  constructor(
    readonly neededBytes: number,
    readonly freeBytes: number,
  ) {
    super(`Not enough disk space: ${neededBytes} bytes needed, ${freeBytes} free`);
  }
}

const HEADERS_RETRY_MS = 1000;
const HASH_TIMEOUT_MS = 30 * 60_000;

function isTrustedHfRedirectHost(urlStr: string): boolean {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    return (
      host === "huggingface.co" ||
      host.endsWith(".huggingface.co") ||
      host === "hf.co" ||
      host.endsWith(".hf.co") ||
      host.endsWith(".cloudfront.net")
    );
  } catch {
    return false;
  }
}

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
  validateUnchecked: async (filePath) => {
    const baseName = filePath.toLowerCase().replace(/\.part$/, "");
    if (!baseName.endsWith(".gguf")) return;
    const st = await fs.stat(filePath).catch(() => null);
    if (!st || st.size < 4) {
      throw new Error("Downloaded GGUF file is empty or truncated.");
    }
    const plat = detectPlatform();
    const res =
      plat === "windows"
        ? await run(
            "powershell.exe",
            [
              "-NoProfile",
              "-Command",
              `$fs=[System.IO.File]::OpenRead('${escapePsSingle(filePath)}'); try { $b=New-Object byte[] 4; [void]$fs.Read($b,0,4); [System.Text.Encoding]::ASCII.GetString($b) } finally { $fs.Dispose() }`,
            ],
            { timeoutMs: 5000 },
          )
        : await run("sh", ["-c", 'dd if="$1" bs=4 count=1 2>/dev/null', "sh", filePath], {
            timeoutMs: 5000,
          });
    if (res.code === 0 && res.stdout.slice(0, 4) !== "GGUF") {
      throw new Error("Downloaded file is not a valid GGUF binary (missing GGUF magic header).");
    }
  },
};

// macOS frees up what other programs only keep in reserve, which `df` does not count
const MACOS_FREE_SPACE = `ObjC.import("Foundation");
function run([dir]) {
  const key = "NSURLVolumeAvailableCapacityForImportantUsageKey";
  const values = $.NSURL.fileURLWithPath(dir).URLByResolvingSymlinksInPath.resourceValuesForKeysError($([key]), null);
  return String(ObjC.deepUnwrap(values)[key]);
}`;

/** Bytes a download to `dir` can take; null when the system does not say. */
export async function freeDiskBytes(dir: string, platform = detectPlatform(), execute = run): Promise<number | null> {
  const [cmd, ...args] =
    platform === "macos"
      ? ["/usr/bin/osascript", "-l", "JavaScript", "-e", MACOS_FREE_SPACE, dir]
      : platform === "windows"
        ? [
            "powershell.exe",
            "-NoProfile",
            "-Command",
            `([System.IO.DriveInfo][System.IO.Path]::GetPathRoot('${escapePsSingle(dir)}')).AvailableFreeSpace`,
          ]
        : ["sh", "-c", `df -Pk "$1" | awk 'NR==2 {printf "%.0f", $4 * 1024}'`, "sh", dir];
  try {
    const res = await execute(cmd, args, { timeoutMs: 5000 });
    const bytes = Number(res.stdout.trim());
    // macOS says 0 for disks it cannot judge
    return res.code === 0 && bytes > 0 ? bytes : null;
  } catch {
    return null;
  }
}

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
  file: {
    repo: string;
    path: string;
    destPath: string;
    revision?: string;
    keepExisting: boolean;
    /** What else is downloaded after this file and needs space too. */
    bytesToFollow?: number;
  },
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
  const rawHeaders = await describe().catch(async () => {
    await new Promise((r) => setTimeout(r, HEADERS_RETRY_MS));
    return describe();
  });
  const info = parseHfFileHeaders(rawHeaders);

  if (!info) {
    const contentType = /^content-type:\s*([^\r\n]+)/im.exec(rawHeaders)?.[1].trim().toLowerCase() ?? "";
    if (contentType.startsWith("text/html")) {
      throw new Error("Unexpected HTML response instead of model binary (check network/proxy).");
    }
    const location = /^location:\s*([^\r\n]+)/im.exec(rawHeaders)?.[1].trim() ?? "";
    if (location && /^https?:\/\//i.test(location) && !isTrustedHfRedirectHost(location)) {
      throw new Error(`Blocked unexpected redirect outside Hugging Face: ${location}`);
    }
    if (hasDest) return file.revision;
    // What is there may come from another upload, and nothing would tell
    await io.unlink(`${destPath}.part`).catch(() => undefined);
    await io.fetchTo(hfFileUrl(repo, path, file.revision), `${destPath}.part`);
    if (io.validateUnchecked) {
      try {
        await io.validateUnchecked(`${destPath}.part`);
      } catch (err) {
        await io.unlink(`${destPath}.part`).catch(() => undefined);
        throw err;
      }
    }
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
  const missingBytes = info.size - ((await io.size(partPath)) ?? 0);
  const neededBytes = missingBytes + (file.bytesToFollow ?? 0);
  const free = missingBytes > 0 ? await io.freeBytes?.() : null;
  if (typeof free === "number" && free < neededBytes) throw new DiskFullError(neededBytes, free);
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
