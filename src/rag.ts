import * as fs from "fs/promises";
import { spawn } from "process";
import { Picker } from "nsh";
import { FileDialog, isAvailable as isDesktop } from "nsh/desktop";
import { detectPlatform } from "./platform";
import { versionedApiBase } from "./client";
import { maskSecretsForCloud } from "./secret-mask";
import type { ChatMessage } from "./types";

export interface TextChunk {
  index: number;
  text: string;
  terms: Set<string>;
  termFreq: Map<string, number>;
  length: number;
  sourceName?: string;
}

export interface AttachedDocument {
  id: string;
  name: string;
  text: string;
  chars: number;
  path?: string;
}

export interface EmbeddingConfig {
  baseUrl: string;
  apiKey?: string;
  model: string;
}

function isAsciiWordChar(c: number): boolean {
  return (c >= 48 && c <= 57) || (c >= 97 && c <= 122) || c === 95;
}

function isCjkChar(c: number): boolean {
  return c >= 0x4e00 && c <= 0x9fff;
}

function tokenize(text: string): string[] {
  const lower = text.toLowerCase();
  const out: string[] = [];
  let i = 0;
  while (i < lower.length) {
    const c = lower.charCodeAt(i);
    if (isAsciiWordChar(c)) {
      const start = i;
      while (i < lower.length && isAsciiWordChar(lower.charCodeAt(i))) i++;
      out.push(lower.slice(start, i));
      continue;
    }
    if (isCjkChar(c)) {
      if (i + 1 < lower.length && isCjkChar(lower.charCodeAt(i + 1))) {
        // Overlapping sliding bigrams so queries like "人工" / "智能" match "的人工智能"
        out.push(lower.slice(i, i + 2));
        i += 1;
      } else {
        out.push(lower[i]);
        i += 1;
      }
      continue;
    }
    i++;
  }
  return out;
}

function isMarkdownHeadingLine(trimmed: string): boolean {
  let hashes = 0;
  while (hashes < trimmed.length && trimmed.charCodeAt(hashes) === 35 && hashes < 7) hashes++;
  return hashes >= 1 && hashes <= 6 && trimmed.length > hashes && trimmed.charCodeAt(hashes) <= 32;
}

function makeChunk(index: number, text: string, sourceName?: string): TextChunk {
  const toks = tokenize(text);
  const termFreq = new Map<string, number>();
  for (const tok of toks) {
    termFreq.set(tok, (termFreq.get(tok) ?? 0) + 1);
  }
  return {
    index,
    text,
    terms: new Set(toks),
    termFreq,
    length: toks.length,
    sourceName,
  };
}

/**
 * Structure-aware chunker: preserves Markdown headings and fenced code blocks
 * intact where possible, falling back to overlapping windows for long prose.
 */
export function chunkDocument(
  raw: string,
  chunkSize = 520,
  overlap = 80,
  sourceName?: string,
): TextChunk[] {
  const clean = raw.trim();
  if (!clean) return [];

  // Split into structural segments (fenced code blocks vs prose/heading blocks)
  const segments: string[] = [];
  const lines = clean.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
  let buf: string[] = [];
  let bufLen = 0;
  let inFence = false;

  const pushBufLine = (line: string) => {
    bufLen += (buf.length > 0 ? 1 : 0) + line.length;
    buf.push(line);
  };

  const flushBuf = () => {
    const joined = buf.join("\n").trim();
    if (joined) segments.push(joined);
    buf = [];
    bufLen = 0;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      if (!inFence) {
        flushBuf();
        inFence = true;
        pushBufLine(line);
      } else {
        pushBufLine(line);
        inFence = false;
        flushBuf();
      }
      continue;
    }
    if (!inFence && isMarkdownHeadingLine(trimmed) && buf.length > 0) {
      flushBuf();
      pushBufLine(line);
      continue;
    }
    if (!inFence && trimmed === "" && bufLen >= chunkSize * 0.6) {
      flushBuf();
      continue;
    }
    pushBufLine(line);
  }
  flushBuf();

  const chunks: TextChunk[] = [];
  let idx = 0;
  let pending = "";

  const pushWindowed = (text: string) => {
    if (text.length <= chunkSize * 1.4) {
      chunks.push(makeChunk(idx++, text, sourceName));
      return;
    }
    let start = 0;
    while (start < text.length) {
      const end = Math.min(text.length, start + chunkSize);
      const slice = text.slice(start, end).trim();
      if (slice) chunks.push(makeChunk(idx++, slice, sourceName));
      if (end >= text.length) break;
      start = Math.max(start + 1, end - overlap);
    }
  };

  for (const seg of segments) {
    const isCode = seg.startsWith("```") || seg.startsWith("~~~");
    if (isCode) {
      if (pending) {
        pushWindowed(pending);
        pending = "";
      }
      if (seg.length <= chunkSize * 1.8) {
        chunks.push(makeChunk(idx++, seg, sourceName));
      } else {
        pushWindowed(seg);
      }
      continue;
    }
    if (!pending) {
      pending = seg;
    } else if (pending.length + seg.length + 2 <= chunkSize) {
      pending = `${pending}\n\n${seg}`;
    } else {
      pushWindowed(pending);
      pending = seg;
    }
  }
  if (pending) pushWindowed(pending);
  return chunks;
}

