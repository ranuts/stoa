import {
  type CommandAnswer,
  type ConnectedMobilePeer,
  type E2eeEnvelope,
  heldOf,
  type HeldText,
  type RemoteDesktopSnapshot,
  textSince,
} from "@stoa/core/protocol";
import { forwardCommand } from "./commands.ts";
import { latestState, latestWireState, withSessionParts } from "./desktop-state.ts";
import { openCommand, seal, type PhoneCommand } from "./envelope.ts";
import { config, onShutdown, tellHost } from "./host.ts";
import { addPartReader, canSendParts, canSendSessionParts, hasNoRelayPhone, relayPhoneJoins, setRelayPeers } from "./peers.ts";
import { captureScreenFrame, executeScreenInput, SCREEN_OFF } from "./screen.ts";
import { COMPANION_TOKEN, E2EE_KEY, isScreenShared, trimSlash } from "./settings.ts";
import { errorText } from "./util.ts";

const RELAY_ORIGIN = trimSlash(config.relayOrigin);
const { relaySecret: RELAY_SECRET, relayRoomId: ROOM_ID, desktopSecret: DESKTOP_SECRET } = config;

const PING_INTERVAL_MS = 30_000;
const PONG_TIMEOUT_MS = 10_000;
const HANDSHAKE_TIMEOUT_MS = 10_000;
const FIRST_DROP_RETRY_MS = 250;
const MIN_BACKOFF_MS = 1000;
const MAX_BACKOFF_MS = 15_000;
/** A phone that watches says so again within this time; one that vanished does not keep the stream going. */
const SCREEN_IDLE_MS = 180_000;
/**
 * Control-vs-Data backpressure isolation: if the relay WebSocket already has
 * >256 KiB queued, skip non-forced heavy screen frames so control messages
 * (`state`, `ack`, `pong`, approvals) are never starved on slow cellular links.
 */
const MAX_SCREEN_BACKPRESSURE_BYTES = 256 * 1024;

function isSecureRelayOrigin(origin: string): boolean {
  if (!origin) return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol === "https:") return true;
    return (
      parsed.protocol === "http:" &&
      (parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "[::1]")
    );
  } catch {
    return false;
  }
}

export const isRelayConfigured = Boolean(
  isSecureRelayOrigin(RELAY_ORIGIN) && ROOM_ID && DESKTOP_SECRET && COMPANION_TOKEN && E2EE_KEY,
);

let ws: WebSocket | null = null;
const openSocket = () => (ws?.readyState === WebSocket.OPEN ? ws : null);

let reportedRelay = "";
function reportRelay(state: "connecting" | "connected" | "failed", reason = ""): void {
  const key = `${state} ${reason}`;
  if (key === reportedRelay) return;
  reportedRelay = key;
  tellHost({ __stoa_relay: state, reason });
}

/** A refused WebSocket does not say why, so the same question is asked over HTTP. */
async function explainRelayFailure(): Promise<string> {
  try {
    const res = await fetch(`${RELAY_ORIGIN}/room/${ROOM_ID}/stoa/v1/status?role=desktop`, {
      redirect: "manual",
      headers: {
        Authorization: `Bearer ${COMPANION_TOKEN}`,
        ...(RELAY_SECRET ? { "X-Relay-Secret": RELAY_SECRET } : {}),
        "X-Stoa-Desktop": DESKTOP_SECRET,
      },
      signal: AbortSignal.timeout(8000),
    });
    const body = (await res.json().catch(() => null)) as { ok?: unknown; error?: { code?: unknown } } | null;
    const code = body?.error?.code;
    if (typeof code === "string") return code;
    return typeof body?.ok === "boolean" ? "interrupted" : "not_relay";
  } catch {
    return "unreachable";
  }
}

/** Until when each phone watches, by the name it gave. Older phones give none, and count as one. */
const viewers = new Map<string, number>();
const viewerOf = (cmd: PhoneCommand) => (typeof cmd.viewerId === "string" ? cmd.viewerId.slice(0, 64) : "");

let isStreaming = false;
/** Counts starts and stops, so that a picture taken for an earlier stream does not continue it. */
let streamRun = 0;
let frameTimer: NodeJS.Timeout | undefined;
let idleStopTimer: NodeJS.Timeout | undefined;
let lastScreenHash = "";
let lastScreenInputAt = 0;
let unchangedStreak = 0;
let congestedBackoff = false;
let pendingForcedCapture = false;

