/**
 * Stoa Remote Relay (Cloudflare Workers + Durable Objects with WebSocket Hibernation)
 * Inspired by huacnlee/noop & yetone/alma: zero-idle-cost personal relay so Mobile
 * Stoa can send prompts and approve desktop HITL tools over 5G from anywhere.
 *
 * Transport:
 * - Primary: WebSocket Hibernation (`/room/<roomId>/stoa/v1/ws?role=desktop|mobile&token=...`)
 *   - Idle connections hibernate on Cloudflare edge (0 polling requests, 0 GB-s billed).
 *   - `"ping"` -> `"pong"` auto-responded without waking the Durable Object.
 * - Fallback: HTTP endpoints (`/room/<roomId>/stoa/v1/*`) mirror Stoa's LAN gateway 1-to-1.
 */

export interface Env {
  STOA_ROOM: DurableObjectNamespace;
  /** Optional shared secret (`wrangler secret put RELAY_SECRET`) to lock this relay to its owner. */
  RELAY_SECRET?: string;
  /** Optional push webhook (`wrangler secret put PUSH_WEBHOOK_URL`, e.g. Bark / ntfy / Gotify / APNs-FCM proxy) for offline mobile alerts when no mobile WebSocket is connected. */
  PUSH_WEBHOOK_URL?: string;
}

interface QueuedCommand {
  type: "prompt" | "approval" | "abort" | "screen_control" | "screen_input";
  sessionId?: string;
  text?: string;
  decision?: "allow-once" | "allow-session" | "deny";
  feedback?: string;
  action?: string;
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  key?: string;
  modifiers?: string[];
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
    },
  });
}

function extractToken(request: Request, url: URL): string {
  const auth = request.headers.get("Authorization") ?? "";
  if (auth.startsWith("Bearer ")) {
    const t = auth.slice("Bearer ".length).trim();
    if (t.length >= 16) return t;
  }
  const q = (url.searchParams.get("token") ?? "").trim();
  if (q.length >= 16) return q;
  return "";
}

interface DesktopAttachment {
  lastWasGenerating?: boolean;
  lastApprovalKey?: string;
  lastSeenAt?: number;
}

const MAX_MOBILE_PAYLOAD_BYTES = 64 * 1024; // 64 KB
const MAX_DESKTOP_PAYLOAD_BYTES = 2 * 1024 * 1024; // 2 MB
const MAX_SCREEN_FRAME_CHARS = 1_500_000;

async function readBoundedJson<T>(request: Request, maxBytes: number): Promise<T | null> {
  const cl = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(cl) && cl > maxBytes) return null;
  const text = await request.text();
  if (text.length > maxBytes) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

export class StoaRoom {
  private ctx: DurableObjectState;
  private env: Env;
  private tokenHash: string | null = null;
  private latestState: unknown = null;
  private lastDesktopSeenAt = 0;
  private lastWasGenerating = false;
  private lastApprovalKey = "";
  private pushMetaHydrated = false;
  private revokedClientIds = new Set<string>();
  private pairRecord: {
    roomId: string;
    token: string;
    name: string;
    e2eeKey: string;
    expiresAt: number;
  } | null = null;
  private pairClaimAttempts = new Map<string, number[]>();

