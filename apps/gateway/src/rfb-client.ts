import crypto from "node:crypto";
import net from "node:net";
import zlib from "node:zlib";

export interface RfbCredentials {
  username: string;
  password: string;
}

export interface RfbFrame {
  width: number;
  height: number;
  bgra: Buffer;
  /** Monotonic framebuffer revision; increments only when pixels or dimensions actually change. */
  rev: number;
  /** False when an incremental update timed out with zero dirty rects. */
  changed: boolean;
}

export class RfbError extends Error {
  readonly code: "unavailable" | "auth_failed" | "protocol" | "timeout" | "refused";
  constructor(code: "unavailable" | "auth_failed" | "protocol" | "timeout" | "refused", message: string) {
    super(message);
    this.name = "RfbError";
    this.code = code;
  }
}

const RFB_CLIENT_VERSION = "RFB 003.008\n";
const SEC_NONE = 1;
const SEC_VNC_AUTH = 2;
const SEC_APPLE_DH = 30;
const ENCODING_RAW = 0;
const ENCODING_ZLIB = 6;
const ENCODING_DESKTOP_SIZE = -223;
const IDLE_DISCONNECT_MS = 60_000;

/** Modular exponentiation for big unsigned integers: (base^exp) mod mod. */
export function modPow(base: bigint, exp: bigint, mod: bigint): bigint {
  if (mod <= 1n) return 0n;
  let result = 1n;
  let b = ((base % mod) + mod) % mod;
  let e = exp;
  while (e > 0n) {
    if ((e & 1n) === 1n) result = (result * b) % mod;
    e >>= 1n;
    b = (b * b) % mod;
  }
  return result;
}

export function bytesToBigIntBE(buf: Uint8Array): bigint {
  let n = 0n;
  for (let i = 0; i < buf.length; i++) {
    n = (n << 8n) | BigInt(buf[i]);
  }
  return n;
}

export function bigIntToBytesBE(value: bigint, length: number): Buffer {
  const out = Buffer.alloc(length);
  let v = value;
  for (let i = length - 1; i >= 0; i--) {
    out[i] = Number(v & 0xffn);
    v >>= 8n;
  }
  return out;
}

/**
 * Encrypts the 128-byte Apple Diffie-Hellman (RFB Security Type 30) credential block
 * using AES-128-ECB with MD5(sharedSecret) as the key.
 */
export function encryptAppleDhCredentials(
  username: string,
  password: string,
  sharedSecret: Buffer,
): Buffer {
  const aesKey = crypto.createHash("md5").update(sharedSecret).digest();
  const plain = Buffer.alloc(128, 0);
  const userBytes = Buffer.from(username, "utf8").subarray(0, 63);
  const passBytes = Buffer.from(password, "utf8").subarray(0, 63);
  userBytes.copy(plain, 0);
  passBytes.copy(plain, 64);
  const cipher = crypto.createCipheriv("aes-128-ecb", aesKey, null);
  cipher.setAutoPadding(false);
  return Buffer.concat([cipher.update(plain), cipher.final()]);
}