async function sendScreenFrame(force: boolean, coalesceIfBusy = false): Promise<void> {
  const sock = openSocket();
  if (!sock) return;
  if (!force && sock.bufferedAmount > MAX_SCREEN_BACKPRESSURE_BYTES) {
    congestedBackoff = true;
    return;
  }
  congestedBackoff = false;
  const frame = await captureScreenFrame(force ? "" : lastScreenHash);
  if (!frame) {
    // Coalesce explicit snapshot / post-input captures when another capture is already in flight
    if (coalesceIfBusy && isScreenShared()) pendingForcedCapture = true;
    return;
  }
  if (frame.unchanged) {
    unchangedStreak++;
  } else {
    unchangedStreak = 0;
    const { dataUrl, width, height, error, ts } = frame;
    const enc = await seal({ type: "screen_frame", dataUrl, width, height, error, ts }, "screen_frame");
    const liveSock = openSocket();
    if (!isScreenShared() || !liveSock) {
      // Dropped while screen turned off or socket closed — leave lastScreenHash untouched
    } else if (!force && liveSock.bufferedAmount > MAX_SCREEN_BACKPRESSURE_BYTES) {
      congestedBackoff = true;
      // Leave lastScreenHash untouched so the next non-congested tick resends this frame
    } else {
      try {
        liveSock.send(JSON.stringify(enc));
        if (frame.hash) lastScreenHash = frame.hash;
      } catch {
        // Leave lastScreenHash untouched on send failure
      }
    }
  }
  if (pendingForcedCapture && isScreenShared() && openSocket()) {
    pendingForcedCapture = false;
    await sendScreenFrame(true, false);
  }
}

function stopScreenStream(): void {
  viewers.clear();
  isStreaming = false;
  streamRun += 1;
  lastScreenHash = "";
  unchangedStreak = 0;
  pendingForcedCapture = false;
  clearTimeout(frameTimer);
  clearTimeout(idleStopTimer);
}

function pauseScreenStreamForIdle(): void {
  if (!isStreaming) return;
  stopScreenStream();
  void seal(
    { type: "screen_frame", dataUrl: "", width: 0, height: 0, ts: Date.now(), code: "stream_paused", error: "" },
    "screen_frame",
  )
    .then((enc) => openSocket()?.send(JSON.stringify(enc)))
    .catch(() => {});
}

/** Phones may no longer see the screen: ends a running stream, and says so to a phone that shows a picture. */
export function stopSharingScreen(): void {
  stopScreenStream();
  const { code, error } = SCREEN_OFF;
  void seal({ dataUrl: "", width: 0, height: 0, ts: Date.now(), code, error }, "screen_frame")
    .then((enc) => openSocket()?.send(JSON.stringify(enc)))
    .catch(() => {});
}

function scheduleNextFrame(run: number): void {
  if (run !== streamRun || !openSocket()) return;
  // Adaptive FPS: ~3 FPS right after user input, 0.5 FPS when screen is static, 1.3 FPS normal;
  // back off when the WebSocket send buffer is congested to protect control-plane latency.
  const sinceInput = Date.now() - lastScreenInputAt;
  const baseMs = sinceInput < 3500 ? 350 : unchangedStreak >= 3 ? 2000 : 750;
  const intervalMs = congestedBackoff ? Math.min(2500, Math.round(baseMs * 1.6)) : baseMs;
  frameTimer = setTimeout(
    () =>
      void sendScreenFrame(false)
        .catch(() => {})
        .finally(() => scheduleNextFrame(run)),
    intervalMs,
  );
}

/** Ends the stream together with the last viewer. */
function awaitLastViewer(): void {
  clearTimeout(idleStopTimer);
  const now = Date.now();
  for (const [viewer, until] of viewers) {
    if (until <= now) viewers.delete(viewer);
  }
  if (viewers.size === 0) stopScreenStream();
  else idleStopTimer = setTimeout(pauseScreenStreamForIdle, Math.max(...viewers.values()) - now);
}

function keepStreaming(viewer: string): void {
  viewers.set(viewer, Date.now() + SCREEN_IDLE_MS);
  awaitLastViewer();
}

function leaveScreenStream(viewer: string): void {
  viewers.delete(viewer);
  awaitLastViewer();
}

function startScreenStream(viewer: string): void {
  keepStreaming(viewer);
  if (isStreaming) {
    // An unchanged screen is not sent again, and this phone may not have it yet
    void sendScreenFrame(true, true).catch(() => {});
    return;
  }
  isStreaming = true;
  const run = ++streamRun;
  lastScreenHash = "";
  unchangedStreak = 0;
  void sendScreenFrame(true)
    .catch(() => {})
    .finally(() => scheduleNextFrame(run));
}

