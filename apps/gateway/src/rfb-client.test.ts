import crypto from "node:crypto";
import net from "node:net";
import zlib from "node:zlib";
import { describe, expect, test } from "bun:test";
import {
  bgraToBmp,
  bigIntToBytesBE,
  bytesToBigIntBE,
  charToKeysym,
  encryptAppleDhCredentials,
  encryptVncChallenge,
  keyNameToKeysym,
  LocalRfbClient,
  modPow,
  RfbError,
} from "./rfb-client.ts";
import { parseMacPort5900Listeners } from "./port5900.ts";

describe("RFB crypto & encoding helpers", () => {
  test("modPow & big-endian integer conversions round-trip", () => {
    expect(modPow(2n, 10n, 1000n)).toBe(24n);
    expect(modPow(5n, 3n, 23n)).toBe(10n);
    const bytes = bigIntToBytesBE(0x0102030405n, 8);
    expect(bytes).toEqual(Buffer.from([0, 0, 0, 1, 2, 3, 4, 5]));
    expect(bytesToBigIntBE(bytes)).toBe(0x0102030405n);
  });

  test("encryptAppleDhCredentials produces AES-128-ECB(MD5(shared)) 128-byte block", () => {
    const shared = Buffer.from("0123456789abcdef0123456789abcdef", "hex");
    const enc = encryptAppleDhCredentials("alice", "s3cr3t!", shared);
    expect(enc.length).toBe(128);

    const aesKey = crypto.createHash("md5").update(shared).digest();
    const decipher = crypto.createDecipheriv("aes-128-ecb", aesKey, null);
    decipher.setAutoPadding(false);
    const dec = Buffer.concat([decipher.update(enc), decipher.final()]);
    expect(dec.subarray(0, 5).toString("utf8")).toBe("alice");
    expect(dec[5]).toBe(0);
    expect(dec.subarray(64, 71).toString("utf8")).toBe("s3cr3t!");
    expect(dec[71]).toBe(0);
  });

  test("encryptVncChallenge produces standard 16-byte VNC DES-ECB response", () => {
    const challenge = Buffer.from("0102030405060708090a0b0c0d0e0f10", "hex");
    const out1 = encryptVncChallenge("password", challenge);
    const out2 = encryptVncChallenge("password", challenge);
    const out3 = encryptVncChallenge("otherpwd", challenge);
    expect(out1.length).toBe(16);
    expect(out1.equals(out2)).toBe(true);
    expect(out1.equals(out3)).toBe(false);
  });

  test("bgraToBmp writes top-down 32-bit BI_RGB BMP header", () => {
    const bgra = Buffer.alloc(4 * 2 * 4, 0x7f);
    const bmp = bgraToBmp(4, 2, bgra);
    expect(bmp.length).toBe(54 + bgra.length);
    expect(bmp.toString("ascii", 0, 2)).toBe("BM");
    expect(bmp.readUInt32LE(2)).toBe(bmp.length);
    expect(bmp.readUInt32LE(10)).toBe(54);
    expect(bmp.readInt32LE(18)).toBe(4);
    expect(bmp.readInt32LE(22)).toBe(-2);
    expect(bmp.readUInt16LE(28)).toBe(32);
  });

  test("charToKeysym & keyNameToKeysym map ASCII, special keys, and Unicode", () => {
    expect(charToKeysym("a")).toBe(0x61);
    expect(charToKeysym("\n")).toBe(0xff0d);
    expect(charToKeysym("中")).toBe(0x01000000 | 0x4e2d);
    expect(keyNameToKeysym("Enter")).toBe(0xff0d);
    expect(keyNameToKeysym("Backspace")).toBe(0xff08);
    expect(keyNameToKeysym("ArrowUp")).toBe(0xff52);
    expect(keyNameToKeysym("v")).toBe(0x76);
    expect(keyNameToKeysym("UnknownKeyName")).toBeNull();
  });
});

interface MockRfbCapture {
  username: string;
  password: string;
  pointerEvents: Array<{ mask: number; x: number; y: number }>;
  keyEvents: Array<{ down: boolean; keysym: number }>;
}

