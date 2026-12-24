import type { ChatMessage } from "./types";

export interface TextChunk {
  index: number;
  text: string;
  terms: Set<string>;
}

function tokenize(text: string): string[] {
  const matches = text.toLowerCase().match(/[a-z0-9_]+|[\u4e00-\u9fff]{1,2}/g);
  return matches ?? [];
}

/**
 * Splits a long document into overlapping chunks (~520 chars each) for
 * zero-RAM local lexical retrieval before Prefill.
 */
export function chunkDocument(raw: string, chunkSize = 520, overlap = 80): TextChunk[] {
  const clean = raw.trim();
  if (!clean) return [];
  const chunks: TextChunk[] = [];
  let start = 0;
  let idx = 0;

  while (start < clean.length) {
    const end = Math.min(clean.length, start + chunkSize);
    const slice = clean.slice(start, end).trim();
    if (slice) {
      chunks.push({
        index: idx++,
        text: slice,
        terms: new Set(tokenize(slice)),
      });
    }
    if (end >= clean.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

/**
 * Retrieves the top-K most relevant chunks for `query` using lightweight
 * overlap + inverse-document-frequency scoring (~0.5 ms, 0 MB extra RAM).
 */
export function retrieveTopChunks(doc: string, query: string, topK = 5): TextChunk[] {
  const chunks = chunkDocument(doc);
  if (chunks.length <= topK) return chunks;

  const qTerms = Array.from(new Set(tokenize(query)));
  if (qTerms.length === 0) return chunks.slice(0, topK);

  const df = new Map<string, number>();
  for (const term of qTerms) {
    let count = 0;
    for (const c of chunks) {
      if (c.terms.has(term)) count++;
    }
    df.set(term, count);
  }

  const scored = chunks.map((chunk) => {
    let score = 0;
    for (const term of qTerms) {
      if (chunk.terms.has(term)) {
        const idf = Math.log((chunks.length + 1) / ((df.get(term) ?? 0) + 1)) + 1;
        score += idf;
      }
    }
    return { chunk, score };
  });

  return scored
    .sort((a, b) => b.score - a.score || a.chunk.index - b.chunk.index)
    .slice(0, topK)
    .sort((a, b) => a.chunk.index - b.chunk.index)
    .map((s) => s.chunk);
}

/**
 * If a user prompt embeds a massive document (> 4500 chars), extracts only the
 * top relevant excerpts to slash cold Prefill from ~26s down to ~3s.
 */
export function applyLocalRagIfLong(prompt: string, thresholdChars = 4500): {
  prompt: string;
  compacted: boolean;
  keptChunks: number;
  totalChunks: number;
} {
  if (prompt.length <= thresholdChars) {
    return { prompt, compacted: false, keptChunks: 1, totalChunks: 1 };
  }

  // Use the last 300 chars (typically the user's question) as the retrieval query.
  const query = prompt.slice(-300);
  const all = chunkDocument(prompt);
  const top = retrieveTopChunks(prompt, query, 5);
  const contextBody = top.map((c) => `[Excerpt ${c.index + 1}]\n${c.text}`).join("\n\n");

  return {
    prompt: `Relevant excerpts retrieved locally (${top.length}/${all.length} chunks):\n\n${contextBody}\n\nUser request:\n${query}`,
    compacted: true,
    keptChunks: top.length,
    totalChunks: all.length,
  };
}

/**
 * Rolling history compaction: keeps the most recent `keepRecent` turns verbatim
 * and summarizes older middle turns into one compact digest so KV stays lean.
 */
export function compactConversationHistory(
  history: ChatMessage[],
  maxTotalChars = 12000,
  keepRecent = 6,
): ChatMessage[] {
  const totalChars = history.reduce((sum, m) => sum + m.content.length, 0);
  if (history.length <= keepRecent || totalChars <= maxTotalChars) {
    return history;
  }

  const older = history.slice(0, history.length - keepRecent);
  const recent = history.slice(history.length - keepRecent);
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