// Minimal pure-TS DES-ECB block cipher for RFB Security Type 2 (VNC Auth)
// (Avoids OpenSSL 3 legacy-provider errors when `des-ecb` is disabled.)
const DES_IP = [
  58, 50, 42, 34, 26, 18, 10, 2, 60, 52, 44, 36, 28, 20, 12, 4,
  62, 54, 46, 38, 30, 22, 14, 6, 64, 56, 48, 40, 32, 24, 16, 8,
  57, 49, 41, 33, 25, 17, 9, 1, 59, 51, 43, 35, 27, 19, 11, 3,
  61, 53, 45, 37, 29, 21, 13, 5, 63, 55, 47, 39, 31, 23, 15, 7,
];
const DES_FP = [
  40, 8, 48, 16, 56, 24, 64, 32, 39, 7, 47, 15, 55, 23, 63, 31,
  38, 6, 46, 14, 54, 22, 62, 30, 37, 5, 45, 13, 53, 21, 61, 29,
  36, 4, 44, 12, 52, 20, 60, 28, 35, 3, 43, 11, 51, 19, 59, 27,
  34, 2, 42, 10, 50, 18, 58, 26, 33, 1, 41, 9, 49, 17, 57, 25,
];
const DES_E = [
  32, 1, 2, 3, 4, 5, 4, 5, 6, 7, 8, 9, 8, 9, 10, 11,
  12, 13, 12, 13, 14, 15, 16, 17, 16, 17, 18, 19, 20, 21, 20, 21,
  22, 23, 24, 25, 24, 25, 26, 27, 28, 29, 28, 29, 30, 31, 32, 1,
];
const DES_P = [
  16, 7, 20, 21, 29, 12, 28, 17, 1, 15, 23, 26, 5, 18, 31, 10,
  2, 8, 24, 14, 32, 27, 3, 9, 19, 13, 30, 6, 22, 11, 4, 25,
];
const DES_PC1 = [
  57, 49, 41, 33, 25, 17, 9, 1, 58, 50, 42, 34, 26, 18,
  10, 2, 59, 51, 43, 35, 27, 19, 11, 3, 60, 52, 44, 36,
  63, 55, 47, 39, 31, 23, 15, 7, 62, 54, 46, 38, 30, 22,
  14, 6, 61, 53, 45, 37, 29, 21, 13, 5, 28, 20, 12, 4,
];
const DES_PC2 = [
  14, 17, 11, 24, 1, 5, 3, 28, 15, 6, 21, 10, 23, 19, 12, 4,
  26, 8, 16, 7, 27, 20, 13, 2, 41, 52, 31, 37, 47, 55, 30, 40,
  51, 45, 33, 48, 44, 49, 39, 56, 34, 53, 46, 42, 50, 36, 29, 32,
];
const DES_SHIFTS = [1, 1, 2, 2, 2, 2, 2, 2, 1, 2, 2, 2, 2, 2, 2, 1];
const DES_S: readonly (readonly number[])[] = [
  [14, 4, 13, 1, 2, 15, 11, 8, 3, 10, 6, 12, 5, 9, 0, 7, 0, 15, 7, 4, 14, 2, 13, 1, 10, 6, 12, 11, 9, 5, 3, 8, 4, 1, 14, 8, 13, 6, 2, 11, 15, 12, 9, 7, 3, 10, 5, 0, 15, 12, 8, 2, 4, 9, 1, 7, 5, 11, 3, 14, 10, 0, 6, 13],
  [15, 1, 8, 14, 6, 11, 3, 4, 9, 7, 2, 13, 12, 0, 5, 10, 3, 13, 4, 7, 15, 2, 8, 14, 12, 0, 1, 10, 6, 9, 11, 5, 0, 14, 7, 11, 10, 4, 13, 1, 5, 8, 12, 6, 9, 3, 2, 15, 13, 8, 10, 1, 3, 15, 4, 2, 11, 6, 7, 12, 0, 5, 14, 9],
  [10, 0, 9, 14, 6, 3, 15, 5, 1, 13, 12, 7, 11, 4, 2, 8, 13, 7, 0, 9, 3, 4, 6, 10, 2, 8, 5, 14, 12, 11, 15, 1, 13, 6, 4, 9, 8, 15, 3, 0, 11, 1, 2, 12, 5, 10, 14, 7, 1, 10, 13, 0, 6, 9, 8, 7, 4, 15, 14, 3, 11, 5, 2, 12],
  [7, 13, 14, 3, 0, 6, 9, 10, 1, 2, 8, 5, 11, 12, 4, 15, 13, 8, 11, 5, 6, 15, 0, 3, 4, 7, 2, 12, 1, 10, 14, 9, 10, 6, 9, 0, 12, 11, 7, 13, 15, 1, 3, 14, 5, 2, 8, 4, 3, 15, 0, 6, 10, 1, 13, 8, 9, 4, 5, 11, 12, 7, 2, 14],
  [2, 12, 4, 1, 7, 10, 11, 6, 8, 5, 3, 15, 13, 0, 14, 9, 14, 11, 2, 12, 4, 7, 13, 1, 5, 0, 15, 10, 3, 9, 8, 6, 4, 2, 1, 11, 10, 13, 7, 8, 15, 9, 12, 5, 6, 3, 0, 14, 11, 8, 12, 7, 1, 14, 2, 13, 6, 15, 0, 9, 10, 4, 5, 3],
  [12, 1, 10, 15, 9, 2, 6, 8, 0, 13, 3, 4, 14, 7, 5, 11, 10, 15, 4, 2, 7, 12, 9, 5, 6, 1, 13, 14, 0, 11, 3, 8, 9, 14, 15, 5, 2, 8, 12, 3, 7, 0, 4, 10, 1, 13, 11, 6, 4, 3, 2, 12, 9, 5, 15, 10, 11, 14, 1, 7, 6, 0, 8, 13],
  [4, 11, 2, 14, 15, 0, 8, 13, 3, 12, 9, 7, 5, 10, 6, 1, 13, 0, 11, 7, 4, 9, 1, 10, 14, 3, 5, 12, 2, 15, 8, 6, 1, 4, 11, 13, 12, 3, 7, 14, 10, 15, 6, 8, 0, 5, 9, 2, 6, 11, 13, 8, 1, 4, 10, 7, 9, 5, 0, 15, 14, 2, 3, 12],
  [13, 2, 8, 4, 6, 15, 11, 1, 10, 9, 3, 14, 5, 0, 12, 7, 1, 15, 13, 8, 10, 3, 7, 4, 12, 5, 6, 11, 0, 14, 9, 2, 7, 11, 4, 1, 9, 12, 14, 2, 0, 6, 10, 13, 15, 3, 5, 8, 2, 1, 14, 7, 4, 10, 8, 13, 15, 12, 9, 0, 3, 5, 6, 11],
];