  private listMobilePeers(): Array<{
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
      let att: {
        clientId?: string;
        name?: string;
        platform?: string;
        ip?: string;
        connectedAt?: number;
      } | null = null;
      try {
        att = sock.deserializeAttachment() as typeof att;
      } catch {
        att = null;
      }
      const id = att?.clientId || "relay-mobile";
      if (seen.has(id)) continue;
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

  private pushPeersToDesktop(): void {
    const peers = this.listMobilePeers();
    const msg = JSON.stringify({ type: "peers", peers });
    for (const sock of this.ctx.getWebSockets("desktop")) {
      try {
        sock.send(msg);
      } catch {
        // ignore closed desktop socket
      }
    }
  }
  private commands: QueuedCommand[] = [];

  constructor(ctx: DurableObjectState, env: Env) {
    this.ctx = ctx;
    this.env = env;
    // Answer keepalive pings at the edge without waking the Durable Object from hibernation
    if (typeof WebSocketRequestResponsePair === "function") {
      this.ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
    }
  }

  private hydratePushMetaFromSockets(): void {
    if (this.pushMetaHydrated) return;
    this.pushMetaHydrated = true;
    for (const ws of this.ctx.getWebSockets("desktop")) {
      try {
        const meta = ws.deserializeAttachment() as DesktopAttachment | null;
        if (meta && typeof meta === "object") {
          if (typeof meta.lastWasGenerating === "boolean") {
            this.lastWasGenerating = meta.lastWasGenerating;
          }
          if (typeof meta.lastApprovalKey === "string") {
            this.lastApprovalKey = meta.lastApprovalKey;
          }
          if (typeof meta.lastSeenAt === "number" && meta.lastSeenAt > this.lastDesktopSeenAt) {
            this.lastDesktopSeenAt = meta.lastSeenAt;
          }
          break;
        }
      } catch {
        // ignore sockets without serialized attachment
      }
    }
  }

  private persistPushMetaToDesktopSockets(): void {
    const meta: DesktopAttachment = {
      lastWasGenerating: this.lastWasGenerating,
      lastApprovalKey: this.lastApprovalKey,
      lastSeenAt: this.lastDesktopSeenAt,
    };
    for (const ws of this.ctx.getWebSockets("desktop")) {
      try {
        ws.serializeAttachment(meta);
      } catch {
        // ignore closed sockets
      }
    }
  }

  private requestDesktopStateSync(): void {
    const raw = JSON.stringify({ type: "request_state" });
    for (const ws of this.ctx.getWebSockets("desktop")) {
      try {
        ws.send(raw);
      } catch {
        // ignore dead socket
      }
    }
  }

  private async maybeSendOfflinePush(state: unknown): Promise<void> {
    if (!state || typeof state !== "object") return;
    this.hydratePushMetaFromSockets();
    const st = state as {
      isGenerating?: boolean;
      pendingApproval?: { toolName?: string; summary?: string } | null;
      modelName?: string;
    };
    const prevGenerating = this.lastWasGenerating;
    const prevApprovalKey = this.lastApprovalKey;
    this.lastWasGenerating = Boolean(st.isGenerating);
    const approvalKey = st.pendingApproval
      ? `${st.pendingApproval.toolName ?? ""}:${st.pendingApproval.summary ?? ""}`
      : "";
    const isNewApproval = Boolean(approvalKey && approvalKey !== prevApprovalKey);
    this.lastApprovalKey = approvalKey;
    if (this.lastWasGenerating !== prevGenerating || this.lastApprovalKey !== prevApprovalKey) {
      this.persistPushMetaToDesktopSockets();
    }

    const webhookUrl = (this.env.PUSH_WEBHOOK_URL ?? "").trim();
    if (!webhookUrl) return;

    // Only dispatch external push when mobile app has no live WebSocket (e.g. killed / locked)
    if (this.ctx.getWebSockets("mobile").length > 0) return;

    let title = "";
    let body = "";
    if (isNewApproval && st.pendingApproval) {
      title = `Stoa Approval Needed: ${st.pendingApproval.toolName ?? "Tool"}`;
      body = st.pendingApproval.summary ?? "Open Stoa Mobile to approve or deny.";
    } else if (prevGenerating && !st.isGenerating) {
      title = "Stoa Reply Ready";
      body = st.modelName ? `Completed on ${st.modelName}` : "Your desktop finished generating.";
    } else {
      return;
    }

    try {
      await fetch(webhookUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title, body, source: "stoa-relay", ts: Date.now() }),
        signal: AbortSignal.timeout(5000),
      });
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

  private getLatestState(): unknown {
    return this.latestState;
  }

  private isDesktopOnline(): boolean {
    if (this.ctx.getWebSockets("desktop").length > 0) return true;
    return Date.now() - this.lastDesktopSeenAt < 15_000;
  }

  private broadcastToMobiles(payload: unknown): void {
    const raw = JSON.stringify(payload);
    for (const ws of this.ctx.getWebSockets("mobile")) {
      try {
        ws.send(raw);
      } catch {
        // closed socket will be cleaned up by runtime
      }
    }
  }

