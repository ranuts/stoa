import type { ModelSpec } from "./models";

export interface HfRepoSummary {
  id: string;
  downloads: number;
  likes: number;
  lastModified?: string;
}

export interface HfGgufFile {
  repoId: string;
  fileName: string;
  quant: string;
  sizeBytes: number;
  sizeGb: number;
}

export function extractQuantTag(fileName: string): string {
  const m = fileName.match(
    /(IQ\d_[A-Z0-9_]+|Q\d_[A-Z0-9_]+|MXFP4|NVFP4|BF16|F16|F32)/i,
  );
  return m ? m[1].toUpperCase() : "GGUF";
}

export function parseHfRepoList(payload: unknown): HfRepoSummary[] {
  if (!Array.isArray(payload)) return [];
  const out: HfRepoSummary[] = [];
  for (const item of payload) {
    if (!item || typeof item !== "object") continue;
    const obj = item as {
      id?: string;
      modelId?: string;
      downloads?: number;
      likes?: number;
      lastModified?: string;
    };
    const id = String(obj.id ?? obj.modelId ?? "").trim();
    if (!id) continue;
    out.push({
      id,
      downloads: Number(obj.downloads ?? 0),
      likes: Number(obj.likes ?? 0),
      lastModified: obj.lastModified,
    });
  }
  return out;
}

/**
 * Lists every file of a split GGUF (`…-00001-of-00003.gguf`) in order, or the
 * file itself when it is not split.
 */
export function splitGgufParts(fileName: string): string[] {
  const m = fileName.match(/^(.*-)(\d{5})-of-(\d{5})(\.gguf)$/i);
  if (!m) return [fileName];
  const [, prefix, , total, ext] = m;
  return Array.from(
    { length: Number(total) },
    (_, i) => `${prefix}${String(i + 1).padStart(5, "0")}-of-${total}${ext}`,
  );
}

/** Parses a repo tree; a split GGUF is one entry, named by its first part and sized as a whole. */
export function parseHfGgufTree(repoId: string, payload: unknown): HfGgufFile[] {
  if (!Array.isArray(payload)) return [];
  const sizes = new Map<string, number>();
  for (const item of payload) {
    if (!item || typeof item !== "object") continue;
    const obj = item as { path?: string; size?: number; lfs?: { size?: number } };
    const fileName = String(obj.path ?? "").trim();
    if (!fileName.toLowerCase().endsWith(".gguf")) continue;
    if (fileName.toLowerCase().includes("mmproj")) continue;
    sizes.set(fileName, Number(obj.lfs?.size ?? obj.size ?? 0));
  }

  const out: HfGgufFile[] = [];
  for (const fileName of sizes.keys()) {
    const parts = splitGgufParts(fileName);
    if (parts[0] !== fileName || parts.some((p) => !sizes.has(p))) continue;
    const sizeBytes = parts.reduce((sum, p) => sum + (sizes.get(p) ?? 0), 0);
    const sizeGb = Math.max(0.1, Number((sizeBytes / 1024 ** 3).toFixed(1)));
    out.push({
      repoId,
      fileName,
      quant: extractQuantTag(fileName),
      sizeBytes,
      sizeGb,
    });
  }
  return out.sort((a, b) => a.sizeBytes - b.sizeBytes);
}

const MAX_MODEL_ID_LENGTH = 44;

/** Runtime-agnostic deterministic 8-hex-char hash (FNV-1a 32-bit, zero Node/QuickJS crypto globals). */
function shortDeterministicHash(input: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function buildModelSpecFromHfFile(file: HfGgufFile): ModelSpec {
  const shortRepo = file.repoId.split("/").pop() ?? file.repoId;
  const cleanName = shortRepo
    .replace(/-GGUF$/i, "")
    .replace(/-gguf$/i, "")
    .slice(0, 28);
  const slug = `hf-${file.repoId}-${file.quant}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const id =
    slug.length <= MAX_MODEL_ID_LENGTH
      ? slug
      : `${slug.slice(0, MAX_MODEL_ID_LENGTH - 9)}-${shortDeterministicHash(`${file.repoId}/${file.fileName}`)}`;
  const isMoe = /\b(moe|a\d+b)\b/i.test(file.repoId) || /\b(moe|a\d+b)\b/i.test(file.fileName);
  return {
    id,
    name: `${cleanName}`,
    quant: file.quant,
    sizeLabel: `${file.sizeGb} GB`,
    rssGb: file.sizeGb,
    isMoe,
    hfRepo: file.repoId,
    hfFileHint: file.fileName,
    defaultPresetId: "fast-9b",
    description: `HuggingFace · ${file.repoId}`,
    descZh: `HuggingFace · ${file.repoId}`,
  };
}

/**
 * Searches HuggingFace Hub for GGUF model repositories sorted by downloads.
 */
export async function searchHuggingFaceGgufRepos(
  query: string,
  limit = 8,
): Promise<HfRepoSummary[]> {
  const q = query.trim();
  if (!q) return [];
  const url = `https://huggingface.co/api/models?search=${encodeURIComponent(q)}&filter=gguf&sort=downloads&direction=-1&limit=${Math.min(20, Math.max(1, limit))}`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`HuggingFace HTTP ${res.status}`);
  return parseHfRepoList(await res.json());
}

/**
 * Lists downloadable `.gguf` quantization files in a HuggingFace repository.
 */
export async function listRepoGgufFiles(repoId: string): Promise<HfGgufFile[]> {
  const url = `https://huggingface.co/api/models/${repoId}/tree/main?recursive=true`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`HuggingFace HTTP ${res.status}`);
  return parseHfGgufTree(repoId, await res.json());
}
