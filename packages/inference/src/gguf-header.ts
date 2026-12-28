/**
 * Pure binary GGUF v2/v3 KV metadata header reader (zero Node/nsh dependencies).
 * Designed to parse the first 64 KB of a local `.gguf` file without loading multi-GB
 * weights into memory, gracefully stopping if large tokenizer arrays exceed the slice.
 */

export interface GgufHeaderMetadata {
  version: number;
  tensorCount: number;
  kvCount: number;
  architecture?: string;
  name?: string;
  fileType?: number;
  estimatedBpw?: number;
  blockCount?: number;
  headCount?: number;
  kvHeadCount?: number;
  embeddingLength?: number;
  headDim?: number;
  contextLength?: number;
  expertCount?: number;
  expertUsedCount?: number;
  isMoe: boolean;
}

const GGUF_MAGIC = 0x46554747; // "GGUF" little-endian

/** Approximate bits-per-weight by GGML `general.file_type` enum value. */
const FILE_TYPE_BPW: Readonly<Record<number, number>> = {
  0: 32.0, // ALL_F32
  1: 16.0, // MOSTLY_F16
  2: 4.5, // MOSTLY_Q4_0
  3: 5.0, // MOSTLY_Q4_1
  7: 8.5, // MOSTLY_Q8_0
  8: 5.5, // MOSTLY_Q5_0
  9: 6.0, // MOSTLY_Q5_1
  10: 2.63, // MOSTLY_Q2_K
  11: 3.44, // MOSTLY_Q3_K_S
  12: 3.9, // MOSTLY_Q3_K_M
  13: 4.27, // MOSTLY_Q3_K_L
  14: 4.58, // MOSTLY_Q4_K_S
  15: 4.85, // MOSTLY_Q4_K_M
  16: 5.54, // MOSTLY_Q5_K_S
  17: 5.69, // MOSTLY_Q5_K_M
  18: 6.56, // MOSTLY_Q6_K
  19: 2.06, // MOSTLY_IQ2_XXS
  20: 2.31, // MOSTLY_IQ2_XS
  21: 2.7, // MOSTLY_Q2_K_S
  22: 3.3, // MOSTLY_IQ3_XS
  23: 3.06, // MOSTLY_IQ3_XXS
  24: 1.56, // MOSTLY_IQ1_S
  25: 4.25, // MOSTLY_IQ4_NL
  26: 3.66, // MOSTLY_IQ3_S
  27: 3.7, // MOSTLY_IQ3_M
  28: 2.7, // MOSTLY_IQ2_S
  29: 2.9, // MOSTLY_IQ2_M
  30: 4.25, // MOSTLY_IQ4_XS
  31: 1.75, // MOSTLY_IQ1_M
  32: 16.0, // MOSTLY_BF16
  36: 1.6, // MOSTLY_TQ1_0
  37: 2.06, // MOSTLY_TQ2_0
};

const SCALAR_SIZES: Readonly<Record<number, number>> = {
  0: 1, // UINT8
  1: 1, // INT8
  2: 2, // UINT16
  3: 2, // INT16
  4: 4, // UINT32
  5: 4, // INT32
  6: 4, // FLOAT32
  7: 1, // BOOL
  10: 8, // UINT64
  11: 8, // INT64
  12: 8, // FLOAT64
};

class SliceReader {
  private readonly view: DataView;
  private readonly bytes: Uint8Array;
  private readonly decoder = new TextDecoder();
  offset = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  remaining(): number {
    return this.bytes.byteLength - this.offset;
  }