async function startMockRfbServer(opts: {
  authOk?: boolean;
  encoding?: "raw" | "zlib";
}): Promise<{ server: net.Server; port: number; captured: MockRfbCapture }> {
  const captured: MockRfbCapture = {
    username: "",
    password: "",
    pointerEvents: [],
    keyEvents: [],
  };
  const authOk = opts.authOk ?? true;
  const encoding = opts.encoding ?? "raw";
  // 16-byte prime (2^127 - 1, Mersenne prime) and generator 2
  const keyLen = 16;
  const prime = (1n << 127n) - 1n;
  const gen = 2n;
  const serverPriv = 0x123456789abcdef123456789n;
  const serverPub = bigIntToBytesBE(modPow(gen, serverPriv, prime), keyLen);
  const primeBytes = bigIntToBytesBE(prime, keyLen);

  const server = net.createServer((sock) => {
    let buf = Buffer.alloc(0);
    let stage: "ver" | "sec_choice" | "dh_resp" | "client_init" | "main" = "ver";
    const deflater = zlib.createDeflate();

    sock.write("RFB 003.008\n");

    const sendFrame = (w: number, h: number) => {
      const pixels = Buffer.alloc(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        pixels[i * 4 + 0] = 10;
        pixels[i * 4 + 1] = 200;
        pixels[i * 4 + 2] = 50;
        pixels[i * 4 + 3] = 0;
      }
      const hdr = Buffer.alloc(16, 0);
      hdr[0] = 0; // FramebufferUpdate
      hdr.writeUInt16BE(1, 2); // 1 rect
      hdr.writeUInt16BE(0, 4);
      hdr.writeUInt16BE(0, 6);
      hdr.writeUInt16BE(w, 8);
      hdr.writeUInt16BE(h, 10);
      if (encoding === "zlib") {
        hdr.writeInt32BE(6, 12);
        const chunks: Buffer[] = [];
        const onData = (c: Buffer) => chunks.push(c);
        deflater.on("data", onData);
        deflater.write(pixels);
        deflater.flush(zlib.constants.Z_SYNC_FLUSH, () => {
          deflater.off("data", onData);
          const comp = Buffer.concat(chunks);
          const lenBuf = Buffer.alloc(4);
          lenBuf.writeUInt32BE(comp.length, 0);
          sock.write(Buffer.concat([hdr, lenBuf, comp]));
        });
      } else {
        hdr.writeInt32BE(0, 12);
        sock.write(Buffer.concat([hdr, pixels]));
      }
    };

    const consume = () => {
      while (true) {
        if (stage === "ver") {
          if (buf.length < 12) return;
          buf = buf.subarray(12);
          // Offer Apple DH (30) and VNC Auth (2)
          sock.write(Buffer.from([2, 30, 2]));
          stage = "sec_choice";
        } else if (stage === "sec_choice") {
          if (buf.length < 1) return;
          const chosen = buf[0];
          buf = buf.subarray(1);
          if (chosen === 30) {
            const dhHdr = Buffer.alloc(4);
            dhHdr.writeUInt16BE(Number(gen), 0);
            dhHdr.writeUInt16BE(keyLen, 2);
            sock.write(Buffer.concat([dhHdr, primeBytes, serverPub]));
            stage = "dh_resp";
          } else {
            sock.destroy();
            return;
          }
        } else if (stage === "dh_resp") {
          if (buf.length < 128 + keyLen) return;
          const encCreds = buf.subarray(0, 128);
          const clientPubBytes = buf.subarray(128, 128 + keyLen);
          buf = buf.subarray(128 + keyLen);

          const shared = bigIntToBytesBE(
            modPow(bytesToBigIntBE(clientPubBytes), serverPriv, prime),
            keyLen,
          );
          const aesKey = crypto.createHash("md5").update(shared).digest();
          const dec = crypto.createDecipheriv("aes-128-ecb", aesKey, null);
          dec.setAutoPadding(false);
          const plain = Buffer.concat([dec.update(encCreds), dec.final()]);
          captured.username = plain.subarray(0, 64).toString("utf8").replace(/\0+$/, "");
          captured.password = plain.subarray(64, 128).toString("utf8").replace(/\0+$/, "");

          const res = Buffer.alloc(4);
          res.writeUInt32BE(authOk ? 0 : 1, 0);
          sock.write(res);
          if (!authOk) {
            const reason = Buffer.from("Bad password");
            const rLen = Buffer.alloc(4);
            rLen.writeUInt32BE(reason.length, 0);
            sock.write(Buffer.concat([rLen, reason]));
            sock.end();
            return;
          }
          stage = "client_init";
        } else if (stage === "client_init") {
          if (buf.length < 1) return;
          buf = buf.subarray(1);
          const init = Buffer.alloc(24 + 3, 0);
          init.writeUInt16BE(4, 0);
          init.writeUInt16BE(2, 2);
          init.writeUInt32BE(3, 20);
          init.write("Mac", 24, "ascii");
          sock.write(init);
          stage = "main";
        } else {
          if (buf.length < 1) return;
          const msgType = buf[0];
          if (msgType === 0) {
            if (buf.length < 20) return;
            buf = buf.subarray(20);
          } else if (msgType === 2) {
            if (buf.length < 4) return;
            const n = buf.readUInt16BE(2);
            if (buf.length < 4 + n * 4) return;
            buf = buf.subarray(4 + n * 4);
          } else if (msgType === 3) {
            if (buf.length < 10) return;
            buf = buf.subarray(10);
            sendFrame(4, 2);
          } else if (msgType === 4) {
            if (buf.length < 8) return;
            captured.keyEvents.push({
              down: buf[1] === 1,
              keysym: buf.readUInt32BE(4),
            });
            buf = buf.subarray(8);
          } else if (msgType === 5) {
            if (buf.length < 6) return;
            captured.pointerEvents.push({
              mask: buf[1],
              x: buf.readUInt16BE(2),
              y: buf.readUInt16BE(4),
            });
            buf = buf.subarray(6);
          } else {
            return;
          }
        }
      }
    };

    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      consume();
    });
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return { server, port, captured };
}

