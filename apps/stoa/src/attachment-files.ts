import * as fs from "fs/promises";
import process from "process";
import type { ChatMessage, ImageAttachment } from "./types";

const ATTACHMENT_PREFIX = "attachment://";
const ATTACHMENT_REF_RE = /attachment:\/\/([a-zA-Z0-9_-]+\.b64)/g;
const PART_RE = /^([a-zA-Z0-9_-]+\.b64)(\.\d+)?$/;
const EXTERNALIZE_IMAGE_THRESHOLD = 8192;
/** The runtime writes at most 8 MiB at a time and cannot append, so a larger picture gets several files. */
const PART_CHARS = 8 * 1024 * 1024;

let tmpWriteSeq = 0;

export async function atomicWriteText(targetPath: string, content: string): Promise<void> {
  const tmpPath = `${targetPath}.tmp-${Date.now().toString(36)}-${(++tmpWriteSeq).toString(36)}`;
  try {
    await fs.writeFile(tmpPath, content);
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

function attachmentsDirPath(dataDir = process.dataDir): string | null {
  return dataDir ? `${dataDir}/attachments` : null;
}

function shortContentHash(text: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b) >>> 0;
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

export async function externalizeMessageImages(
  messages: ChatMessage[],
  dataDir = process.dataDir,
): Promise<ChatMessage[]> {
  const out: ChatMessage[] = [];
  for (const m of messages) {
    const images = m.images ? await externalizeImages(m.images, dataDir) : m.images;
    out.push(images === m.images ? m : { ...m, images });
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
