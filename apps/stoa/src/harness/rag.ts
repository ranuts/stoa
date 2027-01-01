import * as fs from "fs/promises";
import { spawn } from "process";
import { Picker } from "nsh";
import { FileDialog, isAvailable as isDesktop } from "nsh/desktop";
import { detectPlatform } from "../platform";
import { changedFiles } from "../task-state";
import { compactToolOutput, resolveToolPath, savedOutputNote } from "./tools/sandbox";
import type { ChatMessage, Session, Supplement } from "../types";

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
  /** Characters of the file left out because it is too large to hold. */
  omittedChars?: number;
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
  if (hit && hit.sig === sig) {
    docChunkCache.delete(doc.id);
    docChunkCache.set(doc.id, hit);
    return hit.chunks;
  }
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

  const st = await fs.stat(filePath).catch(() => null);
  if (st && st.size > MAX_RAW_DOCUMENT_BYTES) {
    throw new Error(`Document exceeds ${Math.round(MAX_RAW_DOCUMENT_BYTES / (1024 * 1024))} MB limit`);
  }
  const raw = await fs.readFile(filePath, "utf8");
  return raw.replace(/\u0000/g, "").trim();
}

const MAX_RAW_DOCUMENT_BYTES = 16 * 1024 * 1024;
const MAX_DOCUMENT_CHARS = 300_000;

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
      text: text.slice(0, MAX_DOCUMENT_CHARS),
      chars: Math.min(text.length, MAX_DOCUMENT_CHARS),
      path: cleanPath,
      omittedChars: Math.max(0, text.length - MAX_DOCUMENT_CHARS) || undefined,
    };
  } catch {
    return null;
  }
}

export interface PickedDocuments {
  docs: AttachedDocument[];
  /** Names of the files that gave no text: scans, unsupported formats, or too large. */
  unread: string[];
}

const MAX_UNDECODABLE_SHARE = 0.05;

/** A PDF, Office file or other binary read as if it were text. */
export function isBinaryText(raw: string): boolean {
  if (raw.startsWith("%PDF") || raw.startsWith("PK\u0003\u0004")) return true;
  const undecodable = raw.split("\uFFFD").length - 1;
  return undecodable > raw.length * MAX_UNDECODABLE_SHARE;
}

/**
 * Opens the native file picker so the user can mount local text, code, markdown,
 * PDF, or DOCX documents directly into Stoa's zero-RAM local RAG context.
 */