const docChunkCache = new Map<string, { sig: string; chunks: TextChunk[] }>();

function getCachedDocChunks(doc: AttachedDocument): TextChunk[] {
  const mid = Math.floor(doc.text.length / 2);
  const sig = `${doc.chars}:${doc.text.slice(0, 40)}:${doc.text.slice(mid, mid + 32)}:${doc.text.slice(-40)}`;
  const hit = docChunkCache.get(doc.id);
  if (hit && hit.sig === sig) return hit.chunks;
  const chunks = chunkDocument(doc.text, 520, 80, doc.name);
  if (docChunkCache.size > 64) {
    const firstKey = docChunkCache.keys().next().value;
    if (firstKey) docChunkCache.delete(firstKey);
  }
  docChunkCache.set(doc.id, { sig, chunks });
  return chunks;
}

/**
 * Standard Okapi BM25 ranking (k1 = 1.5, b = 0.75).
 */
export function rankChunksBm25(chunks: TextChunk[], query: string): Array<{ chunk: TextChunk; score: number; order: number }> {
  const qTerms = Array.from(new Set(tokenize(query)));
  if (qTerms.length === 0) {
    return chunks.map((chunk, order) => ({ chunk, score: 0, order }));
  }

  const N = chunks.length;
  const avgLen = chunks.reduce((acc, c) => acc + c.length, 0) / Math.max(1, N);
  const k1 = 1.5;
  const b = 0.75;

  const df = new Map<string, number>();
  for (const term of qTerms) {
    let count = 0;
    for (const c of chunks) {
      if (c.terms.has(term)) count++;
    }
    df.set(term, count);
  }

  return chunks
    .map((chunk, order) => {
      let score = 0;
      for (const term of qTerms) {
        const tf = chunk.termFreq.get(term) ?? 0;
        if (tf === 0) continue;
        const n = df.get(term) ?? 0;
        const idf = Math.log((N - n + 0.5) / (n + 0.5) + 1);
        const norm = tf + k1 * (1 - b + (b * chunk.length) / Math.max(1, avgLen));
        score += idf * ((tf * (k1 + 1)) / norm);
      }
      return { chunk, score, order };
    })
    .sort((a, bItem) => bItem.score - a.score || a.order - bItem.order);
}

function scoreChunks(chunks: TextChunk[], query: string, topK: number): TextChunk[] {
  if (chunks.length <= topK) return chunks;
  return rankChunksBm25(chunks, query)
    .slice(0, topK)
    .sort((a, b) => a.order - b.order)
    .map((s) => s.chunk);
}

