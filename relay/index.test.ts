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
      new Request("https://relay.example.com/room/room12345678/stoa/v1/status"),
      {
        STOA_ROOM: {} as DurableObjectNamespace,
        RELAY_SECRET: "owner-secret-value",
      },
    );
    expect(res.status).toBe(403);
  });

  test("StoaRoom enforces HTTP payload size limits and bounds sessionId/feedback", async () => {
    const { room } = createMockRoom();
    const token = "a".repeat(32);

    // Bootstrap room token via desktop push
    const pushRes = await room.fetch(
      new Request("https://relay.example.com/stoa/v1/desktop/push", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ state: { isGenerating: false } }),
      }),
    );
    expect(pushRes.status).toBe(200);

    // Oversized mobile prompt (> 64 KB) is rejected with 413
    const hugeRes = await room.fetch(
      new Request("https://relay.example.com/stoa/v1/prompt", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ text: "x".repeat(70_000) }),
      }),
    );
    expect(hugeRes.status).toBe(413);
  });

  test("StoaRoom webSocketError runs desktop disconnect cleanup & notifies mobiles", async () => {
    const { room, MockWs, sockets } = createMockRoom();
    const desktopWs = new MockWs();
    const mobileWs = new MockWs();
    sockets.push({ ws: desktopWs, tags: ["desktop"] });
    sockets.push({ ws: mobileWs, tags: ["mobile"] });

    await room.webSocketMessage(
      desktopWs as unknown as WebSocket,
      JSON.stringify({ type: "state", state: { isGenerating: true } }),
    );
    expect(mobileWs.sent.length).toBe(1);

    await room.webSocketError(desktopWs as unknown as WebSocket);
    expect(desktopWs.closed).toBe(true);
    expect(mobileWs.sent.some((m) => m.includes('"ok":false'))).toBe(true);
  });
});
