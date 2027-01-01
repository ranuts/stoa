import * as fs from "fs/promises";
import process from "process";
import type { ChatMessage, ImageAttachment } from "./types";

const ATTACHMENT_PREFIX = "attachment://";
const ATTACHMENT_REF_RE = /attachment:\/\/([a-zA-Z0-9_-]+\.b64)/g;
const PART_RE = /^([a-zA-Z0-9_-]+\.b64)(\.\d+)?$/;
const EXTERNALIZE_IMAGE_THRESHOLD = 8192;
/** The runtime writes at most this many bytes at a time and cannot append, so whatever is larger gets several files. */
export const WRITE_LIMIT = 8 * 1024 * 1024;
/** A picture is ASCII, so a character of it is a byte. */
const PART_CHARS = WRITE_LIMIT;
/** Even text of only three-byte characters fits. */
export const SAFE_CHARS = Math.floor(WRITE_LIMIT / 3);

let tmpWriteSeq = 0;

const RENAME_RETRY_MS = [50, 200];

async function renameWithRetries(from: string, to: string): Promise<void> {
  for (const delay of RENAME_RETRY_MS) {
    const isDone = await fs.rename(from, to).then(() => true, () => false);
    if (isDone) return;
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
  await fs.rename(from, to);
}

/** `onlyByRename` fails rather than write over the target, which an early end of the app would leave cut off. */
export async function atomicWriteText(targetPath: string, content: string, onlyByRename = false): Promise<void> {
  const tmpPath = `${targetPath}.tmp-${Date.now().toString(36)}-${(++tmpWriteSeq).toString(36)}`;
  try {
    await fs.writeFile(tmpPath, content);
    if (onlyByRename) return await renameWithRetries(tmpPath, targetPath);
    try {
      await fs.rename(tmpPath, targetPath);
    } catch {
      // Windows AV/FS lock fallback: direct overwrite then clean tmp
      await fs.writeFile(targetPath, content);
      await fs.unlink(tmpPath).catch(() => undefined);
    }
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw err;
  }
}

const utf8 = new TextEncoder();
const byteLength = (text: string): number => utf8.encode(text).length;

/** The text from `at` on, up to what fits into one file. */
export function writablePiece(text: string, at: number): string {
  const most = text.slice(at, at + WRITE_LIMIT);
  if (most.length <= SAFE_CHARS || byteLength(most) <= WRITE_LIMIT) return most;
  // Half of a character outside the basic plane would be lost
  const isPairSplit = /[\ud800-\udbff]/.test(text[at + SAFE_CHARS - 1]);
  return text.slice(at, at + SAFE_CHARS - (isPairSplit ? 1 : 0));
}

function attachmentsDirPath(dataDir = process.dataDir): string | null {
  return dataDir ? `${dataDir}/attachments` : null;
}

const HASH_FULL_LIMIT = 65_536;
const HASH_EDGE_CHARS = 8_192;
const HASH_MID_SAMPLES = 32_768;

function shortContentHash(text: string): string {
  const len = text.length;
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const mix = (ch: number, idx: number) => {
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + idx), 0x85ebca6b) >>> 0;
  };
  if (len <= HASH_FULL_LIMIT) {
    // Keep exact FNV seed & full-string hash for <=64 KiB pictures so existing attachment filenames stay stable
    for (let i = 0; i < len; i++) mix(text.charCodeAt(i), i);
  } else {
    // Bounded-time hash for multi-megabyte attachments so QuickJS never trips NSH's 2s single-call budget
    h1 = (h1 ^ len) >>> 0;
    h2 = (h2 ^ (len * 31)) >>> 0;
    for (let i = 0; i < HASH_EDGE_CHARS; i++) mix(text.charCodeAt(i), i);
    const midEnd = len - HASH_EDGE_CHARS;
    const step = Math.max(1, Math.floor((midEnd - HASH_EDGE_CHARS) / HASH_MID_SAMPLES));
    for (let i = HASH_EDGE_CHARS; i < midEnd; i += step) mix(text.charCodeAt(i), i);
    for (let i = midEnd; i < len; i++) mix(text.charCodeAt(i), i);
  }
  return `${h1.toString(36)}-${h2.toString(36)}`;
}

function safeAttachmentFile(id: string, dataUrl: string): string {
  const base = id.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 44);
  return `${base}-${shortContentHash(dataUrl)}.b64`;
}