/** So that a phone that missed a part is not left without the text for long. */
const WHOLE_TEXT_EVERY_MS = 10_000;
let sentText: HeldText | null = null;
let sentModels = "";
let wholeSentAt = 0;
/** The version of the threads that every phone has. */
let sentSessionsRev = "";
/** The state that the relay keeps for phones that join has older threads than the phones here. */
let isKeptStateOld = false;

/** Leaves out what every phone already has, deferring baseline mutation until send() succeeds. */
function buildDeltaPayload(
  snap: RemoteDesktopSnapshot,
  isDelta: boolean,
): { payload: RemoteDesktopSnapshot; commit: () => void } {
  const text = snap.streamingOverlay;
  const models = JSON.stringify(snap.availableModels);
  const isPart = isDelta && canSendParts() && Date.now() - wholeSentAt < WHOLE_TEXT_EVERY_MS;
  const payload = isPart
    ? {
        ...snap,
        streamingOverlay: text && textSince(text, sentText),
        availableModels: models === sentModels ? undefined : snap.availableModels,
      }
    : snap;
  return {
    payload,
    commit: () => {
      if (!isPart) wholeSentAt = Date.now();
      sentText = heldOf(text);
      sentModels = models;
    },
  };
}

/** The relay shows a phone its last state until a fresh one arrives, so that one is kept from getting old. */
const UNWATCHED_STATE_EVERY_MS = config.unwatchedStateMs ?? 30_000;
let unwatchedTimer: NodeJS.Timeout | undefined;

let stateSendInFlight = false;
let pendingStateFull: boolean | null = null;
function sendState(full: boolean): void {
  if (!full && hasNoRelayPhone()) {
    unwatchedTimer ??= setTimeout(() => {
      unwatchedTimer = undefined;
      sendState(true);
    }, UNWATCHED_STATE_EVERY_MS);
    return;
  }
  clearTimeout(unwatchedTimer);
  unwatchedTimer = undefined;
  if (!openSocket()) return;
  // Coalesce concurrent updates so rapid streaming never queues stale snapshots behind slow encryption
  if (stateSendInFlight) {
    pendingStateFull = pendingStateFull === true || full;
    return;
  }
  const snap = full ? latestState() : latestWireState();
  if (!snap) return;
  stateSendInFlight = true;
  void (async () => {
    try {
      const next = !full && canSendSessionParts() ? withSessionParts(snap, sentSessionsRev) : snap;
      const isDelta = !full && !next.sessions;
      const { payload, commit } = buildDeltaPayload(next, isDelta);
      const enc = await seal({ ...payload, sentAt: Date.now() }, "state", isDelta);
      const sock = openSocket();
      if (!sock) return;
      sock.send(JSON.stringify(enc));
      // Commit delta baselines ONLY after send() succeeded so dropped frames never desync the phone
      commit();
      if (snap.sessions) {
        sentSessionsRev = snap.sessionsRev;
        isKeptStateOld = isDelta;
      }
    } catch {
      // Recover cleanly so a transient socket-close race never stalls future pushes
    } finally {
      stateSendInFlight = false;
      if (pendingStateFull !== null) {
        const nextFull = pendingStateFull;
        pendingStateFull = null;
        sendState(nextFull);
      }
    }
  })();
}

let notifiedAskId = "";
/** With several open, the one that is sent changes with what the phone looks at. */
let toldAskIds: string[] = [];
let runningBefore: string[] = [];
let pendingNotifyCancel = false;

/** The relay cannot read the state, so tell it only that something happened: it may alert a closed phone app. */
function notifyRelay(): void {
  const snap = latestWireState();
  const askId = snap?.pendingApproval?.id || snap?.pendingQuestion?.id || "";
  const shownId = snap?.isGenerating ? snap.generatingSessionId || snap.activeSessionId || "" : "";
  const running = snap?.runningIds ?? (shownId ? [shownId] : []);
  const isNewAsk = askId !== "" && !toldAskIds.includes(askId);
  const socket = openSocket();
  const event =
    isNewAsk
      ? "approval"
      : runningBefore.some((id) => !running.includes(id))
        ? "reply"
        : "";
  if (pendingNotifyCancel && socket) {
    socket.send(JSON.stringify({ type: "notify_cancel" }));
    pendingNotifyCancel = false;
  }
  if (notifiedAskId && (isNewAsk || !askId)) {
    if (socket) {
      socket.send(JSON.stringify({ type: "notify_cancel" }));
      pendingNotifyCancel = false;
    } else {
      pendingNotifyCancel = true;
    }
  }
  if (event) {
    // Kept for the next connection: marking it as told now would lose it
    if (!socket) return;
    socket.send(JSON.stringify({ type: "notify", event }));
  }
  notifiedAskId = askId;
  if (isNewAsk) toldAskIds = [...toldAskIds, askId].slice(-20);
  runningBefore = running;
}

