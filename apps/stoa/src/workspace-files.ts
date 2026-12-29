import * as fs from "fs/promises";

export interface DirEntry {
  name: string;
  fullPath: string;
  isDir: boolean;
}

const MAX_ENTRIES = 300;
const MAX_LINES = 1000;
const MAX_CHARS = 40_000;
const HIDDEN = new Set(["node_modules", "dist", "target"]);

const foldersFirst = (a: DirEntry, b: DirEntry) =>
  Number(b.isDir) - Number(a.isDir) || a.name.localeCompare(b.name);

/** What a folder holds, folders first, and how many entries there was no room for. */
export async function listFolder(dir: string): Promise<{ entries: DirEntry[]; more: number }> {
  const base = dir.replace(/\/+$/, "");
  const all = (await fs.readdir(dir, { withFileTypes: true }))
    .filter((e) => !e.name.startsWith(".") && !HIDDEN.has(e.name))
    .map((e): DirEntry => ({ name: e.name, fullPath: `${base}/${e.name}`, isDir: e.isDirectory() }))
    .sort(foldersFirst);
  // A link to a folder is listed as a file
  const shown = await Promise.all(
    all.slice(0, MAX_ENTRIES).map(async (entry) => {
      if (entry.isDir) return entry;
      const isDir = await fs.stat(entry.fullPath).then((s) => s.isDirectory(), () => false);
      return { ...entry, isDir };
    }),
  );
  return { entries: shown.sort(foldersFirst), more: all.length - shown.length };
}

export interface FilePart {
  lines: string[];
  /** Counted from 1, both included. */
  from: number;
  to: number;
  total: number;
  /** Whether the only line shown is itself cut. */
  isLineCut: boolean;
}

/** As much of a file as a preview shows, from line `from` on. */
export function filePart(raw: string, from = 1): FilePart {
  const all = raw.split(/\r?\n/);
  const start = Math.min(Math.max(1, from), all.length) - 1;
  let end = start;
  let chars = 0;
  while (end < all.length && end - start < MAX_LINES && chars + all[end].length <= MAX_CHARS) {
    chars += all[end].length + 1;
    end++;
  }
  const isLineCut = end === start;
  const lines = isLineCut ? [all[start].slice(0, MAX_CHARS)] : all.slice(start, end);
  return { lines, from: start + 1, to: start + lines.length, total: all.length, isLineCut };
}