/** Names of attachment files already worked out, because hashing the picture again takes long. */
const attachmentFiles = new WeakMap<ImageAttachment, { dataUrl: string; fileName: string }>();

export function attachmentFileOf(img: ImageAttachment): string {
  const known = attachmentFiles.get(img);
  if (known?.dataUrl === img.dataUrl) return known.fileName;
  const fileName = safeAttachmentFile(img.id, img.dataUrl);
  attachmentFiles.set(img, { dataUrl: img.dataUrl, fileName });
  return fileName;
}

export const belongsInFile = (img: ImageAttachment): boolean =>
  img.dataUrl.startsWith("data:") && img.dataUrl.length > EXTERNALIZE_IMAGE_THRESHOLD;

export const isLeftInFile = (img: ImageAttachment): boolean => img.dataUrl.startsWith(ATTACHMENT_PREFIX);

/** The first part is written last, so where it exists the others do too. */
async function writePicture(path: string, dataUrl: string): Promise<void> {
  if (await fs.exists(path).catch(() => false)) return;
  for (let part = Math.ceil(dataUrl.length / PART_CHARS) - 1; part >= 0; part--) {
    const text = dataUrl.slice(part * PART_CHARS, (part + 1) * PART_CHARS);
    await atomicWriteText(part === 0 ? path : `${path}.${part}`, text);
  }
}

async function readPicture(path: string): Promise<string> {
  const parts = [await fs.readFile(path, "utf8")];
  while (parts[parts.length - 1].length === PART_CHARS) {
    const next = `${path}.${parts.length}`;
    if (!(await fs.exists(next))) break;
    parts.push(await fs.readFile(next, "utf8"));
  }
  return parts.join("");
}

/** Moves large pictures into files of their own; one that cannot be written stays where it is. */
export async function externalizeImages(
  images: ImageAttachment[],
  dataDir = process.dataDir,
): Promise<ImageAttachment[]> {
  const aDir = attachmentsDirPath(dataDir);
  if (!aDir || !images.some(belongsInFile)) return images;
  await fs.mkdir(aDir, { recursive: true }).catch(() => undefined);
  const out: ImageAttachment[] = [];
  for (const img of images) {
    if (!belongsInFile(img)) {
      out.push(img);
      continue;
    }
    const fileName = attachmentFileOf(img);
    try {
      await writePicture(`${aDir}/${fileName}`, img.dataUrl);
      out.push({ ...img, dataUrl: `${ATTACHMENT_PREFIX}${fileName}` });
    } catch {
      out.push(img);
    }
  }
  return out;
}

const externalizedMessageCache = new WeakMap<ChatMessage, { dataDir: string; sig: string; result: ChatMessage }>();

export async function externalizeMessageImages(
  messages: ChatMessage[],
  dataDir = process.dataDir,
): Promise<ChatMessage[]> {
  const dirKey = dataDir ?? "";
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (!m.images || m.images.length === 0) {
      out.push(m);
      continue;
    }
    const images = await externalizeImages(m.images, dataDir);
    if (images === m.images) {
      out.push(m);
      continue;
    }
    // Preserve stable ChatMessage identity across saves so storage.ts `savedLines` WeakMap hits cleanly.
    const sig = images.map((img) => `${img.id}:${img.dataUrl}`).join("|");
    const cached = externalizedMessageCache.get(m);
    if (cached && cached.dataDir === dirKey && cached.sig === sig) {
      out.push(cached.result);
      continue;
    }
    const result = { ...m, images };
    externalizedMessageCache.set(m, { dataDir: dirKey, sig, result });
    out.push(result);
  }
  return out;
}

/** Puts pictures back in place of their files; one whose file has gone stays a reference. */
export async function hydrateImages(
  images: ImageAttachment[],
  dataDir = process.dataDir,
): Promise<ImageAttachment[]> {
  const aDir = attachmentsDirPath(dataDir);
  if (!aDir || !images.some(isLeftInFile)) return images;
  return Promise.all(
    images.map(async (img) => {
      if (!isLeftInFile(img)) return img;
      const fileName = img.dataUrl.slice(ATTACHMENT_PREFIX.length);
      if (!fileName || fileName.includes("/") || fileName.includes("..")) return img;
      try {
        const dataUrl = await readPicture(`${aDir}/${fileName}`);
        if (!dataUrl) return img;
        const shown = { ...img, dataUrl };
        attachmentFiles.set(shown, { dataUrl, fileName });
        return shown;
      } catch {
        return img;
      }
    }),
  );
}

