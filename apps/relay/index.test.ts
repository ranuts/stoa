import { afterEach, describe, expect, test } from "bun:test";
import worker, { StoaRoom, type Env } from "./src/index";

const realNow = Date.now;
/** Lets time pass for the room without waiting. */
const later = (ms: number) => {
  const now = Date.now();
  Date.now = () => now + ms;
};
afterEach(() => {
  Date.now = realNow;
});

class MockWs {
  sent: string[] = [];
  closed = false;
  closeCode = 0;
  pingedAt = 0;
  attachment: unknown = null;
  send(msg: string) {
    this.sent.push(msg);
  }
  close(code = 1000) {
    this.closed = true;
    this.closeCode = code;
  }
  serializeAttachment(v: unknown) {
    this.attachment = v;
  }
  deserializeAttachment() {
    return this.attachment;
  }
  /** The last message, parsed. */
  last(): unknown {
    return JSON.parse(this.sent.at(-1) ?? "null");
  }
}

function createMockRoom(extraEnv: Partial<Env> = {}) {
  const storageMap = new Map<string, unknown>();
  const sockets: Array<{ ws: MockWs; tags: string[] }> = [];

  const ctx = {
    setWebSocketAutoResponse: () => {},
    acceptWebSocket: (ws: WebSocket, tags?: string[]) => {
      sockets.push({ ws: ws as unknown as MockWs, tags: tags ?? [] });
    },
    getWebSockets: (tag?: string) =>
      sockets
        .filter((s) => !s.ws.closed && (!tag || s.tags.includes(tag)))
        .map((s) => s.ws as unknown as WebSocket),
    getTags: (ws: WebSocket) =>
      sockets.find((s) => s.ws === (ws as unknown as MockWs))?.tags ?? [],
    getWebSocketAutoResponseTimestamp: (ws: WebSocket) => {
      const at = (ws as unknown as MockWs).pingedAt;
      return at ? new Date(at) : null;
    },
    waitUntil: (p: Promise<unknown>) => {
      void p.catch(() => {});
    },
    storage: {
      get: async <T>(k: string) => storageMap.get(k) as T | undefined,
      put: async (k: string, v: unknown) => {
        storageMap.set(k, v);
      },
      delete: async (k: string) => storageMap.delete(k),
      getAlarm: async () => storageMap.get("alarm") ?? null,
      setAlarm: async (at: number) => {
        storageMap.set("alarm", at);
      },
    },
  } as unknown as DurableObjectState;

  const env: Env = { STOA_ROOM: {} as DurableObjectNamespace, ...extraEnv };
  const room = new StoaRoom(ctx, env);
  /** Runs the alarm when it is due, as Cloudflare does: it is no longer set while it runs. */
  const alarm = async () => {
    const at = Number(storageMap.get("alarm") ?? Infinity);
    if (at > Date.now()) return;
    storageMap.delete("alarm");
    await room.alarm();
  };
  const connect = (role: "desktop" | "mobile") => {
    const ws = new MockWs();
    ws.attachment = { connectedAt: Date.now() };
    sockets.push({ ws, tags: [role] });
    return ws;
  };
  const send = (from: MockWs, msg: unknown) =>
    room.webSocketMessage(from as unknown as WebSocket, typeof msg === "string" ? msg : JSON.stringify(msg));
  return { room, connect, send, alarm, storageMap };
}

const TOKEN = "a".repeat(32);
const DESKTOP_SECRET = "d".repeat(48);

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}
/** The name of the room that belongs to `DESKTOP_SECRET`. */
const ownRoom = async () => `d1-${(await sha256Hex(DESKTOP_SECRET)).slice(0, 32)}`;
const status = (ok: boolean, state: unknown = null) => ({ type: "status", ok, state });