export function cosineSimilarity(a: number[], b: number[]): number {
  const len = Math.min(a.length, b.length);
  if (len === 0) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < len; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

/**
 * Reciprocal Rank Fusion (RRF) combining lexical BM25 and dense vector rankings.
 */
export function fuseRrfRankings(
  bm25Order: number[],
  vectorOrder: number[],
  k = 60,
): number[] {
  const scores = new Map<number, number>();
  bm25Order.forEach((idx, rank) => {
    scores.set(idx, (scores.get(idx) ?? 0) + 1 / (k + rank + 1));
  });
  vectorOrder.forEach((idx, rank) => {
    scores.set(idx, (scores.get(idx) ?? 0) + 1 / (k + rank + 1));
  });
  return Array.from(scores.entries())
    .sort((a, b) => b[1] - a[1] || a[0] - b[0])
    .map(([idx]) => idx);
}

const embeddingCache = new Map<string, number[]>();
const MAX_EMBEDDING_CACHE = 2048;
const EMBEDDING_BATCH_SIZE = 48;

export async function fetchEmbeddings(
  texts: string[],
  config: EmbeddingConfig,
  signal?: AbortSignal,
  /** Called after each finished batch, so a later failure does not lose earlier vectors. */
  onBatch?: (start: number, vectors: number[][]) => void,
): Promise<number[][] | null> {
  if (!config.baseUrl.trim() || !config.model.trim() || texts.length === 0) return null;
  if (signal?.aborted) return null;
  const cleanBase = config.baseUrl.trim().replace(/\/+$/, "");
  const url = cleanBase.endsWith("/embeddings")
    ? cleanBase
    : `${versionedApiBase(cleanBase)}/embeddings`;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (config.apiKey?.trim()) headers.Authorization = `Bearer ${config.apiKey.trim()}`;

  const isLoopback = (() => {
    try {
      const h = new URL(url).hostname.toLowerCase();
      return h === "127.0.0.1" || h === "localhost" || h === "::1" || h === "[::1]";
    } catch {
      return false;
    }
  })();

  const allVecs: number[][] = [];
  for (let start = 0; start < texts.length; start += EMBEDDING_BATCH_SIZE) {
    if (signal?.aborted) return null;
    const rawBatch = texts.slice(start, start + EMBEDDING_BATCH_SIZE);
    const batch = isLoopback ? rawBatch : rawBatch.map((t) => maskSecretsForCloud(t).text);
    const ctrl = new AbortController();
    const onParentAbort = () => ctrl.abort();
    signal?.addEventListener("abort", onParentAbort, { once: true });
    const timer = setTimeout(() => ctrl.abort(), 15_000);
    try {
      const res = await fetch(url, {
        method: "POST",
        headers,
        signal: ctrl.signal,
        body: JSON.stringify({ model: config.model, input: batch }),
      });
      if (!res.ok) return null;
      const json = (await res.json()) as { data?: Array<{ embedding?: number[] }> };
      const vecs = (json.data ?? []).map((d) => d.embedding ?? []);
      if (vecs.length !== batch.length) return null;
      allVecs.push(...vecs);
      onBatch?.(start, vecs);
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onParentAbort);
    }
  }
  return allVecs.length === texts.length ? allVecs : null;
}

export function retrieveTopChunks(doc: string, query: string, topK = 5): TextChunk[] {
  return scoreChunks(chunkDocument(doc), query, topK);
}

export interface RagExcerpt {
  source: string;
  snippet: string;
}

export function retrieveFromDocuments(
  docs: AttachedDocument[],
  query: string,
  topK = 5,
): { contextBlock: string; keptChunks: number; totalChunks: number; excerpts: RagExcerpt[] } {
  const allChunks: TextChunk[] = [];
  for (const doc of docs) {
    const chunks = getCachedDocChunks(doc);
    for (const c of chunks) allChunks.push(c);
  }
  if (allChunks.length === 0) {
    return { contextBlock: "", keptChunks: 0, totalChunks: 0, excerpts: [] };
  }
  const top = scoreChunks(allChunks, query, topK);
  const body = top
    .map((c) => `[File: ${c.sourceName ?? "doc"} · Excerpt ${c.index + 1}]\n${c.text}`)
    .join("\n\n");
  const excerpts: RagExcerpt[] = top.map((c) => ({
    source: `${c.sourceName ?? "doc"} #${c.index + 1}`,
    snippet: c.text.replace(/\s+/g, " ").trim().slice(0, 180),
  }));
  return {
    contextBlock: `Relevant excerpts from attached local files (${top.length}/${allChunks.length} chunks):\n\n${body}`,
    keptChunks: top.length,
    totalChunks: allChunks.length,
    excerpts,
  };
}

/**
 * Hybrid BM25 + optional Embedding RRF retrieval. Falls back to zero-overhead
 * BM25 automatically whenever `embeddingConfig` is unset or unreachable.
 */