export async function hydrateMessageImages(
  messages: ChatMessage[],
  dataDir = process.dataDir,
): Promise<ChatMessage[]> {
  const out: ChatMessage[] = [];
  for (const m of messages) {
    const images = m.images ? await hydrateImages(m.images, dataDir) : m.images;
    out.push(images === m.images ? m : { ...m, images });
  }
  return out;
}

export function attachmentNamesIn(text: string): string[] {
  return text.includes(ATTACHMENT_PREFIX) ? Array.from(text.matchAll(ATTACHMENT_REF_RE), (m) => m[1]) : [];
}

/** The picture that a file in `attachments/` belongs to, or null for other files. */
export const attachmentOfFile = (name: string): string | null => PART_RE.exec(name)?.[1] ?? null;

/** Every picture that a thread or a composer still shows. Rejects if one of their files is unreadable. */
export async function referencedAttachments(dataDir: string): Promise<Set<string>> {
  const found = new Set<string>();
  for (const [dir, ending] of [["threads", ".jsonl"], ["composer", ".json"]]) {
    const path = `${dataDir}/${dir}`;
    if (!(await fs.exists(path))) continue;
    for (const name of await fs.readdir(path)) {
      if (!name.endsWith(ending)) continue;
      for (const ref of attachmentNamesIn(await fs.readFile(`${path}/${name}`, "utf8"))) found.add(ref);
    }
  }
  return found;
}

/** Deletes those of the named pictures that nothing shows any more. */
export async function deleteUnusedAttachments(dataDir: string, names: Iterable<string>): Promise<void> {
  const unused = new Set(names);
  const aDir = attachmentsDirPath(dataDir);
  if (unused.size === 0 || !aDir) return;
  try {
    for (const name of await referencedAttachments(dataDir)) unused.delete(name);
    if (unused.size === 0) return;
    for (const file of await fs.readdir(aDir)) {
      if (unused.has(attachmentOfFile(file) ?? "")) await fs.unlink(`${aDir}/${file}`).catch(() => undefined);
    }
  } catch {
    // Without knowing what is in use nothing may go; the clean-up at a later launch tries again
  }
}

/*
 * Threads. One of up to 8 MiB is a single `<id>.jsonl` with a message per line. A larger one keeps
 * its newest messages there; the first line then names the `<id>.<token>.part` files with the
 * earlier ones. A part is never changed, only replaced by one of another name, so that replacing
 * `<id>.jsonl` switches from one state of the thread to the next at once.
 *
 * That first line is also a message. Versions that do not know parts show it, keep it when they
 * save, and find in it the pictures that are in use.
 */

/** Up to here new messages are written with the ones since the last part. */
const TAIL_MAX = 4 * 1024 * 1024;
/** What stays out of a new part, because the newest messages are the ones that change. */
const TAIL_KEEP = 1024 * 1024;

const THREAD_PART_RE = /^([a-zA-Z0-9_-]+)\.[a-z0-9-]+\.part$/;
const THREAD_PART_LEFTOVER_RE = /^[a-zA-Z0-9_-]+\.[a-z0-9-]+\.part\.tmp-[a-z0-9-]+$/;

export interface ThreadPart {
  file: string;
  /** To notice a file that was cut off. */
  chars: number;
  /** How many lines end in it; none in a file that holds only the beginning of a very long line. */
  lines: number;
  pictures?: string[];
}

interface PartsLine extends ChatMessage {
  storedParts: ThreadPart[];
}

export const isThreadPart = (name: string): boolean => THREAD_PART_RE.test(name);
export const isThreadPartOrLeftover = (name: string): boolean => isThreadPart(name) || THREAD_PART_LEFTOVER_RE.test(name);

const isPart = (part: Partial<ThreadPart> | null): part is ThreadPart =>
  typeof part?.file === "string" && isThreadPart(part.file) && Number.isInteger(part.chars) && Number.isInteger(part.lines);