export async function pickLocalDocuments(): Promise<PickedDocuments> {
  if (isDesktop) {
    try {
      const paths = await FileDialog.openFiles({
        title: "Attach local documents",
      });
      const docs: AttachedDocument[] = [];
      const unread: string[] = [];
      for (const p of paths) {
        const doc = await mountFileFromPath(p);
        if (doc) docs.push(doc);
        else unread.push(p.split(/[/\\]/).pop() ?? p);
      }
      return { docs, unread };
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
    const unread: string[] = [];
    for (const item of picked) {
      const raw = item.status === "read" && item.file ? await item.file.text() : "";
      const text = isBinaryText(raw) ? "" : raw.replace(/\u0000/g, "").trim();
      if (!text) {
        unread.push(item.name || item.file?.name || "?");
        continue;
      }
      docs.push({
        id: nextDocId(),
        name: item.name || item.file?.name || "document.txt",
        text: text.slice(0, MAX_DOCUMENT_CHARS),
        chars: Math.min(text.length, MAX_DOCUMENT_CHARS),
        omittedChars: Math.max(0, text.length - MAX_DOCUMENT_CHARS) || undefined,
      });
    }
    return { docs, unread };
  } catch {
    return { docs: [], unread: [] };
  }
}

/** Used when the caller does not know the model's context size (about 15K English tokens). */
const DEFAULT_PROMPT_BUDGET_CHARS = 48_000;
const PROMPT_CONTEXT_SHARE = 0.6;
const LATIN_CHARS_PER_TOKEN = 3.2;

/**
 * CJK text, digits and punctuation count one token per character, as in Qwen's
 * tokenizer: tables of numbers are that dense.
 */
export function tokensPerChar(prompt: string): number {
  return densityOf(denseChars(prompt), prompt.length);
}

const DENSE_EXACT_LIMIT = 65_536;
const DENSE_SAMPLES = 32_768;

function denseChars(text: string): number {
  const len = text.length;
  if (len <= DENSE_EXACT_LIMIT) {
    let dense = 0;
    for (let i = 0; i < len; i++) {
      const c = text.charCodeAt(i);
      const isAsciiLetter = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
      if (c >= 0x2e80 || (c > 0x20 && c < 0x7f && !isAsciiLetter)) dense++;
    }
    return dense;
  }
  // Uniform stride sampling keeps multi-megabyte token estimation well under 5 ms in QuickJS
  const step = Math.max(1, Math.floor(len / DENSE_SAMPLES));
  let dense = 0;
  let sampled = 0;
  for (let i = 0; i < len; i += step) {
    const c = text.charCodeAt(i);
    const isAsciiLetter = (c >= 0x41 && c <= 0x5a) || (c >= 0x61 && c <= 0x7a);
    if (c >= 0x2e80 || (c > 0x20 && c < 0x7f && !isAsciiLetter)) dense++;
    sampled++;
  }
  return sampled > 0 ? Math.round((dense / sampled) * len) : 0;
}

function densityOf(dense: number, length: number): number {
  const denseShare = length > 0 ? dense / length : 0;
  return denseShare + (1 - denseShare) / LATIN_CHARS_PER_TOKEN;
}

// Messages are replaced, never changed in place, so what was counted of one stays right
const denseCharsByMessage = new WeakMap<ChatMessage, number>();

/** `denseChars` of what a message says, counted once. */
function denseCharsOf(message: ChatMessage): number {
  const known = denseCharsByMessage.get(message);
  if (known !== undefined) return known;
  const dense = denseChars(message.content);
  denseCharsByMessage.set(message, dense);
  return dense;
}

export const estimateTokens = (text: string): number => Math.ceil(text.length * tokensPerChar(text));

/**
 * Characters one prompt may take in a model's context, leaving the rest for the
 * system prompt, history and the reply.
 */
export function promptCharBudget(contextTokens: number, prompt: string): number {
  return Math.floor((contextTokens * PROMPT_CONTEXT_SHARE) / tokensPerChar(prompt));
}

export interface AttachedDocsBlock {
  block: string;
  mode: "full" | "excerpts" | "cut";
  excerpts: RagExcerpt[];
  /** Characters of the documents the model does not get. */
  omittedChars: number;
  summary: string;
}

const DOC_CHUNK_CHARS = 520;
const QUESTION_STEP_CHARS = 2000;

/** Shares `room` between the documents: short ones go in whole, the long ones split what is left. */
function shareRoom(sizes: number[], room: number): number[] {
  const shares = sizes.map(() => 0);
  const bySize = sizes.map((size, i) => ({ size, i })).sort((a, b) => a.size - b.size);
  let left = room;
  bySize.forEach(({ size, i }, done) => {
    shares[i] = Math.min(size, Math.floor(left / (bySize.length - done)));
    left -= shares[i];
  });
  return shares;
}

/**
 * The attached documents as the model gets them: whole when they fit, otherwise the
 * passages that match the request, or the beginning of each when lookup is off.
 */
export function buildAttachedDocsBlock(opts: {
  docs: AttachedDocument[];
  userText: string;
  contextTokens: number;
  lookup: boolean;
}): AttachedDocsBlock {
  const { docs, userText } = opts;
  const allText = docs.map((d) => d.text).join("\n");
  const headings = docs.reduce((sum, d) => sum + d.name.length + 80, 0);
  // In steps, so that questions of different length get the same text and the provider can cache it
  const forQuestion = Math.ceil(userText.length / QUESTION_STEP_CHARS) * QUESTION_STEP_CHARS;
  const room = Math.max(2000, promptCharBudget(opts.contextTokens, allText) - forQuestion - headings);
  const total = docs.reduce((sum, d) => sum + d.text.length, 0);
  const notLoaded = docs.reduce((sum, d) => sum + (d.omittedChars ?? 0), 0);

  if (total > room && opts.lookup) {
    const topK = Math.max(5, Math.floor(room / (DOC_CHUNK_CHARS * 1.2)));
    const rag = retrieveFromDocuments(docs, userText, topK);
    if (rag.contextBlock) {
      const sent = Math.round((total * rag.keptChunks) / Math.max(1, rag.totalChunks));
      return {
        block: rag.contextBlock,
        mode: "excerpts",
        excerpts: rag.excerpts.slice(0, 5),
        omittedChars: notLoaded + total - sent,
        summary: `${rag.keptChunks}/${rag.totalChunks}`,
      };
    }
  }

  const shares = shareRoom(docs.map((d) => d.text.length), room);
  const parts = docs.map((d, i) => {
    const text = d.text.slice(0, safeCut(d.text, shares[i]));
    const missing = d.text.length - text.length + (d.omittedChars ?? 0);
    const note = missing > 0 ? `\n[The remaining ${missing} characters of this file are not included]` : "";
    return `[File: ${d.name}]\n${text}${note}`;
  });
  const omittedChars = notLoaded + total - shares.reduce((a, b) => a + b, 0);
  return {
    block: `Attached local files:\n\n${parts.join("\n\n")}`,
    mode: omittedChars > 0 ? "cut" : "full",
    excerpts: docs.map((d) => ({
      source: d.name,
      snippet: d.text.slice(0, 400).replace(/\s+/g, " ").trim().slice(0, 180),
    })),
    omittedChars,
    summary: docs.map((d) => d.name).join(", "),
  };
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

  let room = budget - head.length - tail.length - opening.length - closing.length - 8;
  const chunkSize = Math.max(180, Math.min(520, Math.floor(Math.max(0, room) * 0.85)));
  const overlap = Math.min(80, Math.floor(chunkSize * 0.15));
  const all = chunkDocument(middle, chunkSize, overlap);
  const query = `${head.slice(0, 300)}\n${tail.slice(-300)}`;
  const kept: Array<{ order: number; text: string }> = [];
  for (const { chunk, score, order } of rankChunksBm25(all, query)) {
    if (score <= 0) break;
    const prefix = `[Excerpt ${chunk.index + 1}/${all.length}]\n`;
    const suffix = "\n\n";
    let text = `${prefix}${chunk.text}${suffix}`;
    if (text.length > room) {
      if (kept.length === 0 && room > prefix.length + suffix.length + 60) {
        const maxBody = room - prefix.length - suffix.length - 1;
        text = `${prefix}${chunk.text.slice(0, maxBody)}…${suffix}`;
      } else {
        continue;
      }
    }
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

const DIGEST_ID = "rolling-digest";
const DIGEST_SNIPPET_CHARS = 140;
const MIN_DIGEST_CHARS = 1000;

/** Only the text of a message reaches the model; tool results of past turns and failed replies do not. */
const sentChars = (m: ChatMessage) => (m.error ? 0 : m.content.length);

/** One line per message; an earlier digest keeps its lines. The oldest lines go first when it gets long. */
function digestOf(older: ChatMessage[], maxChars: number): ChatMessage {
  const lines = older
    .filter((m) => !m.error)
    .flatMap((m) => {
      if (m.id === DIGEST_ID) return m.content.split("\n").slice(1);
      const text = m.content.replace(/\s+/g, " ");
      return [`- ${m.role}: ${text.slice(0, DIGEST_SNIPPET_CHARS)}${text.length > DIGEST_SNIPPET_CHARS ? "…" : ""}`];
    });
  let room = Math.max(MIN_DIGEST_CHARS, maxChars);
  let from = lines.length;
  while (from > 0 && room >= lines[from - 1].length + 1) room -= lines[--from].length + 1;
  return {
    id: DIGEST_ID,
    role: "user",
    content: `[Earlier conversation summary (${lines.length} messages compacted)]:\n${lines.slice(from).join("\n")}`,
  };
}

/** The start and the end of a text that is too long. */
function excerptOf(text: string, maxChars: number): string {
  const half = Math.max(200, Math.floor(maxChars / 2) - 20);
  return text.length <= half * 2 ? text : `${text.slice(0, half)}\n\n[…]\n\n${text.slice(-half)}`;
}

export function compactConversationHistory(
  history: ChatMessage[],
  maxTotalChars = 12000,
  keepRecent = 6,
): ChatMessage[] {
  const totalChars = history.reduce((sum, m) => sum + sentChars(m), 0);
  if (history.length <= keepRecent || totalChars <= maxTotalChars) return history;

  // Half the room goes to the newest messages, so the next few turns fit without compacting again
  let from = Math.max(0, history.length - keepRecent);
  let room =
    maxTotalChars / 2 - history.slice(from).reduce((sum, m) => sum + sentChars(m), 0);
  while (from > 0 && room >= sentChars(history[from - 1])) room -= sentChars(history[--from]);
  // The newest ones may be too long themselves; the digest takes a quarter. The last message is
  // the question being asked, which the caller fits in on its own
  const last = history.length - 1;
  const most = maxTotalChars * 0.75;
  let kept = history.slice(from, last).reduce((sum, m) => sum + sentChars(m), 0);
  while (kept > most && from < last - 1) kept -= sentChars(history[from++]);
  const recent = history.slice(from);
  if (kept > most) recent[0] = { ...recent[0], content: excerptOf(recent[0].content, most) };

  return [digestOf(history.slice(0, from), maxTotalChars / 4), ...recent];
}

interface ThreadCut {
  /** How many messages the digest stands for, and which. */
  count: number;
  covers: string;
  digest: ChatMessage;
}

const threadCuts = new Map<string, ThreadCut>();
const MAX_THREAD_CUTS = 50;

const namesOf = (messages: ChatMessage[]) => messages.map((m) => `${m.id}:${sentChars(m)}`).join(" ");

/**
 * Like `compactConversationHistory`, but goes on from the digest a thread already has while that fits.
 * A cut that moves with every question changes the start of the request, and the provider's cache is lost.
 */
export function compactThreadHistory(threadId: string, history: ChatMessage[], maxTotalChars: number): ChatMessage[] {
  if (history.reduce((sum, m) => sum + sentChars(m), 0) <= maxTotalChars) return history;
  const cut = threadCuts.get(threadId);
  if (cut && cut.count < history.length && cut.covers === namesOf(history.slice(0, cut.count))) {
    const kept = [cut.digest, ...history.slice(cut.count)];
    if (kept.reduce((sum, m) => sum + sentChars(m), 0) <= maxTotalChars) return kept;
  }
  const out = compactConversationHistory(history, maxTotalChars);
  const count = history.length - out.length + 1;
  threadCuts.delete(threadId);
  // A shortened message depends on the room there is, so it is not the same next time
  if (out !== history && out[1] === history[count]) {
    threadCuts.set(threadId, { count, covers: namesOf(history.slice(0, count)), digest: out[0] });
    const oldest = threadCuts.keys().next().value;
    if (threadCuts.size > MAX_THREAD_CUTS && oldest !== undefined) threadCuts.delete(oldest);
  }
  return out;
}

const KEPT_PICTURE_MESSAGES = 2;
const PICTURE_BATCH = 4;

/**
 * Leaves out the pictures of old messages, which every request would send again. Several at a time:
 * leaving one out changes the request from there on, and the provider's cache is lost.
 */
export function dropOldPictures(history: ChatMessage[]): ChatMessage[] {
  const count = history.filter((m) => m.images?.length).length;
  const dropped = Math.floor(Math.max(0, count - KEPT_PICTURE_MESSAGES) / PICTURE_BATCH) * PICTURE_BATCH;
  return dropped > 0 ? offloadHistoryImages(history, count - dropped).messages : history;
}

const HISTORY_CONTEXT_SHARE = 0.5;
const CONTEXT_FILL = 0.9;

/** Characters of past messages that fit beside everything else one request holds. */
export function historyCharBudget(
  contextTokens: number,
  otherTokens: number,
  history: ChatMessage[],
): number {
  const sent = history.filter((m) => !m.error);
  const dense = sent.reduce((sum, m) => sum + denseCharsOf(m), 0);
  // Joined by line breaks, one of them for each failed reply too
  const chars = sent.reduce((sum, m) => sum + m.content.length, Math.max(0, history.length - 1));
  const tokens = Math.min(
    contextTokens * HISTORY_CONTEXT_SHARE,
    Math.max(contextTokens * 0.05, contextTokens * CONTEXT_FILL - otherTokens),
  );
  return Math.floor(tokens / densityOf(dense, chars));
}

/** A request with what was added to it while it was being answered. */
export function wholeRequest(text: string, supplements: Supplement[] | undefined): string {
  return [text, ...(supplements ?? []).map((s) => s.text)].filter(Boolean).join("\n\n");
}

/** Supplements join the request before their reply: some chat templates reject two user turns in a row. */
function joinSupplements(messages: ChatMessage[]): ChatMessage[] {
  if (!messages.some((m) => m.supplements?.length)) return messages;
  return messages.map((m, i) => {
    const added = messages[i + 1]?.supplements;
    if (m.role !== "user" || !added?.length) return m;
    const known = joinedRequests.get(m);
    if (known?.added === added) return known.joined;
    const joined = { ...m, content: wholeRequest(m.content, added) };
    joinedRequests.set(m, { added, joined });
    return joined;
  });
}

// Kept so that what is counted of a joined request is not counted again
const joinedRequests = new WeakMap<ChatMessage, { added: Supplement[]; joined: ChatMessage }>();

const STEP_ARGS_CHARS = 240;
const STEP_RESULT_CHARS = 700;
/** Entries the app adds about its own work, not steps the model took. */
const OWN_ENTRIES = new Set(["local_rag", "mask_secrets"]);

const endedEarly = (m: ChatMessage): boolean => Boolean(m.truncated || m.interrupted || m.error);

/** The replies right before the newest request that ended early. What is only known as a digest is over. */
function unfinishedReplies({ messages, compactedThroughId }: CompactableSession): ChatMessage[] {
  const replies: ChatMessage[] = [];
  for (const m of messages.slice(0, -1).reverse()) {
    if (m.id === compactedThroughId) break;
    if (m.role === "user") continue;
    if (!endedEarly(m)) break;
    replies.unshift(m);
  }
  return replies;
}

const MAX_MISSING_FILES = 30;

/** Tells the model which of the changes in the history it will not find in the folder. */
export function missingChangesNote({ messages, workspaceDir }: Pick<Session, "messages" | "workspaceDir">): string {
  const listOf = (why: ChatMessage["filesElsewhere"]) => {
    const paths = new Map<string, string>();
    for (const m of messages) {
      for (const { path } of changedFiles(m)) {
        const file = resolveToolPath(path, workspaceDir);
        if (m.filesElsewhere === why) paths.set(file, path);
        // Written again since
        else if (!m.filesElsewhere) paths.delete(file);
      }
    }
    return [...paths.values()].slice(-MAX_MISSING_FILES).join(", ");
  };
  const discarded = listOf("discarded");
  const original = listOf("original");
  if (!discarded && !original) return "";
  return [
    "<missing-changes>",
    ...(discarded ? [`The user discarded these changes from earlier replies; they are not in the folder: ${discarded}`] : []),
    ...(original ? [`These changes were made in another conversation and may not be in this folder: ${original}`] : []),
    "</missing-changes>",
  ].join("\n");
}

/**
 * What the last replies had already done when they ended early, so that "Continue" goes on from
 * there. Tool results of past replies are not sent otherwise. The oldest steps go first when it gets long.
 */
export function unfinishedStepsNote(session: CompactableSession, maxChars: number): string {
  const steps = unfinishedReplies(session)
    .flatMap((m) => m.toolCalls ?? [])
    .filter((tc) => !OWN_ENTRIES.has(tc.name));
  const lines: string[] = [];
  let room = maxChars;
  for (let i = steps.length - 1; i >= 0; i--) {
    const { name, args, result = "", status } = steps[i];
    const shown = compactToolOutput(result.replace(savedOutputNote(result), "").trim(), STEP_RESULT_CHARS);
    const line = [
      `${i + 1}. ${name} ${compactToolOutput(args, STEP_ARGS_CHARS)}${status === "running" ? " (it did not finish)" : ""}`,
      shown,
      savedOutputNote(result),
    ]
      .filter(Boolean)
      .join("\n");
    if (line.length > room) break;
    room -= line.length;
    lines.unshift(line);
  }
  if (lines.length === 0) return "";
  const missing = steps.length - lines.length;
  return [
    "<previous-steps>",
    "The work was not finished when your last reply ended. These steps were already taken; do not repeat the finished ones without a reason.",
    ...(missing > 0 ? [`(${missing} earlier steps are not listed)`] : []),
    ...lines,
    "</previous-steps>",
  ].join("\n");
}

type CompactableSession = Pick<Session, "messages" | "compactedThroughId">;

/**
 * What the model is told of a thread: everything up to `compactedThroughId` as a digest, the
 * rest in full. A marker that no longer names an earlier message means nothing is compacted.
 */
export function historyForModel(session: CompactableSession): ChatMessage[] {
  const { compactedThroughId } = session;
  const messages = joinSupplements(session.messages);
  const at = compactedThroughId ? messages.findIndex((m) => m.id === compactedThroughId) : -1;
  if (at < 0 || at >= messages.length - 1) return messages;
  return [compactedDigest(messages.slice(0, at + 1)), ...messages.slice(at + 1)];
}

let lastDigest: { older: ChatMessage[]; digest: ChatMessage } | null = null;

/** The digest is asked for with every change of the thread, while what it covers stays the same. */
function compactedDigest(older: ChatMessage[]): ChatMessage {
  const isSame = lastDigest?.older.length === older.length && older.every((m, i) => m === lastDigest?.older[i]);
  if (!lastDigest || !isSame) lastDigest = { older, digest: digestOf(older, COMPACTED_DIGEST_CHARS) };
  return lastDigest.digest;
}

const COMPACTED_DIGEST_CHARS = 12_000;

/**
 * Compacts a thread for the model only: the messages stay as they are and the session remembers
 * how far the digest reaches. Returns the same session when there is nothing more to compact.
 */
export function compactSession(session: Session, keepRecent = 4): Session {
  const { messages } = session;
  let at = messages.length - keepRecent - 1;
  while (at >= 0 && messages[at + 1].role !== "user") at--;
  const before = messages.findIndex((m) => m.id === session.compactedThroughId);
  if (at < 0 || at <= before) return session;
  // A CLI keeps its own full history, so it has to start over to get the digest
  return { ...session, compactedThroughId: messages[at].id, cliSyncedIds: undefined };
}

/**
 * Prepares the thread of a scheduled task for a new run, whose request is its newest message. Of the
 * earlier runs only the last answer stays in full, to compare with; one that ended early is not gone on with.
 */
export function compactForNewRun(session: Session): Session {
  const last = session.messages.at(-2);
  return compactSession(session, last && !endedEarly(last) ? 3 : 1);
}

/** Tokens the thread takes in the model's context, for the usage display. */
export function sessionContextTokens(session: CompactableSession): number {
  return historyForModel(session).reduce(
    (sum, m) => sum + (m.error ? 0 : Math.ceil(m.content.length * densityOf(denseCharsOf(m), m.content.length))),
    0,
  );
}