export async function retrieveFromDocumentsHybrid(
  docs: AttachedDocument[],
  query: string,
  topK = 5,
  embeddingConfig?: EmbeddingConfig,
  signal?: AbortSignal,
): Promise<{
  contextBlock: string;
  keptChunks: number;
  totalChunks: number;
  mode: "bm25" | "hybrid";
  excerpts: RagExcerpt[];
}> {
  const allChunks: TextChunk[] = [];
  for (const doc of docs) {
    const chunks = getCachedDocChunks(doc);
    for (const c of chunks) allChunks.push(c);
  }
  if (allChunks.length === 0) {
    return { contextBlock: "", keptChunks: 0, totalChunks: 0, mode: "bm25", excerpts: [] };
  }
  if (!embeddingConfig?.baseUrl || !embeddingConfig.model || allChunks.length <= topK) {
    const base = retrieveFromDocuments(docs, query, topK);
    return { ...base, mode: "bm25" };
  }

  const bm25Ranked = rankChunksBm25(allChunks, query);
  // Chunks with no query term have no lexical rank; listing them would vote for document order.
  const bm25Order = bm25Ranked.filter((r) => r.score > 0).map((r) => r.order);

function fnv1aHex(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16);
}

function makeEmbeddingCacheKey(model: string, c: TextChunk): string {
  return `${model}:${c.sourceName ?? ""}:${c.index}:${c.text.length}:${fnv1aHex(c.text)}`;
}

  const missingIdx: number[] = [];
  const missingTexts: string[] = [];
  const chunkVecs: Array<number[] | null> = allChunks.map((c, idx) => {
    const key = makeEmbeddingCacheKey(embeddingConfig.model, c);
    const cached = embeddingCache.get(key);
    if (cached) {
      // Touch for LRU ordering
      embeddingCache.delete(key);
      embeddingCache.set(key, cached);
      return cached;
    }
    missingIdx.push(idx);
    missingTexts.push(c.text.slice(0, 1200));
    return null;
  });

  // Everything this query needs must fit, or a large document would evict its own vectors.
  const cacheLimit = Math.max(MAX_EMBEDDING_CACHE, allChunks.length);
  const queryVecs = await fetchEmbeddings(
    [query, ...missingTexts],
    embeddingConfig,
    signal,
    (start, vectors) => {
      vectors.forEach((vec, i) => {
        // Index 0 is the query itself.
        const chunkIdx = missingIdx[start + i - 1];
        if (chunkIdx === undefined || vec.length === 0) return;
        embeddingCache.set(makeEmbeddingCacheKey(embeddingConfig.model, allChunks[chunkIdx]), vec);
      });
      while (embeddingCache.size > cacheLimit) {
        const oldest = embeddingCache.keys().next().value;
        if (oldest === undefined) break;
        embeddingCache.delete(oldest);
      }
    },
  );
  if (!queryVecs || queryVecs.length !== 1 + missingTexts.length) {
    const topBm25 = bm25Ranked
      .slice(0, topK)
      .sort((a, b) => a.order - b.order)
      .map((r) => r.chunk);
    const body = topBm25
      .map((c) => `[File: ${c.sourceName ?? "doc"} · Excerpt ${c.index + 1}]\n${c.text}`)
      .join("\n\n");
    const excerpts: RagExcerpt[] = topBm25.map((c) => ({
      source: `${c.sourceName ?? "doc"} #${c.index + 1}`,
      snippet: c.text.replace(/\s+/g, " ").trim().slice(0, 180),
    }));
    return {
      contextBlock: `Relevant excerpts from attached local files (${topBm25.length}/${allChunks.length} chunks):\n\n${body}`,
      keptChunks: topBm25.length,
      totalChunks: allChunks.length,
      mode: "bm25",
      excerpts,
    };
  }

  const qVec = queryVecs[0];
  missingIdx.forEach((chunkIdx, i) => {
    chunkVecs[chunkIdx] = queryVecs[i + 1];
  });

  const vectorOrder = chunkVecs
    .map((vec, idx) => ({ idx, sim: vec ? cosineSimilarity(qVec, vec) : 0 }))
    .sort((a, b) => b.sim - a.sim || a.idx - b.idx)
    .map((x) => x.idx);

  const fused = fuseRrfRankings(bm25Order, vectorOrder)
    .slice(0, topK)
    .sort((a, b) => a - b);
  const top = fused.map((idx) => allChunks[idx]);
  const body = top
    .map((c) => `[File: ${c.sourceName ?? "doc"} · Excerpt ${c.index + 1}]\n${c.text}`)
    .join("\n\n");
  const excerpts: RagExcerpt[] = top.map((c) => ({
    source: `${c.sourceName ?? "doc"} #${c.index + 1}`,
    snippet: c.text.replace(/\s+/g, " ").trim().slice(0, 180),
  }));
  return {
    contextBlock: `Relevant excerpts from attached local files (${top.length}/${allChunks.length} chunks, hybrid BM25+vector):\n\n${body}`,
    keptChunks: top.length,
    totalChunks: allChunks.length,
    mode: "hybrid",
    excerpts,
  };
}

