/**
 * Stoa Remote Relay (Cloudflare Workers + Durable Objects)
 * Inspired by huacnlee/noop & yetone/alma: zero-cost personal relay so Mobile
 * Stoa can send prompts and approve desktop HITL tools over 5G from anywhere.
 *
 * Protocol mirrors Stoa's local gateway (`/stoa/v1/*`) so `src/remote-client.ts`
 * works identically over LAN Wi-Fi (`http://192.168.x.x:11435`) and 5G Relay
 * (`https://relay.chaxus.com/room/<roomId>`).
 */

export interface Env {
  STOA_ROOM: DurableObjectNamespace;
}

interface QueuedCommand {
  type: "prompt" | "approval" | "abort";
  sessionId?: string;
  text?: string;
  decision?: "allow-once" | "allow-session" | "deny";
  feedback?: string;
  ts: number;
}

async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}

export class StoaRoom {
  private tokenHash: string | null = null;
  private latestState: unknown = null;
  private lastDesktopSeenAt = 0;
  private commands: QueuedCommand[] = [];

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const auth = request.headers.get("Authorization") ?? "";
    if (!auth.startsWith("Bearer ") || auth.length < 24) {
      return json({ error: { message: "Unauthorized" } }, 401);
    }
    const incomingHash = await sha256Hex(auth.slice("Bearer ".length).trim());

    // Path inside DO is `/stoa/v1/...`
    const path = url.pathname;

    // Desktop heartbeat & state push: claims room on first push, returns queued mobile commands
    if (path === "/stoa/v1/desktop/push" && request.method === "POST") {
      if (!this.tokenHash) {
        this.tokenHash = incomingHash;
      } else if (!safeEqual(this.tokenHash, incomingHash)) {
        return json({ error: { message: "Forbidden: token mismatch" } }, 403);
      }
      const body = (await request.json().catch(() => null)) as { state?: unknown } | null;
      if (body && "state" in body) {
        this.latestState = body.state;
      }
      this.lastDesktopSeenAt = Date.now();
      const pending = this.commands.splice(0, this.commands.length);
      return json({ ok: true, commands: pending });
    }

    // All Mobile endpoints require matching room token
    if (!this.tokenHash || !safeEqual(this.tokenHash, incomingHash)) {
      return json({ error: { message: "Unauthorized or desktop offline" } }, 401);
    }

    if (path === "/stoa/v1/status" && request.method === "GET") {
      const online = Date.now() - this.lastDesktopSeenAt < 15_000;
      return json({ ok: online, lanIp: null, state: online ? this.latestState : null });
    }

    if (path === "/stoa/v1/prompt" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        sessionId?: string;
        text?: string;
      };
      const text = String(body.text ?? "").trim();
      if (!text) return json({ error: { message: "text is required" } }, 400);
      this.commands.push({
        type: "prompt",
        sessionId: typeof body.sessionId === "string" ? body.sessionId : undefined,
        text,
        ts: Date.now(),
      });
      if (this.commands.length > 50) this.commands.shift();
      return json({ ok: true, accepted: true }, 202);
    }

    if (path === "/stoa/v1/approval" && request.method === "POST") {
      const body = (await request.json().catch(() => ({}))) as {
        decision?: string;
        feedback?: string;
      };
      if (
        body.decision !== "allow-once" &&
        body.decision !== "allow-session" &&
        body.decision !== "deny"
      ) {
        return json({ error: { message: "invalid decision" } }, 400);
      }
      this.commands.push({
        type: "approval",
        decision: body.decision,
        feedback: typeof body.feedback === "string" ? body.feedback : undefined,
        ts: Date.now(),
      });
      return json({ ok: true });
    }

    if (path === "/stoa/v1/abort" && request.method === "POST") {
      this.commands.push({ type: "abort", ts: Date.now() });
      return json({ ok: true });
    }

    return json({ error: { message: "Not found" } }, 404);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return json({ ok: true, service: "stoa-relay" });
    }

    // Route: /room/<roomId>/stoa/v1/...
    if (!url.pathname.startsWith("/room/")) {
      return json({ error: { message: "Not found" } }, 404);
    }
    const rest = url.pathname.slice("/room/".length);
    const slashIdx = rest.indexOf("/");
    if (slashIdx <= 0) {
      return json({ error: { message: "Invalid room path" } }, 400);
    }
    const roomId = rest.slice(0, slashIdx);
    const subPath = rest.slice(slashIdx);
    if (roomId.length < 8 || roomId.length > 64) {
      return json({ error: { message: "Invalid room ID" } }, 400);
    }

    const id = env.STOA_ROOM.idFromName(roomId);
    const stub = env.STOA_ROOM.get(id);
    const forwardedUrl = new URL(subPath + url.search, url.origin);
    return stub.fetch(new Request(forwardedUrl.toString(), request));
  },
};