function permuteBits(val: bigint, inBits: number, table: readonly number[]): bigint {
  let out = 0n;
  for (let i = 0; i < table.length; i++) {
    const bit = (val >> BigInt(inBits - table[i])) & 1n;
    out = (out << 1n) | bit;
  }
  return out;
}

function reverseByte(b: number): number {
  let r = 0;
  for (let i = 0; i < 8; i++) r = (r << 1) | ((b >> i) & 1);
  return r;
}

/** Encrypts a 16-byte VNC Auth (RFB Security Type 2) challenge using DES-ECB with bit-reversed key bytes. */
export function encryptVncChallenge(password: string, challenge: Buffer): Buffer {
  const keyBuf = Buffer.alloc(8, 0);
  const pw = Buffer.from(password, "utf8");
  for (let i = 0; i < Math.min(8, pw.length); i++) keyBuf[i] = reverseByte(pw[i]);
  const key64 = bytesToBigIntBE(keyBuf);
  const cd = permuteBits(key64, 64, DES_PC1);
  let c = (cd >> 28n) & 0x0fffffffn;
  let d = cd & 0x0fffffffn;
  const subkeys: bigint[] = [];
  for (let i = 0; i < 16; i++) {
    const s = BigInt(DES_SHIFTS[i]);
    c = ((c << s) | (c >> (28n - s))) & 0x0fffffffn;
    d = ((d << s) | (d >> (28n - s))) & 0x0fffffffn;
    subkeys.push(permuteBits((c << 28n) | d, 56, DES_PC2));
  }
  const encBlock = (blk: Buffer): Buffer => {
    const ip = permuteBits(bytesToBigIntBE(blk), 64, DES_IP);
    let l = (ip >> 32n) & 0xffffffffn;
    let r = ip & 0xffffffffn;
    for (let i = 0; i < 16; i++) {
      const x = permuteBits(r, 32, DES_E) ^ subkeys[i];
      let sOut = 0n;
      for (let j = 0; j < 8; j++) {
        const six = Number((x >> BigInt((7 - j) * 6)) & 0x3fn);
        const row = ((six & 0x20) >> 4) | (six & 1);
        const col = (six >> 1) & 0xf;
        sOut = (sOut << 4n) | BigInt(DES_S[j][row * 16 + col]);
      }
      const nextR = l ^ permuteBits(sOut, 32, DES_P);
      l = r;
      r = nextR;
    }
    return bigIntToBytesBE(permuteBits((r << 32n) | l, 64, DES_FP), 8);
  };
  return Buffer.concat([encBlock(challenge.subarray(0, 8)), encBlock(challenge.subarray(8, 16))]);
}

/** Builds the 54-byte top-down 32-bit BI_RGB BMP header for a BGRA framebuffer. */
export function buildBmpHeader(width: number, height: number, bgraBytes: number): Buffer {
  const header = Buffer.alloc(54, 0);
  header.write("BM", 0, 2, "ascii");
  header.writeUInt32LE(54 + bgraBytes, 2);
  header.writeUInt32LE(54, 10);
  header.writeUInt32LE(40, 14);
  header.writeInt32LE(width, 18);
  // Negative height = top-down row order matching RFB framebuffer layout
  header.writeInt32LE(-height, 22);
  header.writeUInt16LE(1, 26);
  header.writeUInt16LE(32, 28);
  header.writeUInt32LE(0, 30);
  header.writeUInt32LE(bgraBytes, 34);
  return header;
}

/** Wraps a top-down 32-bit BGRA buffer in a 54-byte BMP header so macOS `sips` converts it directly to JPEG. */
export function bgraToBmp(width: number, height: number, bgra: Buffer): Buffer {
  return Buffer.concat([buildBmpHeader(width, height, bgra.length), bgra]);
}

const RFB_SPECIAL_KEYSYMS: Record<string, number> = {
  Return: 0xff0d,
  Enter: 0xff0d,
  Tab: 0xff09,
  Space: 0x0020,
  Backspace: 0xff08,
  Delete: 0xffff,
  Escape: 0xff1b,
  ArrowLeft: 0xff51,
  ArrowUp: 0xff52,
  ArrowRight: 0xff53,
  ArrowDown: 0xff54,
  Home: 0xff50,
  End: 0xff57,
  PageUp: 0xff55,
  PageDown: 0xff56,
};

const RFB_MODIFIER_KEYSYMS: Record<string, number> = {
  cmd: 0xffeb, // Super_L (Command on macOS Screen Sharing)
  meta: 0xffeb,
  ctrl: 0xffe3,
  alt: 0xffe9,
  shift: 0xffe1,
};