let docSeq = 1;
const nextDocId = () => `doc-${Date.now().toString(36)}-${docSeq++}`;

function runCapture(cmd: string, args: string[], timeoutMs = 15_000): Promise<string> {
  return new Promise((resolve) => {
    let out = "";
    let settled = false;
    try {
      const child = spawn(cmd, args, { lines: true });
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { child.kill(); } catch { /* ignore */ }
        resolve(out);
      }, timeoutMs);
      child.on("stdout", (line) => {
        if (out.length < 1_000_000) out += `${line}\n`;
      });
      child.on("exit", () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(out);
      });
    } catch {
      resolve("");
    }
  });
}

/**
 * Extracts plain text from local documents:
 * - `.docx` / `.doc` / `.rtf` / `.odt` / `.html`: macOS built-in `/usr/bin/textutil`
 * - `.pdf`: lightweight Python / Quartz / raw text stream fallback on macOS
 * - All other text/code files: direct UTF-8 read
 */
export async function extractDocumentText(filePath: string): Promise<string> {
  const lower = filePath.toLowerCase();
  const platform = detectPlatform();

  if (
    platform === "macos" &&
    (lower.endsWith(".docx") ||
      lower.endsWith(".doc") ||
      lower.endsWith(".rtf") ||
      lower.endsWith(".odt") ||
      lower.endsWith(".html") ||
      lower.endsWith(".htm"))
  ) {
    const text = await runCapture("/usr/bin/textutil", ["-convert", "txt", "-stdout", filePath]);
    if (text.trim()) return text.trim();
  }

  if (lower.endsWith(".pdf") && platform === "macos") {
    const pyScript = [
      "import sys",
      "p = sys.argv[1]",
      "try:",
      "  import Quartz",
      "  doc = Quartz.PDFDocument.alloc().initWithURL_(Quartz.NSURL.fileURLWithPath_(p))",
      "  if doc:",
      "    print('\\n'.join([str(doc.pageAtIndex_(i).string() or '') for i in range(min(doc.pageCount(), 80))]))",
      "    sys.exit(0)",
      "except Exception:",
      "  pass",
      "try:",
      "  import pypdf",
      "  r = pypdf.PdfReader(p)",
      "  print('\\n'.join([(pg.extract_text() or '') for pg in r.pages[:80]]))",
      "except Exception:",
      "  pass",
    ].join("\n");
    const extracted = await runCapture("/usr/bin/python3", ["-c", pyScript, filePath]);
    if (extracted.trim()) return extracted.trim();
  }

  if (
    lower.endsWith(".pdf") ||
    lower.endsWith(".docx") ||
    lower.endsWith(".doc") ||
    lower.endsWith(".odt")
  ) {
    // Avoid reading binary containers as raw UTF-8 on platforms without native extractors
    return "";
  }

  const raw = await fs.readFile(filePath, "utf8");
  return raw.replace(/\u0000/g, "").trim();
}