describe("LocalRfbClient protocol integration", () => {
  test("authenticates via Apple DH (Type 30), captures Raw frame, and sends pointer/key events", async () => {
    const mock = await startMockRfbServer({ authOk: true, encoding: "raw" });
    const client = new LocalRfbClient(mock.port);
    try {
      const creds = { username: "ranzhouhang", password: "unlock-password" };
      const frame = await client.captureFrame(creds);
      expect(mock.captured.username).toBe("ranzhouhang");
      expect(mock.captured.password).toBe("unlock-password");
      expect(frame.width).toBe(4);
      expect(frame.height).toBe(2);
      expect(frame.bgra.subarray(0, 4)).toEqual(Buffer.from([10, 200, 50, 0]));

      await client.sendPointer(creds, "click", 0.5, 0.5);
      await client.sendText(creds, "ab");
      expect(await client.sendKey(creds, "Enter", ["cmd"])).toBe(true);
      await new Promise((r) => setTimeout(r, 30));

      expect(mock.captured.pointerEvents.some((e) => e.mask === 1)).toBe(true);
      expect(mock.captured.keyEvents.map((e) => [e.down, e.keysym])).toEqual([
        [true, 0x61],
        [false, 0x61],
        [true, 0x62],
        [false, 0x62],
        [true, 0xffeb],
        [true, 0xff0d],
        [false, 0xff0d],
        [false, 0xffeb],
      ]);
    } finally {
      client.disconnect();
      mock.server.close();
    }
  });

  test("decodes Zlib (encoding 6) framebuffer updates", async () => {
    const mock = await startMockRfbServer({ authOk: true, encoding: "zlib" });
    const client = new LocalRfbClient(mock.port);
    try {
      const frame = await client.captureFrame({ username: "u", password: "p" });
      expect(frame.width).toBe(4);
      expect(frame.height).toBe(2);
      expect(frame.bgra.subarray(0, 4)).toEqual(Buffer.from([10, 200, 50, 0]));
    } finally {
      client.disconnect();
      mock.server.close();
    }
  });

  test("reports auth_failed when server rejects Apple DH credentials", async () => {
    const mock = await startMockRfbServer({ authOk: false });
    const client = new LocalRfbClient(mock.port);
    try {
      let caught: unknown;
      try {
        await client.captureFrame({ username: "u", password: "wrong" });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(RfbError);
      expect((caught as RfbError).code).toBe("auth_failed");
    } finally {
      client.disconnect();
      mock.server.close();
    }
  });

  test("reports unavailable when port refuses connection", async () => {
    const tmp = net.createServer();
    await new Promise<void>((resolve) => tmp.listen(0, "127.0.0.1", () => resolve()));
    const addr = tmp.address();
    const unusedPort = typeof addr === "object" && addr ? addr.port : 59999;
    tmp.close();

    const client = new LocalRfbClient(unusedPort);
    let caught: unknown;
    try {
      await client.captureFrame({ username: "u", password: "p" });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(RfbError);
    expect((caught as RfbError).code).toBe("unavailable");
  });

  test("rejects degenerate/small Apple DH prime before sending credentials", async () => {
    const server = net.createServer((sock) => {
      let stage = 0;
      sock.write("RFB 003.008\n");
      sock.on("data", () => {
        if (stage === 0) {
          stage = 1;
          sock.write(Buffer.from([1, 30]));
        } else if (stage === 1) {
          stage = 2;
          // Trivial prime = 3 (padded to 16 bytes) and peerPub = 2
          const hdr = Buffer.alloc(4);
          hdr.writeUInt16BE(2, 0);
          hdr.writeUInt16BE(16, 2);
          const weakPrime = bigIntToBytesBE(3n, 16);
          const peerPub = bigIntToBytesBE(2n, 16);
          sock.write(Buffer.concat([hdr, weakPrime, peerPub]));
        }
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    const client = new LocalRfbClient(port);
    try {
      let caught: unknown;
      try {
        await client.captureFrame({ username: "u", password: "secret" });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(RfbError);
      expect((caught as RfbError).code).toBe("protocol");
    } finally {
      client.disconnect();
      server.close();
    }
  });

  test("parseMacPort5900Listeners parses macOS netstat -anv -p tcp rows including squatter bindings", () => {
    const sample = [
      "Active Internet connections (including servers)",
      "Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)          rxbytes      txbytes  rhiwat  shiwat          process:pid    state",
      "tcp4       0      0  *.5900                 *.*                    LISTEN                 0            0  131072  131072          launchd:1      00180",
      "tcp6       0      0  *.5900                 *.*                    LISTEN                 0            0  131072  131072          launchd:1      00180",
      "tcp4       0      0  127.0.0.1.5900         *.*                    LISTEN                 0            0  131072  131072          evilapp:55555  00100",
      "tcp4       0      0  192.168.1.5.5900       *.*                    LISTEN                 0            0  131072  131072          other:999      00100",
      "tcp4       0      0  127.0.0.1.5900         127.0.0.1.54321        ESTABLISHED            0            0  131072  131072          client:42      00100",
    ].join("\n");
    const listeners = parseMacPort5900Listeners(sample);
    expect(listeners).toEqual([
      { proto: "tcp4", localAddr: "*.5900", pid: 1 },
      { proto: "tcp6", localAddr: "*.5900", pid: 1 },
      { proto: "tcp4", localAddr: "127.0.0.1.5900", pid: 55555 },
    ]);
  });

  test("rejects oversized RFB refusal reason length instead of unbounded read", async () => {
    const server = net.createServer((sock) => {
      sock.write("RFB 003.008\n");
      sock.once("data", () => {
        const buf = Buffer.alloc(5);
        buf[0] = 0; // numTypes = 0 (refused)
        buf.writeUInt32BE(10 * 1024 * 1024, 1); // 10 MiB reason length
        sock.write(buf);
      });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    const client = new LocalRfbClient(port);
    try {
      let caught: unknown;
      try {
        await client.captureFrame({ username: "u", password: "p" });
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(RfbError);
      expect((caught as RfbError).code).toBe("protocol");
    } finally {
      client.disconnect();
      server.close();
    }
  });
});