export function charToKeysym(ch: string): number | null {
  const cp = ch.codePointAt(0);
  if (cp === undefined) return null;
  if (cp === 0x0a || cp === 0x0d) return 0xff0d;
  if (cp === 0x09) return 0xff09;
  if (cp >= 0x20 && cp <= 0x7e) return cp;
  if (cp >= 0xa0 && cp <= 0xff) return cp;
  if (cp >= 0x0100) return 0x01000000 | cp;
  return null;
}

export function keyNameToKeysym(key: string): number | null {
  if (Object.hasOwn(RFB_SPECIAL_KEYSYMS, key)) return RFB_SPECIAL_KEYSYMS[key];
  if (key.length === 1) return charToKeysym(key);
  return null;
}

class SocketReader {
  private chunks: Buffer[] = [];
  private total = 0;
  private ended = false;
  private endError: Error | null = null;
  private waiter: { need: number; resolve: (buf: Buffer) => void; reject: (err: Error) => void } | null = null;

  constructor(socket: net.Socket) {
    socket.on("data", (chunk: Buffer) => {
      this.chunks.push(chunk);
      this.total += chunk.length;
      this.flush();
    });
    socket.on("error", (err) => {
      this.fail(err);
    });
    socket.on("close", () => {
      this.fail(new RfbError("unavailable", "Screen Sharing connection closed"));
    });
  }

  private fail(err: Error): void {
    if (this.ended) return;
    this.ended = true;
    this.endError = err;
    if (this.waiter) {
      const w = this.waiter;
      this.waiter = null;
      w.reject(err);
    }
  }

  private flush(): void {
    if (!this.waiter || this.total < this.waiter.need) return;
    const { need, resolve } = this.waiter;
    this.waiter = null;
    const combined = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.total);
    const slice = combined.subarray(0, need);
    const rest = combined.subarray(need);
    this.chunks = rest.length > 0 ? [rest] : [];
    this.total = rest.length;
    resolve(slice);
  }

  readExact(need: number, timeoutMs = 5000): Promise<Buffer> {
    if (need === 0) return Promise.resolve(Buffer.alloc(0));
    if (this.total >= need) {
      const combined = this.chunks.length === 1 ? this.chunks[0] : Buffer.concat(this.chunks, this.total);
      const slice = combined.subarray(0, need);
      const rest = combined.subarray(need);
      this.chunks = rest.length > 0 ? [rest] : [];
      this.total = rest.length;
      return Promise.resolve(slice);
    }
    if (this.ended) return Promise.reject(this.endError ?? new RfbError("unavailable", "RFB socket closed"));
    return new Promise<Buffer>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiter) {
          this.waiter = null;
          reject(new RfbError("timeout", "Screen Sharing timed out"));
        }
      }, timeoutMs);
      this.waiter = {
        need,
        resolve: (buf) => {
          clearTimeout(timer);
          resolve(buf);
        },
        reject: (err) => {
          clearTimeout(timer);
          reject(err);
        },
      };
    });
  }
}

export class LocalRfbClient {
  private socket: net.Socket | null = null;
  private reader: SocketReader | null = null;
  private inflater: zlib.Inflate | null = null;
  private width = 0;
  private height = 0;
  private bgra: Buffer = Buffer.alloc(0);
  private hasFullFrame = false;
  private frameRev = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private opQueue: Promise<void> = Promise.resolve();
  private readonly host = "127.0.0.1";
  private readonly port: number;
  /** Turned down by the Mac. Not sent again: repeated failures can lock the account. */
  private rejected: RfbCredentials | null = null;

  constructor(port = 5900) {
    this.port = port;
  }

  /** Whether an RFB TCP session is currently open and authenticated. */
  isConnected(): boolean {
    return Boolean(this.socket && !this.socket.destroyed && this.reader);
  }