async function runCommand(cmd: PhoneCommand): Promise<CommandAnswer> {
  const { type, action } = cmd;
  if (type === "reads_parts") {
    addPartReader(viewerOf(cmd), cmd.sessions === true);
    if (cmd.resend === true) sendState(true);
    return { ok: true };
  }
  if (type === "screen_control") {
    if (action === "stop") leaveScreenStream(viewerOf(cmd));
    else if (!isScreenShared()) return SCREEN_OFF;
    else if (action === "start") startScreenStream(viewerOf(cmd));
    else if (action === "snapshot") void sendScreenFrame(true, true).catch(() => {});
    return { ok: true };
  }
  if (type === "screen_input") {
    lastScreenInputAt = Date.now();
    unchangedStreak = 0;
    if (viewers.has(viewerOf(cmd))) keepStreaming(viewerOf(cmd));
    const result = await executeScreenInput(cmd);
    if (result.ok) setTimeout(() => void sendScreenFrame(true, true).catch(() => {}), 90);
    return result;
  }
  return forwardCommand(cmd);
}

type RelayMessage =
  | { type: "request_state" }
  | { type: "no_viewers" }
  | { type: "too_large"; limit: number }
  | { type: "peers"; peers?: ConnectedMobilePeer[] }
  | E2eeEnvelope;

/** One bad message must not end the gateway, which also serves the programs on this computer. */
function reportBadMessage(err: unknown): void {
  console.error(`Relay message ignored: ${errorText(err)}`);
}

function receive(sock: WebSocket, raw: string): void {
  let msg: RelayMessage | null;
  try {
    msg = JSON.parse(raw) as RelayMessage | null;
  } catch {
    return;
  }
  if (msg?.type === "request_state") {
    relayPhoneJoins();
    sendState(true);
  }
  else if (msg?.type === "too_large") {
    // No phone got it, so nothing can build on it
    sentSessionsRev = "";
    wholeSentAt = 0;
    tellHost({ __stoa_too_large: msg.limit });
  }
  else if (msg?.type === "no_viewers") stopScreenStream();
  else if (msg?.type === "peers") {
    if (Array.isArray(msg.peers)) setRelayPeers(msg.peers);
    if (isKeptStateOld && hasNoRelayPhone()) sendState(true);
  }
  else if (msg?.type === "e2ee") {
    const { iv } = msg;
    void openCommand(msg)
      .then(({ cmd, refusal }) => refusal ?? runCommand(cmd))
      // The phone waits for this answer: a socket send alone does not prove that anything arrived
      .then((answer) => seal({ id: iv, ...answer }, "ack"))
      .then((enc) => {
        if (sock.readyState === WebSocket.OPEN) sock.send(JSON.stringify(enc));
      })
      .catch(reportBadMessage);
  }
}

let backoffMs = MIN_BACKOFF_MS;
let roomClosed = false;
let reconnectTimer: NodeJS.Timeout | undefined;
let handshakeTimer: NodeJS.Timeout | undefined;
let pingTimer: NodeJS.Timeout | undefined;
let pongTimer: NodeJS.Timeout | undefined;

function markRoomClosed(): void {
  roomClosed = true;
  clearTimeout(reconnectTimer);
  reconnectTimer = undefined;
  clearTimeout(handshakeTimer);
  handshakeTimer = undefined;
  clearInterval(pingTimer);
  pingTimer = undefined;
  clearTimeout(pongTimer);
  pongTimer = undefined;
  const active = ws;
  ws = null;
  if (active) {
    try {
      active.close(1000, "room_closed");
    } catch {
      // ignore
    }
  }
}