  private dispatchCommandToDesktop(cmd: QueuedCommand): boolean {
    const desktops = this.ctx.getWebSockets("desktop");
    if (desktops.length > 0) {
      const raw = JSON.stringify({ type: "command", command: cmd });
      let delivered = false;
      for (const ws of desktops) {
        try {
          ws.send(raw);
          delivered = true;
        } catch {
          // ignore dead socket
        }
      }
      if (delivered) return true;
    }
    this.commands.push(cmd);
    if (this.commands.length > 50) this.commands.shift();
    return false;
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    // Ephemeral 6-digit cross-network pairing directory (10-minute TTL, RAM-only)
    if (path === "/__pair/register" && request.method === "POST") {
      const body = await readBoundedJson<{
        roomId?: string;
        token?: string;
        name?: string;
        e2eeKey?: string;
      }>(request, 8192);
      if (!body || !body.roomId || !body.token) {
        return json({ error: { message: "Invalid pairing payload" } }, 400);
      }
      if (!/^[a-zA-Z0-9_-]{8,64}$/.test(body.roomId) || body.token.length < 16) {
        return json({ error: { message: "Invalid roomId or token" } }, 400);
      }
      this.pairRecord = {
        roomId: body.roomId,
        token: body.token.slice(0, 128),
        name: String(body.name ?? "Desktop").trim().slice(0, 64) || "Desktop",
        e2eeKey: String(body.e2eeKey ?? "").trim().slice(0, 128),
        expiresAt: Date.now() + 10 * 60_000,
      };
      return json({ ok: true, expiresInSec: 600 });
    }

    // Dedicated per-IP rate-limit bucket for 6-digit pairing brute-force protection
    if (path === "/__pair/rl" && request.method === "POST") {
      const ip = (request.headers.get("CF-Connecting-IP") ?? "unknown").slice(0, 48);
      const now = Date.now();
      const bucket = (this.pairClaimAttempts.get(ip) ?? []).filter((ts) => now - ts < 60_000);
      if (bucket.length >= 6) {
        return json({ error: { message: "Too many pairing attempts. Wait 1 minute." } }, 429);
      }
      bucket.push(now);
      this.pairClaimAttempts.set(ip, bucket);
      return json({ ok: true });
    }

    if (path === "/__pair/claim" && request.method === "POST") {
      const ip = (request.headers.get("CF-Connecting-IP") ?? "unknown").slice(0, 48);
      const now = Date.now();
      const bucket = (this.pairClaimAttempts.get(ip) ?? []).filter((ts) => now - ts < 60_000);
      if (bucket.length >= 6) {
        return json({ error: { message: "Too many pairing attempts. Wait 1 minute." } }, 429);
      }
      if (!this.pairRecord || now > this.pairRecord.expiresAt) {
        this.pairRecord = null;
        bucket.push(now);
        this.pairClaimAttempts.set(ip, bucket);
        return json({ error: { message: "Pairing code expired or not found" } }, 404);
      }
      this.pairClaimAttempts.delete(ip);
      // Single-use pairing code: consume immediately so it cannot be re-claimed
      const claimed = this.pairRecord;
      this.pairRecord = null;
      return json({
        ok: true,
        roomId: claimed.roomId,
        token: claimed.token,
        name: claimed.name,
        e2eeKey: claimed.e2eeKey,
      });
    }

    const token = extractToken(request, url);
    if (!token) {
      return json({ error: { message: "Unauthorized" } }, 401);
    }
    const incomingHash = await sha256Hex(token);
    const currentHash = await this.getTokenHash();

    // WebSocket Hibernation endpoint: /stoa/v1/ws?role=desktop|mobile&token=...
    if (path === "/stoa/v1/ws") {
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return json({ error: { message: "Expected WebSocket upgrade" } }, 426);
      }
      const role = url.searchParams.get("role") === "desktop" ? "desktop" : "mobile";

      if (role === "desktop") {
        if (!currentHash) {
          await this.setTokenHash(incomingHash);
        } else if (!safeEqual(currentHash, incomingHash)) {
          return json({ error: { message: "Forbidden: token mismatch" } }, 403);
        }
      } else {
        if (!currentHash || !safeEqual(currentHash, incomingHash)) {
          return json({ error: { message: "Unauthorized or desktop offline" } }, 401);
        }
        const incomingClientId = (url.searchParams.get("clientId") ?? "").trim().slice(0, 64);
        if (incomingClientId && this.revokedClientIds.has(incomingClientId)) {
          return json({ error: { message: "Device disconnected by desktop" } }, 403);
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
        // Flush any queued mobile commands immediately upon desktop reconnect
        if (this.commands.length > 0) {
          const pending = this.commands.splice(0, this.commands.length);
          for (const cmd of pending) {
            try {
              server.send(JSON.stringify({ type: "command", command: cmd }));
            } catch {
              // ignore
            }
          }
        }
        this.pushPeersToDesktop();
      } else {
        const clientId =
          (url.searchParams.get("clientId") ?? "").trim().slice(0, 64) ||
          `relay-${Date.now().toString(36)}`;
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
        // Send immediate snapshot to newly connected mobile client; if DO woke from
        // hibernation with empty RAM state, ask desktop WS to push a fresh snapshot immediately.
        const online = this.isDesktopOnline();
        const state = online ? this.getLatestState() : null;
        try {
          server.send(JSON.stringify({ type: "status", ok: online, state }));
        } catch {
          // ignore
        }
        if (online && !state) {
          this.requestDesktopStateSync();
        }
        this.pushPeersToDesktop();
      }

      return new Response(null, { status: 101, webSocket: client });
    }

    // HTTP Desktop heartbeat & state push (legacy/fallback)
    if (path === "/stoa/v1/desktop/push" && request.method === "POST") {
      if (!currentHash) {
        await this.setTokenHash(incomingHash);
      } else if (!safeEqual(currentHash, incomingHash)) {
        return json({ error: { message: "Forbidden: token mismatch" } }, 403);
      }
      const body = await readBoundedJson<{ state?: unknown }>(request, MAX_DESKTOP_PAYLOAD_BYTES);
      if (body === null) {
        return json({ error: { message: "Payload too large or invalid JSON" } }, 413);
      }
      if (body && "state" in body) {
        this.latestState = body.state;
        this.broadcastToMobiles({ type: "status", ok: true, state: body.state });
        this.ctx.waitUntil(this.maybeSendOfflinePush(body.state));
      }
      this.lastDesktopSeenAt = Date.now();
      const pending = this.commands.splice(0, this.commands.length);
      return json({ ok: true, commands: pending });
    }

    // All Mobile HTTP endpoints require matching room token
    if (!currentHash || !safeEqual(currentHash, incomingHash)) {
      return json({ error: { message: "Unauthorized or desktop offline" } }, 401);
    }

    if (path === "/stoa/v1/status" && request.method === "GET") {
      const online = this.isDesktopOnline();
      const state = online ? this.getLatestState() : null;
      return json({ ok: online, lanIp: null, state });
    }

    if (path === "/stoa/v1/prompt" && request.method === "POST") {
      const body = await readBoundedJson<{
        sessionId?: string;
        text?: string;
      }>(request, MAX_MOBILE_PAYLOAD_BYTES);
      if (!body) return json({ error: { message: "Payload too large or invalid JSON" } }, 413);
      const text = String(body.text ?? "").trim().slice(0, 32000);
      if (!text) return json({ error: { message: "text is required" } }, 400);
      this.dispatchCommandToDesktop({
        type: "prompt",
        sessionId: typeof body.sessionId === "string" ? body.sessionId.slice(0, 128) : undefined,
        text,
        ts: Date.now(),
      });
      return json({ ok: true, accepted: true }, 202);
    }

    if (path === "/stoa/v1/approval" && request.method === "POST") {
      const body = await readBoundedJson<{
        decision?: string;
        feedback?: string;
      }>(request, MAX_MOBILE_PAYLOAD_BYTES);
      if (!body) return json({ error: { message: "Payload too large or invalid JSON" } }, 413);
      if (
        body.decision !== "allow-once" &&
        body.decision !== "allow-session" &&
        body.decision !== "deny"
      ) {
        return json({ error: { message: "invalid decision" } }, 400);
      }
      this.dispatchCommandToDesktop({
        type: "approval",
        decision: body.decision,
        feedback: typeof body.feedback === "string" ? body.feedback.slice(0, 2000) : undefined,
        ts: Date.now(),
      });
      return json({ ok: true });
    }

    if (path === "/stoa/v1/abort" && request.method === "POST") {
      this.dispatchCommandToDesktop({ type: "abort", ts: Date.now() });
      return json({ ok: true });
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
    const maxChars = isDesktop ? MAX_DESKTOP_PAYLOAD_BYTES : MAX_MOBILE_PAYLOAD_BYTES;
    if (message.length > maxChars) return;

    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(message) as Record<string, unknown>;
    } catch {
      return;
    }

    if (isDesktop) {
      this.lastDesktopSeenAt = Date.now();
      if (parsed.type === "e2ee" && typeof parsed.iv === "string" && typeof parsed.ct === "string") {
        // Blind E2EE ciphertext passthrough — Relay never sees plaintext
        const kind = parsed.kind === "screen_frame" ? "screen_frame" : "state";
        const isDelta = parsed.delta === true;
        const envPayload = {
          type: "e2ee",
          iv: parsed.iv,
          ct: parsed.ct,
          kind,
          ...(isDelta ? { delta: true } : {}),
        };
        if (kind === "state") {
          // Never overwrite full latestState (which holds sessions) with a streaming delta!
          if (!isDelta || !this.latestState) {
            this.latestState = envPayload;
          }
          this.broadcastToMobiles({ type: "status", ok: true, state: envPayload });
        } else {
          this.broadcastToMobiles(envPayload);
        }
        return;
      }
      if (parsed.type === "state" && "state" in parsed) {
        this.latestState = parsed.state;
        this.broadcastToMobiles({ type: "status", ok: true, state: parsed.state });
        this.ctx.waitUntil(this.maybeSendOfflinePush(parsed.state));
      } else if (parsed.type === "screen_frame") {
        // Ephemeral screen frame: zero storage writes, pure real-time passthrough to mobiles
        const dataUrl =
          typeof parsed.dataUrl === "string" && parsed.dataUrl.length <= MAX_SCREEN_FRAME_CHARS
            ? parsed.dataUrl
            : "";
        this.broadcastToMobiles({
          type: "screen_frame",
          dataUrl,
          width: typeof parsed.width === "number" ? parsed.width : 0,
          height: typeof parsed.height === "number" ? parsed.height : 0,
          error: typeof parsed.error === "string" ? parsed.error.slice(0, 300) : undefined,
          ts: typeof parsed.ts === "number" ? parsed.ts : Date.now(),
        });
      } else if (parsed.type === "revoke_peer" && typeof parsed.clientId === "string" && parsed.clientId) {
        const targetId = parsed.clientId.slice(0, 64);
        this.revokedClientIds.add(targetId);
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

    // Mobile -> Desktop command forwarding (blind E2EE envelope OR legacy plaintext)
    if (parsed.type === "e2ee" && typeof parsed.iv === "string" && typeof parsed.ct === "string") {
      const msg = JSON.stringify({ type: "e2ee", iv: parsed.iv, ct: parsed.ct });
      for (const sock of this.ctx.getWebSockets("desktop")) {
        try {
          sock.send(msg);
        } catch {
          // ignore
        }
      }
      return;
    }
    if (parsed.type === "prompt") {
      const text = String(parsed.text ?? "").trim().slice(0, 32000);
      if (!text) return;
      this.dispatchCommandToDesktop({
        type: "prompt",
        sessionId: typeof parsed.sessionId === "string" ? parsed.sessionId.slice(0, 128) : undefined,
        text,
        ts: Date.now(),
      });
    } else if (parsed.type === "approval") {
      const decision = parsed.decision;
      if (decision !== "allow-once" && decision !== "allow-session" && decision !== "deny") return;
      this.dispatchCommandToDesktop({
        type: "approval",
        decision,
        feedback: typeof parsed.feedback === "string" ? parsed.feedback.slice(0, 2000) : undefined,
        ts: Date.now(),
      });
    } else if (parsed.type === "abort") {
      this.dispatchCommandToDesktop({ type: "abort", ts: Date.now() });
    } else if (parsed.type === "screen_control") {
      const action = String(parsed.action ?? "");
      if (action !== "start" && action !== "stop" && action !== "snapshot") return;
      this.dispatchCommandToDesktop({ type: "screen_control", action, ts: Date.now() });
    } else if (parsed.type === "screen_input") {
      const action = String(parsed.action ?? "");
      if (
        action !== "click" &&
        action !== "double_click" &&
        action !== "right_click" &&
        action !== "scroll" &&
        action !== "type" &&
        action !== "key"
      ) {
        return;
      }
      this.dispatchCommandToDesktop({
        type: "screen_input",
        action,
        x: typeof parsed.x === "number" ? parsed.x : undefined,
        y: typeof parsed.y === "number" ? parsed.y : undefined,
        dx: typeof parsed.dx === "number" ? parsed.dx : undefined,
        dy: typeof parsed.dy === "number" ? parsed.dy : undefined,
        text: typeof parsed.text === "string" ? parsed.text.slice(0, 2000) : undefined,
        key: typeof parsed.key === "string" ? parsed.key.slice(0, 32) : undefined,
        modifiers: Array.isArray(parsed.modifiers)
          ? parsed.modifiers.filter((m): m is string => typeof m === "string").slice(0, 4)
          : undefined,
        ts: Date.now(),
      });
    }
  }

  private handleSocketDisconnect(ws: WebSocket): void {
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
        // Stop desktop screen capture automatically when last mobile viewer disconnects
        this.dispatchCommandToDesktop({ type: "screen_control", action: "stop", ts: Date.now() });
      }
      this.pushPeersToDesktop();
    }
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    this.handleSocketDisconnect(ws);
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    this.handleSocketDisconnect(ws);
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
    if (url.pathname === "/health") {
      return json({
        ok: true,
        service: "stoa-relay",
        transport: "ws-hibernation+http",
        authRequired: Boolean(env.RELAY_SECRET),
      });
    }

    // Optional owner-only gate at Worker edge (blocks unauthorized traffic before touching any DO)
    if (env.RELAY_SECRET) {
      const provided =
        (request.headers.get("X-Relay-Secret") ?? "").trim() ||
        (url.searchParams.get("key") ?? "").trim();
      if (!provided || !(await safeEqualSecret(provided, env.RELAY_SECRET))) {
        return json({ error: { message: "Forbidden: invalid relay secret" } }, 403);
      }
    }

    // Ephemeral 6-digit cross-network pairing routes: /pair/register & /pair/claim
    if (url.pathname === "/pair/register" && request.method === "POST") {
      const body = await readBoundedJson<{
        code?: string;
        roomId?: string;
        token?: string;
        name?: string;
        e2eeKey?: string;
      }>(request, 8192);
      const code = String(body?.code ?? "").replace(/\D/g, "").slice(0, 6);
      if (!body || code.length !== 6) {
        return json({ error: { message: "Expected 6-digit pairing code" } }, 400);
      }
      const stub = env.STOA_ROOM.get(env.STOA_ROOM.idFromName(`pair-${code}`));
      return stub.fetch(
        new Request(new URL("/__pair/register", url.origin).toString(), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            roomId: body.roomId,
            token: body.token,
            name: body.name,
            e2eeKey: body.e2eeKey,
          }),
        }),
      );
    }

    if (url.pathname === "/pair/claim" && request.method === "POST") {
      const clientIp = (request.headers.get("CF-Connecting-IP") ?? "unknown").slice(0, 48);
      const rlStub = env.STOA_ROOM.get(env.STOA_ROOM.idFromName(`rl-ip-${clientIp}`));
      const rlRes = await rlStub.fetch(
        new Request(new URL("/__pair/rl", url.origin).toString(), {
          method: "POST",
          headers: { "CF-Connecting-IP": clientIp },
        }),
      );
      if (!rlRes.ok) return rlRes;
      const body = await readBoundedJson<{ code?: string }>(request, 1024);
      const code = String(body?.code ?? "").replace(/\D/g, "").slice(0, 6);
      if (code.length !== 6) {
        return json({ error: { message: "Expected 6-digit pairing code" } }, 400);
      }
      const stub = env.STOA_ROOM.get(env.STOA_ROOM.idFromName(`pair-${code}`));
      return stub.fetch(
        new Request(new URL("/__pair/claim", url.origin).toString(), {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "CF-Connecting-IP": clientIp,
          },
          body: JSON.stringify({}),
        }),
      );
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
    if (
      !/^[a-zA-Z0-9_-]{8,64}$/.test(roomId) ||
      roomId.startsWith("pair-") ||
      roomId.startsWith("rl-ip-")
    ) {
      return json({ error: { message: "Invalid room ID" } }, 400);
    }
    if (!subPath.startsWith("/stoa/v1/")) {
      return json({ error: { message: "Forbidden room subpath" } }, 403);
    }

    const id = env.STOA_ROOM.idFromName(roomId);
    const stub = env.STOA_ROOM.get(id);
    const forwardedUrl = new URL(subPath + url.search, url.origin);
    return stub.fetch(new Request(forwardedUrl.toString(), request));
  },
};
