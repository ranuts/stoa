export const LATIN_CHARS_PER_TOKEN = 3.2;

const DENSE_EXACT_LIMIT = 65_536;
const DENSE_SAMPLES = 32_768;

/**
 * Counts CJK characters, digits, and ASCII punctuation (which tokenize at ~1 token/char).
 * Uses uniform stride sampling above 64 KiB so multi-MB inputs stay under ~5 ms.
 */
export function denseChars(text: string): number {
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

export function tokenDensityOf(dense: number, length: number): number {
  const denseShare = length > 0 ? dense / length : 0;
  return denseShare + (1 - denseShare) / LATIN_CHARS_PER_TOKEN;
}

/**
 * CJK text, digits and punctuation count one token per character, as in Qwen's
 * tokenizer: tables of numbers are that dense.
 */
export function tokensPerChar(prompt: string): number {
  return tokenDensityOf(denseChars(prompt), prompt.length);
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length * tokensPerChar(text));
}