async function call(room: StoaRoom, path: string, init: { method?: string; desktop?: string } = {}) {
  return room.fetch(
    new Request(`https://relay.example.com/stoa/v1/${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        "X-Stoa-Room": await ownRoom(),
        ...(init.desktop ? { "X-Stoa-Desktop": init.desktop } : {}),
      },
    }),
  );
}

const codeOf = async (res: Response) =>
  ((await res.json()) as { error?: { code?: string } }).error?.code;

describe("stoa-relay Worker & StoaRoom", () => {
  test("GET /health returns service metadata without auth", async () => {
    const res = await worker.fetch(new Request("https://relay.example.com/health"), {
      STOA_ROOM: {} as DurableObjectNamespace,
      RELAY_SECRET: "top-secret-key",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string; authRequired: boolean };
    expect(body.ok).toBe(true);
    expect(body.service).toBe("stoa-relay");
    expect(body.authRequired).toBe(true);
  });

  test("Edge RELAY_SECRET rejects unauthorized room traffic with 403", async () => {
    const res = await worker.fetch(
      new Request("https://relay.example.com/room/room12345678/stoa/v1/status?key=owner-secret-value"),
      {
        STOA_ROOM: {} as DurableObjectNamespace,
        RELAY_SECRET: "owner-secret-value",
      },
    );
    expect(res.status).toBe(403);
  });

  test("refuses to run without RELAY_SECRET and has no pairing directory", async () => {
    const request = () => new Request("https://relay.example.com/pair/claim", { method: "POST" });
    const open = await worker.fetch(request(), { STOA_ROOM: {} as DurableObjectNamespace });
    expect(open.status).toBe(503);
    const locked = await worker.fetch(
      new Request("https://relay.example.com/pair/claim", {
        method: "POST",
        headers: { "X-Relay-Secret": "owner-secret-value" },
      }),
      { STOA_ROOM: {} as DurableObjectNamespace, RELAY_SECRET: "owner-secret-value" },
    );
    expect(locked.status).toBe(404);
  });

  test("keeps only encrypted state, and says so when a message is too long", async () => {
    const { room, connect, send, storageMap } = createMockRoom();
    storageMap.set("tokenHash", await sha256Hex(TOKEN));
    const desktop = connect("desktop");
    const mobile = connect("mobile");
    const readState = async () => ((await (await call(room, "status")).json()) as { state: unknown }).state;
    await send(desktop, { type: "state", state: { isGenerating: false } });
    expect(await readState()).toBeNull();
    const envelope = { type: "e2ee", kind: "state", iv: "aXY=", ct: "Y3Q=" };
    await send(desktop, envelope);
    expect(await readState()).toEqual(envelope);
    expect(mobile.last()).toEqual(status(true, envelope));

    await send(desktop, { ...envelope, ct: "x".repeat(2 * 1024 * 1024) });
    expect(desktop.last()).toEqual({ type: "too_large", limit: 2 * 1024 * 1024 });
    await send(mobile, { ...envelope, kind: "command", ct: "x".repeat(2 * 1024 * 1024) });
    expect(mobile.last()).toEqual({ type: "too_large", limit: 2 * 1024 * 1024 });
    expect(await readState()).toEqual(envelope);
  });

  test("forwards only encrypted commands from phones and only state or frames from the desktop", async () => {
    const { connect, send } = createMockRoom();
    const desktop = connect("desktop");
    const mobile = connect("mobile");

    await send(mobile, { type: "prompt", text: "plain" });
    await send(mobile, { type: "e2ee", kind: "state", iv: "a", ct: "b" });
    expect(desktop.sent).toEqual([]);
    await send(mobile, { type: "e2ee", kind: "command", iv: "a", ct: "b" });
    expect(desktop.sent.length).toBe(1);

    await send(desktop, { type: "state", state: { isGenerating: true } });
    await send(desktop, { type: "e2ee", kind: "command", iv: "a", ct: "b" });
    expect(mobile.sent).toEqual([]);
    await send(desktop, { type: "e2ee", kind: "screen_frame", iv: "a", ct: "b" });
    expect(mobile.sent.length).toBe(1);
  });

  test("reports a command that no desktop could receive and never keeps a delta as the full state", async () => {
    const { room, connect, send, storageMap } = createMockRoom();
    storageMap.set("tokenHash", await sha256Hex(TOKEN));
    const mobile = connect("mobile");
    await send(mobile, { type: "e2ee", kind: "command", iv: "cmd-1", ct: "b" });
    expect(mobile.last()).toEqual({ type: "undelivered", id: "cmd-1" });

    await send(connect("desktop"), { type: "e2ee", kind: "state", iv: "a", ct: "b", delta: true });
    expect(await (await call(room, "status")).json()).toEqual({ ok: true, lanIp: null, state: null });
  });

  test("a computer that fell asleep is reported as offline, and commands to it as undelivered", async () => {
    const { room, connect, send, alarm, storageMap } = createMockRoom();
    storageMap.set("tokenHash", await sha256Hex(TOKEN));
    const mobile = connect("mobile");
    const desktop = connect("desktop");
    const isOnline = async () => ((await (await call(room, "status")).json()) as { ok: boolean }).ok;
    // The room looks at the desktop from its next alarm on
    storageMap.set("alarm", Date.now());
    await alarm();
    expect(mobile.sent).toEqual([]);

    // Pings keep coming
    later(74_000);
    desktop.pingedAt = Date.now();
    later(3000);
    await alarm();
    expect(await isOnline()).toBe(true);
    expect(mobile.sent).toEqual([]);

    // Then the lid closes: the socket stays open and says nothing
    later(80_000);
    expect(await isOnline()).toBe(false);
    await send(mobile, { type: "e2ee", kind: "command", iv: "cmd-2", ct: "b" });
    expect(mobile.last()).toEqual({ type: "undelivered", id: "cmd-2" });
    await alarm();
    expect(mobile.last()).toEqual(status(false));
    expect(desktop.closed).toBe(true);
    expect(storageMap.has("alarm")).toBe(false);
  });

  test("tells mobiles when the desktop socket fails", async () => {
    const { room, connect } = createMockRoom();
    const desktop = connect("desktop");
    const mobile = connect("mobile");
    await room.webSocketError(desktop as unknown as WebSocket);
    expect(desktop.closed).toBe(true);
    expect(mobile.last()).toEqual(status(false));
  });

  test("a paired phone cannot act as the desktop, not even in a room nobody used yet", async () => {
    const { room, storageMap } = createMockRoom();
    for (const secret of [undefined, "p".repeat(48)]) {
      for (const [path, method] of [["status?role=desktop"], ["ws?role=desktop"], ["room/close", "POST"]]) {
        const res = await room.fetch(
          new Request(`https://relay.example.com/stoa/v1/${path}`, {
            method: method ?? "GET",
            headers: {
              Authorization: `Bearer ${TOKEN}`,
              Upgrade: "websocket",
              "X-Stoa-Room": await ownRoom(),
              ...(secret ? { "X-Stoa-Desktop": secret } : {}),
            },
          }),
        );
        expect(res.status).toBe(403);
        expect(await codeOf(res)).toBe("desktop_credential");
      }
    }
    expect(storageMap.size).toBe(0);
  });

  test("closing a room drops its phones with 4001 and lets nobody back in", async () => {
    const { room, connect } = createMockRoom();
    const phone = connect("mobile");
    expect((await call(room, "room/close", { method: "POST", desktop: DESKTOP_SECRET })).status).toBe(200);
    expect(phone.closeCode).toBe(4001);
    for (const res of [
      await call(room, "status"),
      await call(room, "status?role=desktop", { desktop: DESKTOP_SECRET }),
      await call(room, "ws?role=desktop", { desktop: DESKTOP_SECRET }),
    ]) {
      expect(res.status).toBe(410);
      expect(await codeOf(res)).toBe("room_closed");
    }
  });

  test("pushes to a phone that fell silent, not to one that still answers", async () => {
    const { connect, send, alarm, storageMap } = createMockRoom({
      PUSH_WEBHOOK_URL: "https://push.example.com/hook",
    });
    const pushed: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      pushed.push(String(init?.body));
      return new Response("");
    }) as typeof fetch;
    try {
      const desktop = connect("desktop");
      const phone = connect("mobile");
      phone.attachment = null;
      const notify = async () => {
        await send(desktop, { type: "notify", event: "approval" });
        await new Promise((r) => setTimeout(r, 5));
      };
      phone.pingedAt = Date.now() - 60_000;
      await notify();
      expect(pushed.length).toBe(1);

      // Alive a moment ago: decided only once the next ping is overdue
      phone.pingedAt = Date.now() - 1000;
      await notify();
      expect(pushed.length).toBe(1);
      expect(Number(storageMap.get("alarm")) > Date.now()).toBe(true);
      later(36_000);
      await alarm();
      expect(pushed.length).toBe(2);

      phone.pingedAt = Date.now() - 1000;
      await notify();
      later(36_000);
      phone.pingedAt = Date.now() - 1000;
      await alarm();
      expect(pushed.length).toBe(2);

      // An answered question takes no other news with it
      phone.pingedAt = Date.now() - 1000;
      for (const message of [
        { type: "notify", event: "reply" },
        { type: "notify", event: "approval" },
        { type: "notify_cancel" },
      ]) {
        await send(desktop, message);
        await new Promise((r) => setTimeout(r, 5));
      }
      later(36_000);
      await alarm();
      expect(pushed.length).toBe(3);
      pushed.pop();

      // Answered on the desktop before the second look: nobody is waiting any more
      phone.pingedAt = Date.now() - 1000;
      await notify();
      await send(desktop, { type: "notify_cancel" });
      await new Promise((r) => setTimeout(r, 5));
      later(36_000);
      await alarm();
      expect(pushed.length).toBe(2);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("the Worker names the room itself and takes only rooms that belong to a desktop", async () => {
    const { room } = createMockRoom();
    const env = {
      RELAY_SECRET: "owner-secret-value",
      STOA_ROOM: { idFromName: (n: string) => n, get: () => room } as unknown as DurableObjectNamespace,
    };
    const ask = async (roomId: string, secret: string) =>
      worker.fetch(
        new Request(`https://relay.example.com/room/${roomId}/stoa/v1/status?role=desktop`, {
          headers: {
            Authorization: `Bearer ${TOKEN}`,
            "X-Relay-Secret": "owner-secret-value",
            "X-Stoa-Desktop": secret,
            "X-Stoa-Room": await ownRoom(),
          },
        }),
        env,
      );
    expect((await ask(await ownRoom(), DESKTOP_SECRET)).status).toBe(200);
    expect(await codeOf(await ask(`d1-${"0".repeat(32)}`, DESKTOP_SECRET))).toBe("desktop_credential");
    expect((await ask("room12345678", DESKTOP_SECRET)).status).toBe(400);
  });

  test("asking for the status claims nothing", async () => {
    const { room, storageMap } = createMockRoom();
    expect((await call(room, "status?role=desktop", { desktop: DESKTOP_SECRET })).status).toBe(200);
    expect(storageMap.size).toBe(0);
  });

  test("revoked mobile clientId persists in DO storage across hibernation and is excluded from peers push", async () => {
    const { connect, send, storageMap } = createMockRoom();
    const desktop = connect("desktop");
    const mobile = connect("mobile");
    mobile.serializeAttachment({
      clientId: "mob-revoked-1",
      name: "iPhone",
      platform: "ios",
      ip: "5G",
      connectedAt: Date.now(),
    });
    await send(desktop, { type: "revoke_peer", clientId: "mob-revoked-1" });
    const saved = storageMap.get("revokedClientIds") as string[] | undefined;
    expect(Array.isArray(saved)).toBe(true);
    expect(saved).toContain("mob-revoked-1");
    const lastDesktopMsg = JSON.parse(desktop.sent[desktop.sent.length - 1] ?? "{}") as {
      type?: string;
      peers?: Array<{ id: string }>;
    };
    expect(lastDesktopMsg.type).toBe("peers");
    expect((lastDesktopMsg.peers ?? []).some((p) => p.id === "mob-revoked-1")).toBe(false);
  });

  test("revoked mobile clientId is rejected with 403 revoked on GET /stoa/v1/status", async () => {
    const { room, connect, send, storageMap } = createMockRoom();
    storageMap.set("tokenHash", await sha256Hex(TOKEN));
    const desktop = connect("desktop");
    await send(desktop, { type: "revoke_peer", clientId: "mob-revoked-http" });

    const byHeader = await room.fetch(
      new Request("https://relay.internal/stoa/v1/status", {
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          "X-Stoa-Client-Id": "mob-revoked-http",
        },
      }),
    );
    expect(byHeader.status).toBe(403);
    expect(await codeOf(byHeader)).toBe("revoked");

    const byQuery = await room.fetch(
      new Request("https://relay.internal/stoa/v1/status?clientId=mob-revoked-http", {
        headers: { Authorization: `Bearer ${TOKEN}` },
      }),
    );
    expect(byQuery.status).toBe(403);
    expect(await codeOf(byQuery)).toBe("revoked");

    const allowed = await room.fetch(
      new Request("https://relay.internal/stoa/v1/status", {
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          "X-Stoa-Client-Id": "mob-clean-1",
        },
      }),
    );
    expect(allowed.status).toBe(200);
  });

  test("rejects desktop admission when desktop secret is empty even if roomId matches empty sha256", async () => {
    const { room } = createMockRoom();
    const emptyShaPrefix = "e3b0c44298fc1c149afbf4c8996fb924";
    const res = await room.fetch(
      new Request("https://relay.internal/stoa/v1/status?role=desktop", {
        headers: {
          Authorization: `Bearer ${TOKEN}`,
          "X-Stoa-Room": `d1-${emptyShaPrefix}`,
        },
      }),
    );
    expect(res.status).toBe(403);
  });

  test("caps concurrent mobile sockets per room and rate-limits mobile message floods", async () => {
    const { room, connect, send, storageMap } = createMockRoom();
    storageMap.set("tokenHash", await sha256Hex(TOKEN));
    connect("desktop");
    const mobileWs = connect("mobile");
    for (let i = 0; i < 80; i++) {
      await send(mobileWs, { type: "noop" });
    }
    await send(mobileWs, { type: "noop" });
    expect(mobileWs.sent.some((s) => s.includes('"rate_limited"'))).toBe(true);
    // Verify socket eviction when exceeding MAX_MOBILE_SOCKETS via WebSocket upgrade requests
    const prevPair = (globalThis as Record<string, unknown>).WebSocketPair;
    const prevResponse = globalThis.Response;
    const opened: Array<{ closed: boolean; closeCode?: number; attachment: unknown }> = [];
    (globalThis as Record<string, unknown>).WebSocketPair = class {
      0: unknown;
      1: unknown;
      constructor() {
        const sock = {
          closed: false,
          closeCode: undefined as number | undefined,
          attachment: null as unknown,
          accept() {},
          send() {},
          close(code?: number) {
            this.closed = true;
            this.closeCode = code;
          },
          serializeAttachment(v: unknown) {
            this.attachment = v;
          },
          deserializeAttachment() {
            return this.attachment;
          },
        };
        opened.push(sock);
        this[0] = sock;
        this[1] = sock;
      }
    };
    const PatchedResponse = class extends prevResponse {
      readonly customStatus?: number;
      constructor(body?: BodyInit | null, init?: ResponseInit) {
        const status = init?.status === 101 ? 200 : init?.status;
        super(body, init ? { ...init, status } : undefined);
        if (init?.status === 101) this.customStatus = 101;
      }
      override get status() {
        return this.customStatus ?? super.status;
      }
    };
    globalThis.Response = PatchedResponse as unknown as typeof Response;
    try {
      for (let i = 0; i < 10; i++) {
        const res = await room.fetch(
          new Request(`https://relay.example.com/stoa/v1/ws?role=mobile&clientId=mob-${i}`, {
            headers: {
              Upgrade: "websocket",
              Authorization: `Bearer ${TOKEN}`,
              "X-Stoa-Room": await ownRoom(),
            },
          }),
        );
        expect(res.status).toBe(101);
      }
      expect(opened.some((s) => s.closeCode === 1008)).toBe(true);
    } finally {
      (globalThis as Record<string, unknown>).WebSocketPair = prevPair;
      globalThis.Response = prevResponse;
    }
  });
});