  readU32(): number | null {
    if (this.remaining() < 4) return null;
    const v = this.view.getUint32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readI32(): number | null {
    if (this.remaining() < 4) return null;
    const v = this.view.getInt32(this.offset, true);
    this.offset += 4;
    return v;
  }

  readU64(): number | null {
    if (this.remaining() < 8) return null;
    const lo = this.view.getUint32(this.offset, true);
    const hi = this.view.getUint32(this.offset + 4, true);
    this.offset += 8;
    return hi * 4294967296 + lo;
  }

  readString(maxLen = 4096): string | null {
    const len = this.readU64();
    if (len === null || len < 0 || len > this.remaining()) return null;
    if (len > maxLen) {
      this.offset += len;
      return "";
    }
    const text = this.decoder.decode(this.bytes.subarray(this.offset, this.offset + len));
    this.offset += len;
    return text;
  }

  readValue(type: number, depth = 0): string | number | boolean | null | undefined {
    if (depth > 8) return undefined;
    switch (type) {
      case 0: {
        if (this.remaining() < 1) return undefined;
        return this.view.getUint8(this.offset++);
      }
      case 1: {
        if (this.remaining() < 1) return undefined;
        return this.view.getInt8(this.offset++);
      }
      case 2: {
        if (this.remaining() < 2) return undefined;
        const v = this.view.getUint16(this.offset, true);
        this.offset += 2;
        return v;
      }
      case 3: {
        if (this.remaining() < 2) return undefined;
        const v = this.view.getInt16(this.offset, true);
        this.offset += 2;
        return v;
      }
      case 4:
        return this.readU32() ?? undefined;
      case 5:
        return this.readI32() ?? undefined;
      case 6: {
        if (this.remaining() < 4) return undefined;
        const v = this.view.getFloat32(this.offset, true);
        this.offset += 4;
        return v;
      }
      case 7: {
        if (this.remaining() < 1) return undefined;
        return this.view.getUint8(this.offset++) !== 0;
      }
      case 8: {
        const s = this.readString();
        return s === null ? undefined : s;
      }
      case 9: {
        const elemType = this.readU32();
        const count = this.readU64();
        if (elemType === null || count === null) return undefined;
        const fixedSize = SCALAR_SIZES[elemType];
        if (fixedSize !== undefined) {
          const byteSpan = count * fixedSize;
          if (byteSpan > this.remaining()) return undefined;
          this.offset += byteSpan;
          return null;
        }
        // Variable-length array (strings / nested arrays): skip item-by-item while within slice
        for (let i = 0; i < count; i++) {
          const item = this.readValue(elemType, depth + 1);
          if (item === undefined) return undefined;
        }
        return null;
      }
      case 10:
        return this.readU64() ?? undefined;
      case 11: {
        if (this.remaining() < 8) return undefined;
        const lo = this.view.getUint32(this.offset, true);
        const hi = this.view.getInt32(this.offset + 4, true);
        this.offset += 8;
        return hi * 4294967296 + lo;
      }
      case 12: {
        if (this.remaining() < 8) return undefined;
        const v = this.view.getFloat64(this.offset, true);
        this.offset += 8;
        return v;
      }
      default:
        return undefined;
    }
  }
}

/**
 * Parses GGUF v2/v3 header metadata from the leading byte slice of a `.gguf` file
 * (typically 64 KB). Returns `null` if the buffer is not a valid GGUF v2/v3 header.
 */
export function parseGgufHeader(bytes: Uint8Array): GgufHeaderMetadata | null {
  if (bytes.byteLength < 24) return null;
  const r = new SliceReader(bytes);
  const magic = r.readU32();
  if (magic !== GGUF_MAGIC) return null;
  const version = r.readU32();
  if (version === null || version < 2 || version > 3) return null;
  const tensorCount = r.readU64();
  const kvCount = r.readU64();
  if (tensorCount === null || kvCount === null) return null;

  const kv = new Map<string, string | number | boolean>();
  const maxEntries = Math.min(kvCount, 2048);
  for (let i = 0; i < maxEntries; i++) {
    const key = r.readString(256);
    if (key === null) break;
    const valType = r.readU32();
    if (valType === null) break;
    const val = r.readValue(valType);
    if (val === undefined) break;
    if (val !== null && key) kv.set(key, val);
  }

  const getStr = (k: string): string | undefined => {
    const v = kv.get(k);
    return typeof v === "string" && v.trim() ? v.trim() : undefined;
  };
  const getNum = (k: string): number | undefined => {
    const v = kv.get(k);
    return typeof v === "number" && Number.isFinite(v) ? v : undefined;
  };

  const architecture = getStr("general.architecture");
  const name = getStr("general.name");
  const fileType = getNum("general.file_type");
  const prefix = architecture ?? "";

  const blockCount = prefix ? getNum(`${prefix}.block_count`) : undefined;
  const headCount = prefix ? getNum(`${prefix}.attention.head_count`) : undefined;
  const kvHeadCount =
    (prefix ? getNum(`${prefix}.attention.head_count_kv`) : undefined) ?? headCount;
  const embeddingLength = prefix ? getNum(`${prefix}.embedding_length`) : undefined;
  const keyLen = prefix ? getNum(`${prefix}.attention.key_length`) : undefined;
  const headDim =
    keyLen ??
    (embeddingLength && headCount && headCount > 0
      ? Math.floor(embeddingLength / headCount)
      : undefined);
  const contextLength = prefix ? getNum(`${prefix}.context_length`) : undefined;
  const expertCount = prefix ? getNum(`${prefix}.expert_count`) : undefined;
  const expertUsedCount = prefix ? getNum(`${prefix}.expert_used_count`) : undefined;

  return {
    version,
    tensorCount,
    kvCount,
    architecture,
    name,
    fileType,
    estimatedBpw: fileType !== undefined ? FILE_TYPE_BPW[fileType] : undefined,
    blockCount,
    headCount,
    kvHeadCount,
    embeddingLength,
    headDim,
    contextLength,
    expertCount,
    expertUsedCount,
    isMoe: Boolean(expertCount && expertCount > 1),
  };
}

/**
 * Estimates KV cache memory in GB from actual GGUF transformer geometry:
 * `layers * kvHeads * headDim * contextTokens * (kBytes + vBytes) / 1024^3`.
 */
export function estimateKvCacheGbFromGguf(
  meta: Pick<GgufHeaderMetadata, "blockCount" | "kvHeadCount" | "headDim">,
  contextTokens: number,
  kBytesPerElem: number,
  vBytesPerElem: number,
): number | null {
  if (!meta.blockCount || !meta.kvHeadCount || !meta.headDim || contextTokens <= 0) {
    return null;
  }
  const bytes =
    meta.blockCount *
    meta.kvHeadCount *
    meta.headDim *
    contextTokens *
    (kBytesPerElem + vBytesPerElem);
  return Math.round((bytes / (1024 * 1024 * 1024)) * 100) / 100;
}