/** The parts that the text of a thread file names. Throws if it names some that cannot be made out. */
function partsNamedIn(head: string): ThreadPart[] {
  const end = head.indexOf("\n");
  const first = end === -1 ? head : head.slice(0, end);
  // Within the text of a message the quotes would be escaped
  if (!first.includes('"storedParts":[')) return [];
  const { storedParts } = JSON.parse(first) as Partial<PartsLine>;
  if (storedParts === undefined) return [];
  if (!Array.isArray(storedParts) || !storedParts.every(isPart)) throw new Error("Unknown list of thread parts");
  return storedParts;
}

/** A message that only stands for parts, as an earlier version puts it into a backup, without them. */
export function withoutStoredParts(message: ChatMessage): ChatMessage {
  if (!("storedParts" in message)) return message;
  const { storedParts: _parts, ...kept } = message as PartsLine;
  return kept;
}

export interface StoredThread {
  /** A message per line. */
  text: string;
  parts: ThreadPart[];
}

async function readParts(dir: string, parts: ThreadPart[]): Promise<string> {
  const texts: string[] = [];
  for (const { file, chars } of parts) {
    const text = await fs.readFile(`${dir}/${file}`, "utf8");
    if (text.length !== chars) throw new Error(`Incomplete thread part ${file}`);
    texts.push(text);
  }
  return texts.join("");
}

/** Reads a thread file with its parts. Rejects when one of them is missing or incomplete. */
export async function readStoredThread(path: string): Promise<StoredThread> {
  const dir = path.slice(0, path.lastIndexOf("/"));
  let head = await fs.readFile(path, "utf8");
  for (;;) {
    const parts = partsNamedIn(head);
    if (parts.length === 0) return { text: head, parts };
    const end = head.indexOf("\n");
    try {
      return { text: (await readParts(dir, parts)) + (end === -1 ? "" : head.slice(end + 1)), parts };
    } catch (err) {
      // A save in the meantime may have replaced the parts
      const now = await fs.readFile(path, "utf8");
      if (now === head) throw err;
      head = now;
    }
  }
}

/** Lines that were stored, and in which parts. */
export interface StoredLines {
  lines?: string[];
  parts?: ThreadPart[];
}

/** The parts that hold what the thread still begins with, and how many of its lines that is. */
function unchangedParts(name: string, saved: StoredLines | undefined, lines: string[]): { kept: ThreadPart[]; count: number } {
  const { lines: before = [], parts = [] } = saved ?? {};
  let count = 0;
  let keptFiles = 0;
  for (const [i, part] of parts.entries()) {
    // A branch made by an earlier version names the parts of another thread
    if (THREAD_PART_RE.exec(part.file)?.[1] !== name) break;
    if (part.lines === 0) continue;
    const end = count + part.lines;
    if (end > lines.length) break;
    let at = count;
    while (at < end && lines[at] === before[at]) at++;
    if (at < end) break;
    count = end;
    keptFiles = i + 1;
  }
  return { kept: parts.slice(0, keptFiles), count };
}

/** Where the lines begin that stay out of the parts. */
function tailStart(lines: string[], from: number): number {
  const sizes = lines.slice(from).map((line) => byteLength(line) + 1);
  if (sizes.reduce((sum, n) => sum + n, 0) <= TAIL_MAX) return from;
  let start = lines.length;
  let room = TAIL_KEEP;
  while (start > from) {
    const size = sizes[start - 1 - from];
    // The newest message may still be growing
    if (size > (start === lines.length ? TAIL_MAX : room)) break;
    room -= size;
    start--;
  }
  return start;
}

/** Whole lines for each part. A very long one is alone, so that others are not written again with it. */
function linesPerPart(lines: string[]): string[][] {
  const groups: string[][] = [];
  let room = 0;
  for (const line of lines) {
    const size = byteLength(line) + 1;
    if (size > room || size > TAIL_MAX) {
      groups.push([]);
      room = WRITE_LIMIT;
    }
    groups[groups.length - 1].push(line);
    room = size > TAIL_MAX ? 0 : room - size;
  }
  return groups;
}

function fitsOneFile(lines: string[]): boolean {
  const chars = lines.reduce((sum, line) => sum + line.length + 1, -1);
  if (chars > WRITE_LIMIT) return false;
  return chars <= SAFE_CHARS || byteLength(lines.join("\n")) <= WRITE_LIMIT;
}

/** Parts of this run cannot be in a branch that an earlier version made. */
const partsOfThisRun = new Set<string>();
let partSeq = 0;

