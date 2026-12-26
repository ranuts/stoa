import { describe, expect, test } from "nsh/test";
import worker, { StoaRoom, type Env } from "./src/index";

function createMockRoom() {
  const storageMap = new Map<string, unknown>();
  const sockets: Array<{ ws: MockWs; tags: string[] }> = [];

  class MockWs {
    sent: string[] = [];
    closed = false;
    attachment: unknown = null;
    send(msg: string) {
      this.sent.push(msg);
    }
    close() {
      this.closed = true;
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
    waitUntil: (p: Promise<unknown>) => {
      void p.catch(() => {});
    },
    storage: {
      get: async <T>(k: string) => storageMap.get(k) as T | undefined,
      put: async (k: string, v: unknown) => {
        storageMap.set(k, v);
      },
    },
  } as unknown as DurableObjectState;

  const env = { STOA_ROOM: {} as DurableObjectNamespace } satisfies Env;
  const room = new StoaRoom(ctx, env);
  return { room, MockWs, sockets };
}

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
});
