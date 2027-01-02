/**
 * Stoa Remote Relay (Cloudflare Workers + Durable Objects with WebSocket Hibernation).
 * Inspired by huacnlee/noop & yetone/alma: zero-idle-cost personal relay so Mobile
 * Stoa can reach the desktop over 5G from anywhere.
 *
 * It forwards encrypted envelopes and never holds a key: pairing happens by QR code or link,
 * so token and E2EE key never pass through here. It sees who is connected, when, and how much.
 *
 * - Primary: `/room/<roomId>/stoa/v1/ws?role=desktop|mobile`, credentials in `Sec-WebSocket-Protocol`
 *   (`stoa.v2, auth.<base64url token>, key.<base64url RELAY_SECRET>`) because URLs end up in logs.
 *   The desktop adds `desk.<base64url secret>`. The room is named after that secret and no pairing link
 *   carries it, so a paired phone cannot connect as the desktop.
 *   `"ping"` -> `"pong"` is answered without waking the Durable Object.
 *   A message that is too long is answered with `{type: "too_large", limit}`.
 * - `GET …/stoa/v1/status` for phones, and for either side to learn why its socket was refused:
 *   every refusal carries a `code`.
 * - `POST …/stoa/v1/room/close` from the desktop retires the room for good when pairing is renewed.
 */

import {
  ROOM_ID_PATTERN,
  sha256Hex,
  toE2eeEnvelope,
  WS_PROTOCOL,
  type E2eeEnvelope,
} from "@stoa/core/protocol";

export interface Env {
  STOA_ROOM: DurableObjectNamespace;
  /** Required shared secret (`wrangler secret put RELAY_SECRET`): without it the relay refuses all traffic. */
  RELAY_SECRET?: string;
  /** Optional push webhook (`wrangler secret put PUSH_WEBHOOK_URL`, e.g. Bark / ntfy / Gotify) for alerts when no phone is connected. */
  PUSH_WEBHOOK_URL?: string;
}

const ROOM_ID = ROOM_ID_PATTERN;
/** Set by the Worker, never taken from the client. */
const ROOM_HEADER = "X-Stoa-Room";

type PushEvent = "approval" | "reply";

const pendingPushKey = (event: PushEvent) => `pendingPush:${event}`;

interface PendingPush {
  event: PushEvent;
  at: number;
}

interface PeerAttachment {
  clientId?: string;
  name?: string;
  platform?: string;
  ip?: string;
  connectedAt?: number;
}

type Envelope = E2eeEnvelope & { delta?: true };
const toEnvelope = toE2eeEnvelope;

