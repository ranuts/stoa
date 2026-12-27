import { describe, expect, test } from "nsh/test";
import worker, { StoaRoom, type Env } from "./src/index";

function createMockRoom(extraEnv: Partial<Env> = {}) {
  const storageMap = new Map<string, unknown>();
  const sockets: Array<{ ws: MockWs; tags: string[] }> = [];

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
  }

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
      setAlarm: async (at: number) => {
        storageMap.set("alarm", at);
      },
    },
  } as unknown as DurableObjectState;

  const env: Env = { STOA_ROOM: {} as DurableObjectNamespace, ...extraEnv };
  const room = new StoaRoom(ctx, env);
  return { room, MockWs, sockets, storageMap };
}

const TOKEN = "a".repeat(32);
const DESKTOP_SECRET = "d".repeat(48);

function call(room: StoaRoom, path: string, init: { method?: string; desktop?: string } = {}) {
  return room.fetch(
    new Request(`https://relay.example.com/stoa/v1/${path}`, {
      method: init.method ?? "GET",
      headers: {
        Authorization: `Bearer ${TOKEN}`,
        ...(init.desktop ? { "X-Stoa-Desktop": init.desktop } : {}),
      },
      ...(init.method === "POST" ? { body: "{}" } : {}),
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

  test("stores only encrypted state and rejects oversized pushes", async () => {
    const { room } = createMockRoom();
    const headers = { Authorization: `Bearer ${"a".repeat(32)}`, "Content-Type": "application/json" };
    const push = (body: unknown) =>
      room.fetch(
        new Request("https://relay.example.com/stoa/v1/desktop/push", {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        }),
      );
    const readState = async () => {
      const res = await room.fetch(
        new Request("https://relay.example.com/stoa/v1/status", { headers }),
      );
      return ((await res.json()) as { state: unknown }).state;
    };
    expect((await push({ state: { isGenerating: false } })).status).toBe(200);
    expect(await readState()).toBeNull();
    const envelope = { type: "e2ee", kind: "state", iv: "aXY=", ct: "Y3Q=" };
    await push({ state: envelope });
    expect(await readState()).toEqual(envelope);
    expect((await push({ state: "x".repeat(2 * 1024 * 1024) })).status).toBe(413);
  });

  test("forwards only encrypted commands from phones and only state or frames from the desktop", async () => {
    const { room, MockWs, sockets } = createMockRoom();
    const desktop = new MockWs();
    const mobile = new MockWs();
    sockets.push({ ws: desktop, tags: ["desktop"] }, { ws: mobile, tags: ["mobile"] });
    const send = (from: InstanceType<typeof MockWs>, msg: unknown) =>
      room.webSocketMessage(from as unknown as WebSocket, JSON.stringify(msg));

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
    const { room, MockWs, sockets } = createMockRoom();
    const mobile = new MockWs();
    sockets.push({ ws: mobile, tags: ["mobile"] });
    const send = (from: InstanceType<typeof MockWs>, msg: unknown) =>
      room.webSocketMessage(from as unknown as WebSocket, JSON.stringify(msg));
    await send(mobile, { type: "e2ee", kind: "command", iv: "cmd-1", ct: "b" });
    expect(JSON.parse(mobile.sent[0])).toEqual({ type: "undelivered", id: "cmd-1" });

    const token = "a".repeat(32);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    await room.fetch(
      new Request("https://relay.example.com/stoa/v1/desktop/push", {
        method: "POST",
        headers,
        body: "{}",
      }),
    );
    const desktop = new MockWs();
    sockets.push({ ws: desktop, tags: ["desktop"] });
    await send(desktop, { type: "e2ee", kind: "state", iv: "a", ct: "b", delta: true });
    const res = await room.fetch(new Request("https://relay.example.com/stoa/v1/status", { headers }));
    expect(((await res.json()) as { state: unknown }).state).toBeNull();
  });

  test("tells mobiles when the desktop socket fails", async () => {
    const { room, MockWs, sockets } = createMockRoom();
    const desktop = new MockWs();
    const mobile = new MockWs();
    sockets.push({ ws: desktop, tags: ["desktop"] }, { ws: mobile, tags: ["mobile"] });
    await room.webSocketError(desktop as unknown as WebSocket);
    expect(desktop.closed).toBe(true);
    expect(mobile.sent.some((m) => m.includes('"ok":false'))).toBe(true);
  });

  test("a paired phone cannot act as the desktop, and rooms from before the desktop secret adopt it", async () => {
    const { room } = createMockRoom();
    // A room made by an older desktop, which has no secret yet
    expect((await call(room, "desktop/push", { method: "POST" })).status).toBe(200);
    expect((await call(room, "desktop/push", { method: "POST", desktop: DESKTOP_SECRET })).status).toBe(200);
    const asDesktop = await call(room, "desktop/push", { method: "POST" });
    expect(asDesktop.status).toBe(403);
    expect(await codeOf(asDesktop)).toBe("desktop_credential");
    expect((await call(room, "room/close", { method: "POST" })).status).toBe(403);
    expect((await call(room, "status")).status).toBe(200);
  });

  test("closing a room drops its phones with 4001 and lets nobody back in", async () => {
    const { room, MockWs, sockets } = createMockRoom();
    await call(room, "status?role=desktop", { desktop: DESKTOP_SECRET });
    const phone = new MockWs();
    sockets.push({ ws: phone, tags: ["mobile"] });
    expect((await call(room, "room/close", { method: "POST", desktop: DESKTOP_SECRET })).status).toBe(200);
    expect(phone.closeCode).toBe(4001);
    for (const res of [
      await call(room, "status"),
      await call(room, "status?role=desktop", { desktop: DESKTOP_SECRET }),
      await call(room, "desktop/push", { method: "POST", desktop: DESKTOP_SECRET }),
    ]) {
      expect(res.status).toBe(410);
      expect(await codeOf(res)).toBe("room_closed");
    }
  });

  test("pushes to a phone that fell silent, not to one that still answers", async () => {
    const { room, MockWs, sockets, storageMap } = createMockRoom({
      PUSH_WEBHOOK_URL: "https://push.example.com/hook",
    });
    const pushed: string[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      pushed.push(String(init?.body));
      return new Response("");
    }) as typeof fetch;
    try {
      const desktop = new MockWs();
      const phone = new MockWs();
      sockets.push({ ws: desktop, tags: ["desktop"] }, { ws: phone, tags: ["mobile"] });
      const notify = async () => {
        await room.webSocketMessage(
          desktop as unknown as WebSocket,
          JSON.stringify({ type: "notify", event: "approval" }),
        );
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
      await room.alarm();
      expect(pushed.length).toBe(2);

      await notify();
      phone.pingedAt = Date.now() + 1000;
      await room.alarm();
      expect(pushed.length).toBe(2);

      // An answered question takes no other news with it
      phone.pingedAt = Date.now() - 1000;
      for (const message of [
        { type: "notify", event: "reply" },
        { type: "notify", event: "approval" },
        { type: "notify_cancel" },
      ]) {
        await room.webSocketMessage(desktop as unknown as WebSocket, JSON.stringify(message));
        await new Promise((r) => setTimeout(r, 5));
      }
      await room.alarm();
      expect(pushed.length).toBe(3);
      pushed.pop();

      // Answered on the desktop before the second look: nobody is waiting any more
      phone.pingedAt = Date.now() - 1000;
      await notify();
      await room.webSocketMessage(
        desktop as unknown as WebSocket,
        JSON.stringify({ type: "notify_cancel" }),
      );
      await new Promise((r) => setTimeout(r, 5));
      await room.alarm();
      expect(pushed.length).toBe(2);
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("a room named after the desktop's secret cannot be claimed by a phone, not even first", async () => {
    const { room, storageMap } = createMockRoom();
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(DESKTOP_SECRET));
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
    const env = {
      RELAY_SECRET: "owner-secret-value",
      STOA_ROOM: { idFromName: (n: string) => n, get: () => room } as unknown as DurableObjectNamespace,
    };
    const push = (secret: string) =>
      worker.fetch(
        new Request(`https://relay.example.com/room/d1-${hex.slice(0, 32)}/stoa/v1/desktop/push`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${TOKEN}`,
            "X-Relay-Secret": "owner-secret-value",
            "X-Stoa-Desktop": secret,
            "X-Stoa-Room": "some-other-room",
          },
          body: "{}",
        }),
        env,
      );
    expect(await codeOf(await push("p".repeat(48)))).toBe("desktop_credential");
    expect(storageMap.size).toBe(0);
    expect((await push(DESKTOP_SECRET)).status).toBe(200);
  });

  test("asking for the status claims nothing", async () => {
    const { room, storageMap } = createMockRoom();
    expect((await call(room, "status?role=desktop", { desktop: DESKTOP_SECRET })).status).toBe(200);
    expect(storageMap.size).toBe(0);
  });
});