  private touchIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => this.disconnect(), IDLE_DISCONNECT_MS);
  }

  /** Somebody saved the login again, perhaps after changing the Mac's own password. */
  allowLogin(): void {
    this.disconnect();
    this.rejected = null;
  }

  disconnect(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    try {
      this.inflater?.close();
    } catch {
      // ignore
    }
    this.inflater = null;
    try {
      this.socket?.destroy();
    } catch {
      // ignore
    }
    this.socket = null;
    this.reader = null;
    this.bgra = Buffer.alloc(0);
    this.width = 0;
    this.height = 0;
    this.hasFullFrame = false;
    this.frameRev = 0;
  }

  private inputQueue: Promise<void> = Promise.resolve();

  private enqueue<T>(fn: () => Promise<T>): Promise<T> {
    let result!: T;
    const next = this.opQueue
      .catch(() => undefined)
      .then(async () => {
        result = await fn();
      });
    this.opQueue = next;
    return next.then(() => result);
  }

  /**
   * RFB TCP is full-duplex: once connected, client->server PointerEvent/KeyEvent
   * writes do not need to queue behind `captureFrame()`'s server->client read wait
   * (eliminating up to 1.2s of head-of-line blocking on static screens).
   */
  private enqueueInput<T>(creds: RfbCredentials, isAllowed: () => boolean, fn: () => Promise<T> | T): Promise<T> {
    let result!: T;
    const next = this.inputQueue
      .catch(() => undefined)
      .then(async () => {
        if (!this.socket || this.socket.destroyed || !this.reader || !this.hasFullFrame) {
          await this.enqueue(() => this.ensureConnected(creds));
        } else {
          this.touchIdle();
        }
        if (!isAllowed()) throw new RfbError("refused", "Input is no longer allowed");
        result = await fn();
        if (this.socket && !this.socket.destroyed) this.touchIdle();
      });
    this.inputQueue = next;
    return next.then(() => result);
  }

  private async ensureConnected(creds: RfbCredentials): Promise<void> {
    if (this.socket && !this.socket.destroyed && this.reader) {
      this.touchIdle();
      return;
    }
    this.disconnect();
    if (this.rejected?.username === creds.username && this.rejected.password === creds.password) {
      throw new RfbError("auth_failed", "Screen Sharing turned down these credentials before");
    }
    const sock = await new Promise<net.Socket>((resolve, reject) => {
      const s = net.createConnection({ host: this.host, port: this.port });
      const timer = setTimeout(() => {
        s.destroy();
        reject(new RfbError("unavailable", "Screen Sharing did not respond on 127.0.0.1:5900"));
      }, 2500);
      s.once("connect", () => {
        clearTimeout(timer);
        s.setNoDelay(true);
        resolve(s);
      });
      s.once("error", (err: NodeJS.ErrnoException) => {
        clearTimeout(timer);
        s.destroy();
        reject(new RfbError("unavailable", err.code === "ECONNREFUSED"
          ? "macOS Screen Sharing is not enabled (127.0.0.1:5900 refused)"
          : err.message));
      });
    });

    const reader = new SocketReader(sock);
    this.socket = sock;
    this.reader = reader;

    try {
      // 1. ProtocolVersion handshake
      const verBuf = await reader.readExact(12, 3000);
      const verStr = verBuf.toString("ascii");
      if (!verStr.startsWith("RFB ")) {
        throw new RfbError("protocol", `Unexpected RFB banner: ${verStr.trim()}`);
      }
      sock.write(RFB_CLIENT_VERSION);

      // 2. Security types
      const countBuf = await reader.readExact(1, 3000);
      const numTypes = countBuf[0];
      if (numTypes === 0) {
        const lenBuf = await reader.readExact(4, 3000);
        const reasonLen = lenBuf.readUInt32BE(0);
        if (reasonLen > 65_536) {
          throw new RfbError("protocol", `RFB refusal reason too long (${reasonLen} bytes)`);
        }
        const reason = reasonLen > 0 ? (await reader.readExact(reasonLen, 3000)).toString("utf8") : "";
        throw new RfbError("auth_failed", reason || "Screen Sharing refused the connection");
      }
      const typesBuf = await reader.readExact(numTypes, 3000);
      const types = Array.from(typesBuf);

      let chosen = 0;
      if (creds.username && types.includes(SEC_APPLE_DH)) chosen = SEC_APPLE_DH;
      else if (types.includes(SEC_VNC_AUTH)) chosen = SEC_VNC_AUTH;
      else if (types.includes(SEC_APPLE_DH)) chosen = SEC_APPLE_DH;
      else if (types.includes(SEC_NONE)) chosen = SEC_NONE;
      else {
        throw new RfbError(
          "protocol",
          `Unsupported Screen Sharing auth types (${types.join(", ")})`,
        );
      }
      sock.write(Buffer.from([chosen]));

      if (chosen === SEC_APPLE_DH) {
        const hdr = await reader.readExact(4, 3000);
        const gen = BigInt(hdr.readUInt16BE(0));
        const keyLen = hdr.readUInt16BE(2);
        if (keyLen < 16 || keyLen > 1024) {
          throw new RfbError("protocol", `Invalid Apple DH key length: ${keyLen}`);
        }
        const primeBuf = await reader.readExact(keyLen, 3000);
        const peerPubBuf = await reader.readExact(keyLen, 3000);
        const prime = bytesToBigIntBE(primeBuf);
        // Apple DH uses >=128-bit odd primes; reject trivial/degenerate moduli or peers.
        if (prime < (1n << 120n) || (prime & 1n) === 0n) {
          throw new RfbError("protocol", "Invalid Apple DH prime");
        }
        if (gen < 2n || gen >= prime - 1n) {
          throw new RfbError("protocol", "Invalid Apple DH generator");
        }
        const peerPub = bytesToBigIntBE(peerPubBuf);
        if (peerPub <= 1n || peerPub >= prime - 1n) {
          throw new RfbError("protocol", "Invalid Apple DH peer public key");
        }
        const priv = bytesToBigIntBE(crypto.randomBytes(keyLen)) % (prime - 2n) + 1n;
        const sharedNum = modPow(peerPub, priv, prime);
        if (sharedNum <= 1n) {
          throw new RfbError("protocol", "Degenerate Apple DH shared secret");
        }
        const clientPub = bigIntToBytesBE(modPow(gen, priv, prime), keyLen);
        const shared = bigIntToBytesBE(sharedNum, keyLen);
        const encCreds = encryptAppleDhCredentials(creds.username, creds.password, shared);
        sock.write(Buffer.concat([encCreds, clientPub]));
      } else if (chosen === SEC_VNC_AUTH) {
        const challenge = await reader.readExact(16, 3000);
        sock.write(encryptVncChallenge(creds.password, challenge));
      }

      // 3. SecurityResult
      const resBuf = await reader.readExact(4, 4000);
      const secResult = resBuf.readUInt32BE(0);
      if (secResult !== 0) {
        this.rejected = { ...creds };
        let detail = "";
        try {
          const reasonLen = (await reader.readExact(4, 500)).readUInt32BE(0);
          if (reasonLen > 0 && reasonLen < 1024) {
            detail = (await reader.readExact(reasonLen, 500)).toString("utf8");
          }
        } catch {
          // optional reason string
        }
        throw new RfbError(
          "auth_failed",
          detail || "Screen Sharing authentication failed — check your Mac username and password",
        );
      }

      // 4. ClientInit (shared = 1) & ServerInit
      sock.write(Buffer.from([1]));
      const initHdr = await reader.readExact(24, 4000);
      this.width = initHdr.readUInt16BE(0);
      this.height = initHdr.readUInt16BE(2);
      const nameLen = initHdr.readUInt32BE(20);
      if (nameLen > 65_536) {
        throw new RfbError("protocol", `RFB desktop name too long (${nameLen} bytes)`);
      }
      if (nameLen > 0) await reader.readExact(nameLen, 3000);
      if (this.width <= 0 || this.height <= 0 || this.width > 16384 || this.height > 16384) {
        throw new RfbError("protocol", `Invalid RFB framebuffer size: ${this.width}x${this.height}`);
      }
      this.bgra = Buffer.alloc(this.width * this.height * 4, 0);
      this.hasFullFrame = false;
      this.inflater = zlib.createInflate();

      // 5. SetPixelFormat: 32-bit BGRA little-endian
      const spf = Buffer.alloc(20, 0);
      spf[0] = 0; // SetPixelFormat
      spf[4] = 32; // bits-per-pixel
      spf[5] = 24; // depth
      spf[6] = 0; // little-endian
      spf[7] = 1; // true-colour
      spf.writeUInt16BE(255, 8); // red-max
      spf.writeUInt16BE(255, 10); // green-max
      spf.writeUInt16BE(255, 12); // blue-max
      spf[14] = 16; // red-shift
      spf[15] = 8; // green-shift
      spf[16] = 0; // blue-shift
      sock.write(spf);

      // 6. SetEncodings: Zlib (6), Raw (0), DesktopSize (-223)
      const encs = [ENCODING_ZLIB, ENCODING_RAW, ENCODING_DESKTOP_SIZE];
      const setEnc = Buffer.alloc(4 + encs.length * 4, 0);
      setEnc[0] = 2; // SetEncodings
      setEnc.writeUInt16BE(encs.length, 2);
      for (let i = 0; i < encs.length; i++) setEnc.writeInt32BE(encs[i], 4 + i * 4);
      sock.write(setEnc);

      this.touchIdle();
    } catch (err) {
      this.disconnect();
      throw err;
    }
  }

  private inflateZlib(compressed: Buffer, expectedBytes: number): Promise<Buffer> {
    if (expectedBytes <= 0) return Promise.resolve(Buffer.alloc(0));
    if (expectedBytes > this.bgra.length) {
      return Promise.reject(new RfbError("protocol", `RFB zlib rectangle exceeds framebuffer (${expectedBytes} bytes)`));
    }
    const inf = this.inflater;
    if (!inf) return Promise.reject(new RfbError("protocol", "RFB zlib stream missing"));
    return new Promise<Buffer>((resolve, reject) => {
      const parts: Buffer[] = [];
      let got = 0;
      const timer = setTimeout(() => {
        cleanup();
        reject(new RfbError("timeout", "RFB zlib inflate timed out"));
      }, 5000);
      const onData = (chunk: Buffer) => {
        got += chunk.length;
        if (got > expectedBytes) {
          cleanup();
          reject(new RfbError("protocol", `RFB zlib inflate overflow (${got} > ${expectedBytes})`));
          return;
        }
        parts.push(chunk);
        if (got === expectedBytes) {
          cleanup();
          resolve(Buffer.concat(parts, got));
        }
      };
      const onError = (err: Error) => {
        cleanup();
        reject(new RfbError("protocol", `RFB zlib inflate error: ${err.message}`));
      };
      const cleanup = () => {
        clearTimeout(timer);
        inf.off("data", onData);
        inf.off("error", onError);
      };
      inf.on("data", onData);
      inf.on("error", onError);
      inf.write(compressed);
      inf.flush(zlib.constants.Z_SYNC_FLUSH);
    });
  }

  private copyRectToFramebuffer(x: number, y: number, w: number, h: number, pixels: Buffer): void {
    const stride = this.width * 4;
    const rowBytes = w * 4;
    for (let row = 0; row < h; row++) {
      const dy = y + row;
      if (dy < 0 || dy >= this.height) continue;
      const srcOff = row * rowBytes;
      const dstOff = dy * stride + x * 4;
      const maxCopy = Math.min(rowBytes, (this.width - x) * 4);
      if (maxCopy > 0 && dstOff >= 0 && srcOff + maxCopy <= pixels.length) {
        pixels.copy(this.bgra, dstOff, srcOff, srcOff + maxCopy);
      }
    }
  }

  captureFrame(creds: RfbCredentials): Promise<RfbFrame> {
    return this.enqueue(async () => {
      await this.ensureConnected(creds);
      const sock = this.socket;
      const reader = this.reader;
      if (!sock || !reader) throw new RfbError("unavailable", "RFB disconnected");

      try {
        // Request full frame the first time, incremental updates thereafter
        const req = Buffer.alloc(10, 0);
        req[0] = 3; // FramebufferUpdateRequest
        req[1] = this.hasFullFrame ? 1 : 0;
        req.writeUInt16BE(0, 2);
        req.writeUInt16BE(0, 4);
        req.writeUInt16BE(this.width, 6);
        req.writeUInt16BE(this.height, 8);
        sock.write(req);

        // Read server messages until we get a FramebufferUpdate (type 0)
        for (let guard = 0; guard < 16; guard++) {
          const typeBuf = await reader.readExact(1, this.hasFullFrame ? 450 : 5000).catch((err: unknown) => {
            // Incremental update with no screen change can legitimately time out -> reuse current framebuffer
            if (this.hasFullFrame && err instanceof RfbError && err.code === "timeout") return null;
            throw err;
          });
          if (!typeBuf) {
            this.touchIdle();
            return { width: this.width, height: this.height, bgra: this.bgra, rev: this.frameRev, changed: false };
          }
          const msgType = typeBuf[0];
          if (msgType === 0) {
            const hdr = await reader.readExact(3, 4000);
            const numRects = hdr.readUInt16BE(1);
            let resized = false;
            let pixelDirty = false;
            for (let i = 0; i < numRects; i++) {
              const r = await reader.readExact(12, 4000);
              const rx = r.readUInt16BE(0);
              const ry = r.readUInt16BE(2);
              const rw = r.readUInt16BE(4);
              const rh = r.readUInt16BE(6);
              const enc = r.readInt32BE(8);
              if (enc === ENCODING_DESKTOP_SIZE) {
                if (rw > 0 && rh > 0 && rw <= 16384 && rh <= 16384) {
                  this.width = rw;
                  this.height = rh;
                  this.bgra = Buffer.alloc(rw * rh * 4, 0);
                  this.hasFullFrame = false;
                  resized = true;
                  pixelDirty = true;
                }
              } else if (enc === ENCODING_RAW) {
                const byteLen = rw * rh * 4;
                if (byteLen > 128 * 1024 * 1024) {
                  throw new RfbError("protocol", `RFB raw rect too large: ${rw}x${rh}`);
                }
                const pixels = await reader.readExact(byteLen, 5000);
                this.copyRectToFramebuffer(rx, ry, rw, rh, pixels);
                pixelDirty = true;
              } else if (enc === ENCODING_ZLIB) {
                const byteLen = rw * rh * 4;
                if (byteLen > 128 * 1024 * 1024) {
                  throw new RfbError("protocol", `RFB zlib rect too large: ${rw}x${rh}`);
                }
                const lenBuf = await reader.readExact(4, 4000);
                const compLen = lenBuf.readUInt32BE(0);
                if (compLen > 64 * 1024 * 1024) {
                  throw new RfbError("protocol", `RFB zlib payload too large: ${compLen}`);
                }
                const compressed = await reader.readExact(compLen, 5000);
                const pixels = await this.inflateZlib(compressed, byteLen);
                this.copyRectToFramebuffer(rx, ry, rw, rh, pixels);
                pixelDirty = true;
              } else {
                throw new RfbError("protocol", `Unsupported RFB encoding: ${enc}`);
              }
            }
            if (resized) {
              // Ask immediately for a full frame at the new resolution (e.g. Lock Screen -> Desktop)
              const fullReq = Buffer.alloc(10, 0);
              fullReq[0] = 3;
              fullReq[1] = 0;
              fullReq.writeUInt16BE(this.width, 6);
              fullReq.writeUInt16BE(this.height, 8);
              sock.write(fullReq);
              continue;
            }
            const changed = !this.hasFullFrame || pixelDirty;
            if (changed) this.frameRev++;
            this.hasFullFrame = true;
            this.touchIdle();
            // Always return the internal buffer view (zero-copy); caller skips re-encoding when !changed and cache matches.
            return {
              width: this.width,
              height: this.height,
              bgra: this.bgra,
              rev: this.frameRev,
              changed,
            };
          } else if (msgType === 1) {
            // SetColourMapEntries
            const hdr = await reader.readExact(5, 3000);
            const count = hdr.readUInt16BE(3);
            await reader.readExact(count * 6, 3000);
          } else if (msgType === 2) {
            // Bell
          } else if (msgType === 3) {
            // ServerCutText
            const hdr = await reader.readExact(7, 3000);
            let remaining = hdr.readUInt32BE(3);
            if (remaining > 4 * 1024 * 1024) {
              throw new RfbError("protocol", `RFB ServerCutText too large (${remaining} bytes)`);
            }
            while (remaining > 0) {
              const step = Math.min(remaining, 65_536);
              await reader.readExact(step, 3000);
              remaining -= step;
            }
          } else {
            throw new RfbError("protocol", `Unknown RFB server message type: ${msgType}`);
          }
        }
        if (!this.hasFullFrame) {
          throw new RfbError("timeout", "RFB server did not deliver an initial framebuffer");
        }
        return { width: this.width, height: this.height, bgra: this.bgra, rev: this.frameRev, changed: false };
      } catch (err) {
        this.disconnect();
        throw err;
      }
    });
  }

  private writePointer(mask: number, x: number, y: number): void {
    if (!this.socket || this.socket.destroyed || this.width <= 0 || this.height <= 0) {
      throw new RfbError("unavailable", "RFB disconnected");
    }
    const buf = Buffer.alloc(6);
    buf[0] = 5; // PointerEvent
    buf[1] = mask;
    buf.writeUInt16BE(Math.max(0, Math.min(this.width - 1, Math.round(x))), 2);
    buf.writeUInt16BE(Math.max(0, Math.min(this.height - 1, Math.round(y))), 4);
    this.socket.write(buf);
  }

  private writeKey(down: boolean, keysym: number): void {
    if (!this.socket || this.socket.destroyed) {
      throw new RfbError("unavailable", "RFB disconnected");
    }
    const buf = Buffer.alloc(8, 0);
    buf[0] = 4; // KeyEvent
    buf[1] = down ? 1 : 0;
    buf.writeUInt32BE(keysym >>> 0, 4);
    this.socket.write(buf);
  }

  sendPointer(
    creds: RfbCredentials,
    action: "click" | "double_click" | "right_click" | "scroll",
    nx: number,
    ny: number,
    dy = 0,
    isAllowed: () => boolean = () => true,
  ): Promise<void> {
    return this.enqueueInput(creds, isAllowed, async () => {
      const px = Math.max(0, Math.min(1, nx)) * this.width;
      const py = Math.max(0, Math.min(1, ny)) * this.height;
      if (action === "scroll") {
        if (dy === 0) return;
        const steps = Math.min(10, Math.round(Math.abs(dy)));
        if (steps <= 0) return;
        const mask = dy > 0 ? 1 << 3 : 1 << 4;
        for (let i = 0; i < steps; i++) {
          this.writePointer(mask, px, py);
          this.writePointer(0, px, py);
        }
      } else if (action === "right_click") {
        this.writePointer(0, px, py);
        this.writePointer(1 << 2, px, py);
        this.writePointer(0, px, py);
      } else {
        const clicks = action === "double_click" ? 2 : 1;
        this.writePointer(0, px, py);
        for (let i = 0; i < clicks; i++) {
          this.writePointer(1, px, py);
          this.writePointer(0, px, py);
          if (i + 1 < clicks) await new Promise((r) => setTimeout(r, 40));
        }
      }
    });
  }

  sendText(creds: RfbCredentials, text: string, isAllowed: () => boolean = () => true): Promise<void> {
    return this.enqueueInput(creds, isAllowed, () => {
      for (const ch of text) {
        const sym = charToKeysym(ch);
        if (sym === null) continue;
        this.writeKey(true, sym);
        this.writeKey(false, sym);
      }
    });
  }

  sendKey(
    creds: RfbCredentials,
    key: string,
    modifiers: string[] = [],
    isAllowed: () => boolean = () => true,
  ): Promise<boolean> {
    return this.enqueueInput(creds, isAllowed, () => {
      const sym = keyNameToKeysym(key);
      if (sym === null) return false;
      const modSyms: number[] = [];
      for (const m of modifiers) {
        if (Object.hasOwn(RFB_MODIFIER_KEYSYMS, m)) modSyms.push(RFB_MODIFIER_KEYSYMS[m]);
      }
      for (const ms of modSyms) this.writeKey(true, ms);
      this.writeKey(true, sym);
      this.writeKey(false, sym);
      for (let i = modSyms.length - 1; i >= 0; i--) this.writeKey(false, modSyms[i]);
      return true;
    });
  }
}