async function writePart(dir: string, name: string, text: string, lines: string[]): Promise<ThreadPart[]> {
  const parts: ThreadPart[] = [];
  const pictures = [...new Set(attachmentNamesIn(text))].map((file) => ATTACHMENT_PREFIX + file);
  try {
    for (let at = 0; at < text.length; ) {
      const piece = writablePiece(text, at);
      at += piece.length;
      const file = `${name}.${Date.now().toString(36)}-${(++partSeq).toString(36)}.part`;
      await atomicWriteText(`${dir}/${file}`, piece, true);
      partsOfThisRun.add(file);
      const isLast = at >= text.length;
      parts.push({
        file,
        chars: piece.length,
        lines: isLast ? lines.length : 0,
        ...(isLast && pictures.length > 0 ? { pictures } : {}),
      });
    }
  } catch (err) {
    await removeParts(dir, parts);
    throw err;
  }
  return parts;
}

async function removeParts(dir: string, parts: ThreadPart[]): Promise<void> {
  const others: string[] = [];
  for (const { file } of parts) {
    if (partsOfThisRun.delete(file)) await fs.unlink(`${dir}/${file}`).catch(() => undefined);
    else others.push(file);
  }
  await deleteUnusedThreadParts(dir, others);
}

/**
 * Saves the messages of a thread, given as lines, and resolves with the parts they are in. `saved`
 * is what its files hold as far as known. `note` tells users of earlier versions why the thread
 * seems to begin late. Until `<name>.jsonl` is replaced the thread is as it was; parts that are no
 * longer used go after that, or at a later launch if the app ends before.
 */
export async function writeStoredThread(
  dir: string,
  name: string,
  lines: string[],
  saved: StoredLines | undefined,
  note: string,
): Promise<ThreadPart[]> {
  const path = `${dir}/${name}.jsonl`;
  const before = saved?.parts ?? [];
  if (fitsOneFile(lines)) {
    await atomicWriteText(path, lines.join("\n"), !saved || before.length > 0);
    await removeParts(dir, before);
    return [];
  }
  const { kept, count } = unchangedParts(name, saved, lines);
  const start = tailStart(lines, count);
  const added: ThreadPart[] = [];
  try {
    for (const group of linesPerPart(lines.slice(count, start))) {
      added.push(...(await writePart(dir, name, `${group.join("\n")}\n`, group)));
    }
    const parts = [...kept, ...added];
    const first: PartsLine = { id: `parts-${name}`, role: "assistant", content: note, storedParts: parts };
    await atomicWriteText(path, [JSON.stringify(first), ...lines.slice(start)].join("\n"), true);
    await removeParts(dir, before.slice(kept.length));
    return parts;
  } catch (err) {
    await removeParts(dir, added);
    throw err;
  }
}

/** Every part that a thread file names. Rejects if one of these files is unreadable. */
export async function namedThreadParts(dir: string): Promise<Set<string>> {
  const named = new Set<string>();
  for (const name of await fs.readdir(dir)) {
    if (!name.endsWith(".jsonl")) continue;
    for (const { file } of partsNamedIn(await fs.readFile(`${dir}/${name}`, "utf8"))) named.add(file);
  }
  return named;
}

/** Deletes those of the parts that no thread names any more. */
async function deleteUnusedThreadParts(dir: string, files: Iterable<string>): Promise<void> {
  const unused = new Set(files);
  if (unused.size === 0) return;
  try {
    for (const file of await namedThreadParts(dir)) unused.delete(file);
    for (const file of unused) await fs.unlink(`${dir}/${file}`).catch(() => undefined);
  } catch {
    // Without knowing what is in use nothing may go; the clean-up at a later launch tries again
  }
}

/** Deletes a thread file and then its parts. Resolves with the pictures it showed. */
export async function deleteStoredThread(dir: string, name: string): Promise<string[]> {
  const path = `${dir}/${name}.jsonl`;
  const head = await fs.readFile(path, "utf8").catch(() => "");
  await fs.unlink(path).catch(() => undefined);
  const files = new Set((await fs.readdir(dir).catch(() => [] as string[])).filter((n) => THREAD_PART_RE.exec(n)?.[1] === name));
  try {
    for (const { file } of partsNamedIn(head)) files.add(file);
  } catch {
    // Its own parts are known by their names
  }
  await deleteUnusedThreadParts(dir, files);
  return attachmentNamesIn(head);
}