export async function mountFileFromPath(filePath: string): Promise<AttachedDocument | null> {
  try {
    let cleanPath = filePath;
    if (cleanPath.startsWith("file://")) {
      cleanPath = decodeURIComponent(cleanPath.replace(/^file:\/\//, ""));
      if (/^\/[A-Za-z]:\//.test(cleanPath)) {
        cleanPath = cleanPath.slice(1);
      }
    }
    const text = await extractDocumentText(cleanPath);
    if (!text) return null;
    const name = cleanPath.split(/[/\\]/).pop() ?? "document.txt";
    return {
      id: nextDocId(),
      name,
      text: text.slice(0, 300_000),
      chars: Math.min(text.length, 300_000),
      path: cleanPath,
    };
  } catch {
    return null;
  }
}

/**
 * Opens the native file picker so the user can mount local text, code, markdown,
 * PDF, or DOCX documents directly into Stoa's zero-RAM local RAG context.
 */
export async function pickLocalDocuments(): Promise<AttachedDocument[]> {
  if (isDesktop) {
    try {
      const paths = await FileDialog.openFiles({
        title: "Attach local documents",
      });
      const docs: AttachedDocument[] = [];
      for (const p of paths) {
        const doc = await mountFileFromPath(p);
        if (doc) docs.push(doc);
      }
      return docs;
    } catch {
      // Fallback to cross-platform Picker
    }
  }

  try {
    const picked = await Picker.pickFiles({
      multiple: true,
      maxSize: 4 * 1024 * 1024,
    });
    const docs: AttachedDocument[] = [];
    for (const item of picked) {
      if (item.status !== "read" || !item.file) continue;
      const raw = await item.file.text();
      const text = raw.replace(/\u0000/g, "").trim();
      if (!text) continue;
      docs.push({
        id: nextDocId(),
        name: item.name || item.file.name || "document.txt",
        text,
        chars: text.length,
      });
    }
    return docs;
  } catch {
    return [];
  }
}

/** Used when the caller does not know the model's context size (about 15K English tokens). */
const DEFAULT_PROMPT_BUDGET_CHARS = 48_000;
const PROMPT_CONTEXT_SHARE = 0.6;
const LATIN_CHARS_PER_TOKEN = 3.2;

/**
 * Characters one prompt may take in a model's context, leaving the rest for the
 * system prompt, history and the reply. CJK text, digits and punctuation count one
 * token per character, as in Qwen's tokenizer: tables of numbers are that dense.
 */
export function promptCharBudget(contextTokens: number, prompt: string): number {
  let dense = 0;
  for (let i = 0; i < prompt.length; i++) {
    const c = prompt.charCodeAt(i);
    const isAsciiLetter = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
    if (c >= 0x2e80 || (c > 0x20 && c < 0x7f && !isAsciiLetter)) dense++;
  }
  const denseShare = prompt.length > 0 ? dense / prompt.length : 0;
  const tokensPerChar = denseShare + (1 - denseShare) / LATIN_CHARS_PER_TOKEN;
  return Math.floor((contextTokens * PROMPT_CONTEXT_SHARE) / tokensPerChar);
}

/** Moves a cut point off the middle of a surrogate pair. */
function safeCut(text: string, at: number): number {
  const c = text.charCodeAt(at);
  return c >= 0xdc00 && c <= 0xdfff ? at - 1 : at;
}

/**
 * Shortens a prompt only when it exceeds `budgetChars`. The beginning and end
 * stay verbatim; the middle is replaced by its most relevant excerpts, in order.
 */
export function applyLocalRagIfLong(prompt: string, budgetChars = DEFAULT_PROMPT_BUDGET_CHARS): {
  prompt: string;
  compacted: boolean;
  keptChunks: number;
  totalChunks: number;
} {
  const budget = Math.max(2000, budgetChars);
  if (prompt.length <= budget) {
    return { prompt, compacted: false, keptChunks: 1, totalChunks: 1 };
  }

  const edge = Math.floor(budget * 0.35);
  const headEnd = safeCut(prompt, edge);
  const tailStart = safeCut(prompt, prompt.length - edge);
  const head = prompt.slice(0, headEnd);
  const tail = prompt.slice(tailStart);
  const middle = prompt.slice(headEnd, tailStart);
  const opening =
    `[Note: this message was too long for the model's context, so its middle ` +
    `(${middle.length} characters) was shortened. The text before and after this note is ` +
    `complete. Below are the excerpts of the middle most relevant to the request, in their original order.]`;
  const closing = "[End of the shortened middle]";

  const all = chunkDocument(middle);
  const query = `${head.slice(0, 300)}\n${tail.slice(-300)}`;
  let room = budget - head.length - tail.length - opening.length - closing.length - 8;
  const kept: Array<{ order: number; text: string }> = [];
  for (const { chunk, score, order } of rankChunksBm25(all, query)) {
    if (score <= 0) break;
    const text = `[Excerpt ${chunk.index + 1}/${all.length}]\n${chunk.text}\n\n`;
    if (text.length > room) continue;
    room -= text.length;
    kept.push({ order, text });
  }
  const excerpts = kept
    .sort((a, b) => a.order - b.order)
    .map((k) => k.text)
    .join("");

  return {
    prompt: `${head}\n\n${opening}\n\n${excerpts}${closing}\n\n${tail}`,
    compacted: true,
    keptChunks: kept.length,
    totalChunks: all.length,
  };
}

/**
 * Stage-1 Compaction (inspired by dsh `compaction-tool-result-pruner`):
 * trims bulky tool call outputs from older turns before resorting to full
 * conversation summarization, preserving much higher fidelity in 16K-32K models.
 */
export function pruneOldToolResults(
  history: ChatMessage[],
  keepRecent = 4,
  maxOldResultChars = 220,
): { messages: ChatMessage[]; prunedCount: number; savedChars: number } {
  const cutoff = Math.max(0, history.length - keepRecent);
  let prunedCount = 0;
  let savedChars = 0;
  const messages = history.map((m, idx) => {
    if (idx >= cutoff || !m.toolCalls || m.toolCalls.length === 0) return m;
    let changed = false;
    const nextTools = m.toolCalls.map((tc) => {
      if (!tc.result || tc.result.length <= maxOldResultChars) return tc;
      changed = true;
      prunedCount++;
      const spillMatch = tc.result.match(/\[Full \d+-char output spilled to: [^\]]+\]/);
      const compact = `${tc.result.slice(0, 120).replace(/\s+/g, " ")}… [pruned ${tc.result.length} chars${spillMatch ? ` · ${spillMatch[0]}` : ""}]`;
      savedChars += Math.max(0, tc.result.length - compact.length);
      return { ...tc, result: compact };
    });
    return changed ? { ...m, toolCalls: nextTools } : m;
  });
  return { messages, prunedCount, savedChars };
}

/**
 * Image offload (inspired by dsh `compaction-image-offload`):
 * replaces older/unaccepted multimodal image attachments with compact text
 * placeholders so retries on text-only or budget-tight endpoints succeed.
 */
export function offloadHistoryImages(
  history: ChatMessage[],
  keepRecentImages = 0,
): { messages: ChatMessage[]; offloadedCount: number } {
  let remainingKeep = keepRecentImages;
  let offloadedCount = 0;
  const out = [...history];
  for (let i = out.length - 1; i >= 0; i--) {
    const m = out[i];
    if (!m.images || m.images.length === 0) continue;
    if (remainingKeep > 0) {
      remainingKeep--;
      continue;
    }
    const labels = m.images.map((img) => `[Image omitted: ${img.name || img.mimeType}]`).join(" ");
    offloadedCount += m.images.length;
    out[i] = {
      ...m,
      images: undefined,
      content: m.content ? `${m.content}\n${labels}` : labels,
    };
  }
  return { messages: out, offloadedCount };
}

export function compactConversationHistory(
  history: ChatMessage[],
  maxTotalChars = 12000,
  keepRecent = 6,
): ChatMessage[] {
  // Stage 1: prune oversized tool results in older turns first
  const pruned = pruneOldToolResults(history, Math.min(keepRecent, 4));
  const stage1 = pruned.messages;

  const totalChars = stage1.reduce(
    (sum, m) =>
      sum +
      m.content.length +
      (m.toolCalls?.reduce((ts, tc) => ts + (tc.result?.length ?? 0), 0) ?? 0),
    0,
  );
  if (stage1.length <= keepRecent || totalChars <= maxTotalChars) {
    return stage1;
  }

  // Stage 2: summarize older messages into a rolling digest
  const older = stage1.slice(0, stage1.length - keepRecent);
  const recent = stage1.slice(stage1.length - keepRecent);
  const digestLines = older.map((m) => {
    const snippet = m.content.replace(/\s+/g, " ").slice(0, 140);
    return `- ${m.role}: ${snippet}${m.content.length > 140 ? "…" : ""}`;
  });

  const digestMessage: ChatMessage = {
    id: "rolling-digest",
    role: "user",
    content: `[Earlier conversation summary (${older.length} messages compacted)]:\n${digestLines.join("\n")}`,
  };

  return [digestMessage, ...recent];
}