/** Reads `<prefix>.<base64url>` from the offered WebSocket subprotocols. */
function readProtocolCredential(request: Request, prefix: "auth" | "key" | "desk"): string {
  const offered = (request.headers.get("Sec-WebSocket-Protocol") ?? "").split(",").map((p) => p.trim());
  const item = offered.find((p) => p.startsWith(`${prefix}.`));
  if (!item) return "";
  try {
    const b64 = item.slice(prefix.length + 1).replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(b64.padEnd(Math.ceil(b64.length / 4) * 4, "="));
    return new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)));
  } catch {
    return "";
  }
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function safeEqualSecret(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([sha256Hex(a), sha256Hex(b)]);
  return safeEqual(ha, hb);
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

/** Tells the two ends why they were refused. */
type RefusalCode =
  | "relay_secret"
  | "not_configured"
  | "credentials"
  | "desktop_credential"
  | "revoked"
  | "room_closed";

function refuse(status: number, code: RefusalCode, message: string): Response {
  return json({ error: { code, message } }, status);
}

function extractToken(request: Request): string {
  const auth = request.headers.get("Authorization") ?? "";
  const token = auth.startsWith("Bearer ")
    ? auth.slice("Bearer ".length).trim()
    : readProtocolCredential(request, "auth");
  return token.length >= 16 ? token : "";
}

// An open phone app pings every 30 seconds; a suspended one keeps its socket but falls silent
const PHONE_SILENT_AFTER_MS = 40_000;
const PUSH_RECHECK_MS = 35_000;
// The desktop pings every 30 seconds, so two missed pings and some delay mean that it sleeps or lost its network
const DESKTOP_SILENT_AFTER_MS = 75_000;

// Fits prompts with compressed image attachments, encrypted and base64 encoded
const MAX_MOBILE_PAYLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_DESKTOP_PAYLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
/** Caps concurrent mobile WebSockets per room to prevent O(N) fan-out amplification. */
const MAX_MOBILE_SOCKETS = 8;
const MOBILE_MSG_RATE_WINDOW_MS = 10_000;
const MOBILE_MSG_RATE_LIMIT = 80;

export class StoaRoom {
  private ctx: DurableObjectState;
  private env: Env;
  private tokenHash: string | null = null;
  private latestState: Envelope | null = null;
  private lastDesktopSeenAt = 0;
  private revokedClientIds = new Set<string>();
  private revokedLoaded = false;
  private mobileRates = new WeakMap<WebSocket, { windowStart: number; count: number }>();

  private async ensureRevokedLoaded(): Promise<Set<string>> {
    if (this.revokedLoaded) return this.revokedClientIds;
    this.revokedLoaded = true;
    try {
      const saved = await this.ctx.storage.get<string[]>("revokedClientIds");
      if (Array.isArray(saved)) {
        for (const id of saved) {
          if (typeof id === "string" && id) this.revokedClientIds.add(id);
        }
      }
    } catch {
      // ignore storage errors
    }
    return this.revokedClientIds;
  }

  private async persistRevokedClientIds(): Promise<void> {
    try {
      const list = Array.from(this.revokedClientIds).slice(-256);
      await this.ctx.storage.put("revokedClientIds", list);
    } catch {
      // ignore
    }
  }
  private listMobilePeers(excludeWs?: WebSocket): Array<{
    id: string;
    name: string;
    platform: string;
    transport: "relay";
    ip: string;
    lastSeenAt: number;
  }> {
    const out: Array<{
      id: string;
      name: string;
      platform: string;
      transport: "relay";
      ip: string;
      lastSeenAt: number;
    }> = [];
    const seen = new Set<string>();
    for (const sock of this.ctx.getWebSockets("mobile")) {
      if (excludeWs && sock === excludeWs) continue;
      let att: PeerAttachment | null = null;
      try {
        att = sock.deserializeAttachment() as PeerAttachment | null;
      } catch {
        att = null;
      }
      const id = att?.clientId || "relay-mobile";
      if (this.revokedClientIds.has(id) || seen.has(id)) continue;
      seen.add(id);
      out.push({
        id,
        name: att?.name || "Stoa Mobile",
        platform: att?.platform || "mobile",
        transport: "relay",
        ip: att?.ip || "5G",
        lastSeenAt: att?.connectedAt || Date.now(),
      });
    }
    return out;
  }

  private pushPeersToDesktop(excludeWs?: WebSocket): void {
    const peers = this.listMobilePeers(excludeWs);
    const msg = JSON.stringify({ type: "peers", peers });
    for (const sock of this.ctx.getWebSockets("desktop")) {
      try {
        sock.send(msg);
      } catch {
        // ignore closed desktop socket
      }
    }
  }

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    // Answer keepalive pings at the edge without waking the Durable Object from hibernation
    if (typeof WebSocketRequestResponsePair === "function") {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }
  }

  /** When this side last proved that it is running: it connected, or its ping was answered. */
  private lastSignAt(role: "mobile" | "desktop"): number {
    return this.ctx.getWebSockets(role).reduce((latest, sock) => {
      let connectedAt = 0;
      try {
        connectedAt = (sock.deserializeAttachment() as PeerAttachment | null)?.connectedAt ?? 0;
      } catch {
        // no attachment
      }
      const pingAt = this.ctx.getWebSocketAutoResponseTimestamp(sock)?.getTime() ?? 0;
      return Math.max(latest, connectedAt, pingAt);
    }, 0);
  }

  /**
   * A phone app that is running raises its own notification. One that went silent moments ago still
   * looks alive, so the event is looked at again after the next ping is due.
   */
  private async notifyPhones(event: PushEvent): Promise<void> {
    if (!(this.env.PUSH_WEBHOOK_URL ?? "").trim()) return;
    const now = Date.now();
    if (now - this.lastSignAt("mobile") > PHONE_SILENT_AFTER_MS) {
      await this.sendOfflinePush(event);
      return;
    }
    await this.ctx.storage.put(pendingPushKey(event), { event, at: now } satisfies PendingPush);
    await this.wakeBy(now + PUSH_RECHECK_MS);
  }

  /** The room has one alarm for everything that waits, so an earlier one stays. */
  private async wakeBy(at: number): Promise<void> {
    const planned = await this.ctx.storage.getAlarm();
    if (planned === null || planned > at) await this.ctx.storage.setAlarm(at);
  }

  /** The question was answered, so nobody is waiting any more. */
  private async cancelApprovalPush(): Promise<void> {
    await this.ctx.storage.delete(pendingPushKey("approval"));
  }

  async alarm(): Promise<void> {
    const now = Date.now();
    for (const event of ["approval", "reply"] as const) {
      const pending = await this.ctx.storage.get<PendingPush>(pendingPushKey(event));
      if (!pending) continue;
      if (now < pending.at + PUSH_RECHECK_MS) {
        await this.wakeBy(pending.at + PUSH_RECHECK_MS);
        continue;
      }
      await this.ctx.storage.delete(pendingPushKey(event));
      if (this.lastSignAt("mobile") <= pending.at) await this.sendOfflinePush(event);
    }
    await this.watchDesktop();
  }

  /**
   * A computer that falls asleep keeps its socket and closes nothing, so while a phone is connected the
   * room looks again when the desktop's pings would be overdue, and tells the phones.
   */
  private async watchDesktop(): Promise<void> {
    const desktops = this.ctx.getWebSockets("desktop");
    if (desktops.length === 0 || this.ctx.getWebSockets("mobile").length === 0) return;
    if (this.isDesktopOnline()) {
      await this.wakeBy(this.lastDesktopSignAt() + DESKTOP_SILENT_AFTER_MS + 1000);
      return;
    }
    this.broadcastToMobiles({ type: "status", ok: false, state: null });
    for (const sock of desktops) {
      try {
        // Awake again, it finds this and connects anew
        sock.close(1001, "silent");
      } catch {
        // already closed
      }
    }
  }

  /** The desktop names the event only; what was asked or answered stays encrypted. */
  private async sendOfflinePush(event: PushEvent): Promise<void> {
    const webhookUrl = (this.env.PUSH_WEBHOOK_URL ?? "").trim();
    if (!webhookUrl) return;
    const [title, body] =
      event === "approval"
        ? ["Stoa is waiting for you", "Open Stoa on your phone to answer."]
        : ["Stoa is done", "Open Stoa on your phone to see the result."];
    try {
      const parsed = new URL(webhookUrl);
      const isNtfy = parsed.hostname === "ntfy.sh" || parsed.hostname.endsWith(".ntfy.sh");
      if (isNtfy) {
        await fetch(webhookUrl, {
          method: "POST",
          headers: {
            "Content-Type": "text/plain; charset=utf-8",
            Title: title,
          },
          body,
          signal: AbortSignal.timeout(5000),
        });
      } else {
        await fetch(webhookUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title, body, message: body, source: "stoa-relay", ts: Date.now() }),
          signal: AbortSignal.timeout(5000),
        });
      }
    } catch {
      // non-fatal push webhook failure
    }
  }

  private async getTokenHash(): Promise<string | null> {
    if (this.tokenHash) return this.tokenHash;
    const stored = await this.ctx.storage.get<string>("tokenHash");
    if (stored) this.tokenHash = stored;
    return this.tokenHash;
  }

  private async setTokenHash(hash: string): Promise<void> {
    this.tokenHash = hash;
    await this.ctx.storage.put("tokenHash", hash);
  }

  /** Admits a desktop, or says why not. The first to come with the room's secret sets the phones' token. */
  private async admitDesktop(
    request: Request,
    tokenHash: string,
    isClaiming = true,
  ): Promise<Response | null> {
    const known = await this.getTokenHash();
    if (known && !safeEqual(known, tokenHash)) {
      return refuse(403, "credentials", "Forbidden: token mismatch");
    }
    const secret =
      (request.headers.get("X-Stoa-Desktop") ?? "").trim() || readProtocolCredential(request, "desk");
    const roomId = request.headers.get(ROOM_HEADER) ?? "";
    if (!secret || !safeEqual(roomId, `d1-${(await sha256Hex(secret)).slice(0, 32)}`)) {
      return refuse(403, "desktop_credential", "Forbidden: only the desktop that owns this room may do this");
    }
    if (isClaiming && !known) await this.setTokenHash(tokenHash);
    return null;
  }

  /** Nobody can use this room again: its credentials were replaced. */
  private async retire(): Promise<void> {
    await this.ctx.storage.put("retired", true);
    await this.ctx.storage.delete(pendingPushKey("approval"));
    await this.ctx.storage.delete(pendingPushKey("reply"));
    if (typeof this.ctx.storage.deleteAlarm === "function") {
      await this.ctx.storage.deleteAlarm();
    }
    this.latestState = null;
    this.lastDesktopSeenAt = 0;
    for (const sock of this.ctx.getWebSockets()) {
      try {
        sock.close(4001, "room closed");
      } catch {
        // already closed
      }
    }
  }

  private lastDesktopSignAt(): number {
    return Math.max(this.lastSignAt("desktop"), this.lastDesktopSeenAt);
  }

  private isDesktopOnline(): boolean {
    if (this.ctx.getWebSockets("desktop").length === 0) return false;
    return Date.now() - this.lastDesktopSignAt() <= DESKTOP_SILENT_AFTER_MS;
  }

  private broadcastRawToMobiles(raw: string): void {
    for (const ws of this.ctx.getWebSockets("mobile")) {
      try {
        ws.send(raw);
      } catch {
        // closed socket will be cleaned up by runtime
      }
    }
  }

  private broadcastToMobiles(payload: unknown): void {
    this.broadcastRawToMobiles(JSON.stringify(payload));
  }

  private sendToDesktop(payload: unknown): void {
    const raw = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets("desktop")) {
      try {
        ws.send(raw);
      } catch {
        // ignore dead socket
      }
    }
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    const token = extractToken(request);
    if (!token) {
      return refuse(401, "credentials", "Unauthorized");
    }
    if (await this.ctx.storage.get<boolean>("retired")) {
      return refuse(410, "room_closed", "This room was closed: the desktop renewed its pairing");
    }
    const incomingHash = await sha256Hex(token);
    const currentHash = await this.getTokenHash();
    const isDesktopRole = url.searchParams.get("role") === "desktop";

    // WebSocket Hibernation endpoint: /stoa/v1/ws?role=desktop|mobile
    if (path === "/stoa/v1/ws") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: { message: "Expected WebSocket upgrade" } }, 426);
      }
      const role = isDesktopRole ? "desktop" : "mobile";

      if (role === "desktop") {
        const refusal = await this.admitDesktop(request, incomingHash);
        if (refusal) return refusal;
      } else {
        if (!currentHash || !safeEqual(currentHash, incomingHash)) {
          return refuse(401, "credentials", "Unauthorized or desktop offline");
        }
        const incomingClientId = (url.searchParams.get("clientId") ?? "").trim().slice(0, 64);
        const revoked = await this.ensureRevokedLoaded();
        if (incomingClientId && revoked.has(incomingClientId)) {
          return refuse(403, "revoked", "Device disconnected by desktop");
        }
      }

      const pair = new WebSocketPair();
      const [client, server] = Object.values(pair);
      this.ctx.acceptWebSocket(server, [role]);

      if (role === "desktop") {
        // Close any stale desktop sockets before accepting the new one so commands are never duplicated.
        for (const oldWs of this.ctx.getWebSockets("desktop")) {
          if (oldWs !== server) {
            try {
              oldWs.close(1000, "superseded");
            } catch {
              // ignore
            }
          }
        }
        this.lastDesktopSeenAt = Date.now();
        server.serializeAttachment({ connectedAt: this.lastDesktopSeenAt } satisfies PeerAttachment);
        await this.ensureRevokedLoaded();
        this.pushPeersToDesktop();
      } else {
        const clientId =
          (url.searchParams.get("clientId") ?? "").trim().slice(0, 64) ||
          `relay-${Date.now().toString(36)}`;
        // Close duplicate sockets for the same clientId and enforce MAX_MOBILE_SOCKETS cap (evict oldest)
        const existingMobiles = this.ctx.getWebSockets("mobile").filter((w) => w !== server);
        const keptMobiles: Array<{ ws: WebSocket; connectedAt: number }> = [];
        for (const oldWs of existingMobiles) {
          let att: PeerAttachment = {};
          try {
            att = (oldWs.deserializeAttachment() as PeerAttachment | null) ?? {};
          } catch {
            att = {};
          }
          if (att.clientId && att.clientId === clientId) {
            try {
              oldWs.close(1000, "superseded");
            } catch {
              // ignore
            }
          } else {
            keptMobiles.push({ ws: oldWs, connectedAt: att.connectedAt ?? 0 });
          }
        }
        if (keptMobiles.length >= MAX_MOBILE_SOCKETS) {
          keptMobiles.sort((a, b) => a.connectedAt - b.connectedAt);
          const toEvict = keptMobiles.slice(0, keptMobiles.length - MAX_MOBILE_SOCKETS + 1);
          for (const item of toEvict) {
            try {
              item.ws.close(1008, "too_many_connections");
            } catch {
              // ignore
            }
          }
        }
        const name =
          (url.searchParams.get("deviceName") ?? "").trim().slice(0, 48) || "Stoa Mobile";
        const platform =
          (url.searchParams.get("platform") ?? "").trim().slice(0, 24) || "mobile";
        const ip = (request.headers.get("CF-Connecting-IP") ?? "5G").slice(0, 48);
        try {
          server.serializeAttachment({
            clientId,
            name,
            platform,
            ip,
            connectedAt: Date.now(),
          });
        } catch {
          // ignore if attachment serialization unavailable in test mock
        }
        // The kept snapshot shows something at once, but misses everything sent as a delta since,
        // so the desktop is always asked for a fresh one.
        const online = this.isDesktopOnline();
        const state = online ? this.latestState : null;
        try {
          server.send(JSON.stringify({ type: "status", ok: online, state }));
        } catch {
          // ignore
        }
        if (online) this.sendToDesktop({ type: "request_state" });
        this.pushPeersToDesktop();
      }
      await this.watchDesktop();

      return new Response(null, {
        status: 101,
        webSocket: client,
        headers: { "Sec-WebSocket-Protocol": WS_PROTOCOL },
      });
    }

    if (path === "/stoa/v1/room/close" && request.method === "POST") {
      const refusal = await this.admitDesktop(request, incomingHash);
      if (refusal) return refusal;
      await this.retire();
      return json({ ok: true });
    }

    // Tells a desktop why its socket was refused
    if (path === "/stoa/v1/status" && request.method === "GET" && isDesktopRole) {
      return (await this.admitDesktop(request, incomingHash, false)) ?? json({ ok: true });
    }

    // All Mobile HTTP endpoints require matching room token
    if (!currentHash || !safeEqual(currentHash, incomingHash)) {
      return refuse(401, "credentials", "Unauthorized or desktop offline");
    }

    if (path === "/stoa/v1/status" && request.method === "GET") {
      await this.ensureRevokedLoaded();
      const clientId = (
        request.headers.get("X-Stoa-Client-Id") ??
        url.searchParams.get("clientId") ??
        ""
      )
        .trim()
        .slice(0, 64);
      if (clientId && this.revokedClientIds.has(clientId)) {
        return refuse(403, "revoked", "Device disconnected by desktop");
      }
      const online = this.isDesktopOnline();
      const state = online ? this.latestState : null;
      return json({ ok: online, lanIp: null, state });
    }

    return json({ error: { message: "Not found" } }, 404);
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    if (typeof message !== "string") return;
    if (message === "ping") {
      try {
        ws.send("pong");
      } catch {
        // ignore
      }
      return;
    }

    const tags = this.ctx.getTags(ws);
    const isDesktop = tags.includes("desktop");
    if (!isDesktop) {
      const now = Date.now();
      const rate = this.mobileRates.get(ws);
      if (!rate || now - rate.windowStart >= MOBILE_MSG_RATE_WINDOW_MS) {
        this.mobileRates.set(ws, { windowStart: now, count: 1 });
      } else {
        rate.count += 1;
        if (rate.count > MOBILE_MSG_RATE_LIMIT) {
          try {
            ws.send(JSON.stringify({ type: "rate_limited" }));
          } catch {
            // ignore
          }
          return;
        }
      }
    }
    const maxChars = isDesktop ? MAX_DESKTOP_PAYLOAD_BYTES : MAX_MOBILE_PAYLOAD_BYTES;
    if (message.length > maxChars) {
      // Dropped in silence, the sender would go on as if it had arrived
      try {
        ws.send(JSON.stringify({ type: "too_large", limit: maxChars }));
      } catch {
        // the socket closed meanwhile
      }
      return;
    }

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(message) as Record<string, unknown>;
    } catch {
      return;
    }

    if (isDesktop) {
      this.lastDesktopSeenAt = Date.now();
      const envelope = toEnvelope(parsed);
      if (envelope?.kind === "state") {
        // A delta lacks the thread list, so it must not replace the full state kept for new phones
        if (!envelope.delta) this.latestState = envelope;
        this.broadcastToMobiles({ type: "status", ok: true, state: envelope });
      } else if (envelope?.kind === "screen_frame" || envelope?.kind === "ack") {
        // Forward validated raw envelope string directly when no extra keys need stripping, avoiding 200KB-2MB re-stringify
        if (Object.keys(parsed).length === Object.keys(envelope).length) {
          this.broadcastRawToMobiles(message);
        } else {
          this.broadcastToMobiles(envelope);
        }
      } else if (parsed.type === "notify" && (parsed.event === "approval" || parsed.event === "reply")) {
        this.ctx.waitUntil(this.notifyPhones(parsed.event));
      } else if (parsed.type === "notify_cancel") {
        this.ctx.waitUntil(this.cancelApprovalPush());
      } else if (parsed.type === "revoke_peer" && typeof parsed.clientId === "string" && parsed.clientId) {
        const targetId = parsed.clientId.slice(0, 64);
        await this.ensureRevokedLoaded();
        this.revokedClientIds.add(targetId);
        this.ctx.waitUntil(this.persistRevokedClientIds());
        for (const sock of this.ctx.getWebSockets("mobile")) {
          let att: { clientId?: string } | null = null;
          try {
            att = sock.deserializeAttachment() as { clientId?: string } | null;
          } catch {
            att = null;
          }
          if (att?.clientId === targetId) {
            try {
              sock.close(4003, "revoked");
            } catch {
              // ignore
            }
          }
        }
        this.pushPeersToDesktop();
      }
      return;
    }

    // Phones may only send commands, and only encrypted ones
    const envelope = toEnvelope(parsed);
    if (envelope?.kind !== "command") return;
    if (this.isDesktopOnline()) {
      this.sendToDesktop(envelope);
      return;
    }
    try {
      ws.send(JSON.stringify({ type: "undelivered", id: envelope.iv }));
    } catch {
      // the phone gives up waiting by itself
    }
  }

  private async handleSocketDisconnect(ws: WebSocket): Promise<void> {
    const tags = this.ctx.getTags(ws);
    if (
      tags.includes("desktop") &&
      this.ctx.getWebSockets("desktop").filter((s) => s !== ws).length === 0
    ) {
      this.lastDesktopSeenAt = 0;
      this.latestState = null;
      this.broadcastToMobiles({ type: "status", ok: false, state: null });
    } else if (tags.includes("mobile")) {
      if (this.ctx.getWebSockets("mobile").filter((s) => s !== ws).length === 0) {
        // Lets the desktop stop its screen capture when the last viewer is gone
        this.sendToDesktop({ type: "no_viewers" });
      }
      await this.ensureRevokedLoaded();
      this.pushPeersToDesktop(ws);
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    await this.handleSocketDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.handleSocketDisconnect(ws);
    try {
      ws.close(1011, "error");
    } catch {
      // ignore
    }
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const relaySecret = (env.RELAY_SECRET ?? "").trim();
    if (url.pathname === "/health") {
      return json({
        ok: true,
        service: "stoa-relay",
        transport: "ws-hibernation+http",
        authRequired: true,
        configured: Boolean(relaySecret),
      });
    }

    // Owner-only gate at the Worker edge (blocks unauthorized traffic before touching any DO)
    if (!relaySecret) {
      return refuse(
        503,
        "not_configured",
        "Relay is not configured: run `wrangler secret put RELAY_SECRET`",
      );
    }
    const provided =
      (request.headers.get("X-Relay-Secret") ?? "").trim() || readProtocolCredential(request, "key");
    if (!provided || !(await safeEqualSecret(provided, relaySecret))) {
      return refuse(403, "relay_secret", "Forbidden: invalid relay secret");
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
    if (!ROOM_ID.test(roomId)) {
      return json({ error: { message: "Invalid room ID" } }, 400);
    }
    if (!subPath.startsWith("/stoa/v1/")) {
      return json({ error: { message: "Forbidden room subpath" } }, 403);
    }

    const id = env.STOA_ROOM.idFromName(roomId);
    const stub = env.STOA_ROOM.get(id);
    const forwardedUrl = new URL(subPath + url.search, url.origin);
    const forwarded = new Request(forwardedUrl.toString(), request);
    forwarded.headers.set(ROOM_HEADER, roomId);
    return stub.fetch(forwarded);
  },
};