function connect(): void {
  if (roomClosed) return;
  // Credentials travel as subprotocols: URLs end up in access logs, headers do not.
  const encoded = (s: string) => Buffer.from(s).toString("base64url");
  const sock = new WebSocket(`${RELAY_ORIGIN.replace(/^http/, "ws")}/room/${ROOM_ID}/stoa/v1/ws?role=desktop`, [
    "stoa.v2",
    `auth.${encoded(COMPANION_TOKEN)}`,
    ...(RELAY_SECRET ? [`key.${encoded(RELAY_SECRET)}`] : []),
    // Never part of a pairing link: it keeps phones from connecting as this desktop
    `desk.${encoded(DESKTOP_SECRET)}`,
  ]);
  ws = sock;
  let opened = false;
  let isGone = false;
  clearTimeout(handshakeTimer);
  handshakeTimer = setTimeout(() => {
    if (opened || isGone) return;
    try {
      sock.close();
    } catch {
      // ignore
    }
    onDisconnect(1006);
  }, HANDSHAKE_TIMEOUT_MS);
  sock.addEventListener("open", () => {
    if (isGone || roomClosed || ws !== sock) {
      try {
        sock.close();
      } catch {
        // ignore
      }
      return;
    }
    clearTimeout(handshakeTimer);
    handshakeTimer = undefined;
    backoffMs = MIN_BACKOFF_MS;
    opened = true;
    reportRelay("connected");
    sendState(true);
    notifyRelay();
    // "ping" is answered at Cloudflare edge without waking Durable Object from hibernation
    clearInterval(pingTimer);
    pingTimer = setInterval(() => {
      if (isGone || sock.readyState !== WebSocket.OPEN) return;
      try {
        sock.send("ping");
      } catch {
        try {
          sock.close();
        } catch {
          // ignore
        }
        onDisconnect(1006);
        return;
      }
      clearTimeout(pongTimer);
      pongTimer = setTimeout(() => {
        if (isGone || ws !== sock) return;
        try {
          sock.close();
        } catch {
          // ignore
        }
        onDisconnect(1006);
      }, PONG_TIMEOUT_MS);
    }, PING_INTERVAL_MS);
  });
  sock.addEventListener("message", (ev) => {
    if (isGone || ws !== sock) return;
    clearTimeout(pongTimer);
    if (typeof ev.data !== "string" || ev.data === "pong") return;
    try {
      receive(sock, ev.data);
    } catch (err) {
      reportBadMessage(err);
    }
  });
  const onDisconnect = (code: number) => {
    if (isGone) return;
    isGone = true;
    clearTimeout(handshakeTimer);
    handshakeTimer = undefined;
    stopScreenStream();
    clearInterval(pingTimer);
    clearTimeout(pongTimer);
    if (ws === sock) ws = null;
    // Phones may come and go until the next connection
    relayPhoneJoins();
    // The room is gone for good; only new pairing credentials help
    if (code === 4001) {
      markRoomClosed();
      reportRelay("failed", "room_closed");
      return;
    }
    if (opened) reportRelay("connecting");
    else {
      // Run on a fresh turn so Node 22 Undici's handshake failure stack has unwound.
      setTimeout(() => {
        if (roomClosed || openSocket()) return;
        void explainRelayFailure().then((reason) => {
          if (roomClosed || openSocket()) return;
          if (reason === "room_closed") markRoomClosed();
          reportRelay("failed", reason);
        });
      }, 0);
    }
    connectLater(opened);
  };
  sock.addEventListener("error", () => {
    if (isGone) return;
    // Never call sock.close() while CONNECTING inside `error`: Node 22 Undici re-dispatches
    // `error` synchronously and overflows the call stack (RangeError).
    if (opened && sock.readyState === WebSocket.OPEN) {
      try {
        sock.close();
      } catch {
        // Ignore close errors
      }
    }
    onDisconnect(1006);
  });
  sock.addEventListener("close", (ev) => onDisconnect(ev.code));
}

function connectLater(wasOpen = false): void {
  if (roomClosed) return;
  const wait = wasOpen ? FIRST_DROP_RETRY_MS : backoffMs;
  if (!wasOpen) backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
  clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(tryConnect, wait);
}

function tryConnect(): void {
  if (roomClosed) return;
  try {
    connect();
  } catch {
    reportRelay("failed", "unreachable");
    connectLater();
  }
}

export function startRelay(): void {
  onShutdown(() => {
    stopScreenStream();
    clearTimeout(unwatchedTimer);
    ws?.close(1000, "shutdown");
  });
  reportRelay("connecting");
  tryConnect();
}

export function relayDesktopState(): void {
  if (!isRelayConfigured) return;
  sendState(false);
  notifyRelay();
}

export function relayRevoke(clientId: string): void {
  openSocket()?.send(JSON.stringify({ type: "revoke_peer", clientId }));
}
