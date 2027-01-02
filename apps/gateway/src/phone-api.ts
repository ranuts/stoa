import type { IncomingMessage, ServerResponse } from "node:http";
import type { CommandAnswer, E2eeEnvelope } from "@stoa/core/protocol";
import { forwardCommand } from "./commands.ts";
import { stateFor, stateVersion, waitForStateChange } from "./desktop-state.ts";
import { discoverGatewayDevPorts } from "./dev-ports.ts";
import { openCommand, seal } from "./envelope.ts";
import { getLanIp } from "./net.ts";
import { isRevoked, sawLanPeer } from "./peers.ts";
import { getDesktopHostCapabilities } from "./platform/host-adapter.ts";
import { captureScreenFrame, executeScreenInput, SCREEN_OFF } from "./screen.ts";
import { ALLOW_LAN, COMPANION_TOKEN, isScreenShared } from "./settings.ts";
import { hasToken, readJsonObject, sendJson } from "./util.ts";

const header = (req: IncomingMessage, name: string, max: number) =>
  String(req.headers[name] || "").trim().slice(0, max);

/** /stoa/v1/*: a paired phone on the same Wi-Fi. */
export async function handlePhoneRequest(
  req: IncomingMessage,
  res: ServerResponse,
  url: string,
  ip: string,
): Promise<void> {
  const send = (status: number, body: unknown) => sendJson(res, status, body, { "Cache-Control": "no-store" });
  if (!ALLOW_LAN) {
    send(403, { error: { message: "Phone access is disabled on this desktop" } });
    return;
  }
  if (!hasToken(req, COMPANION_TOKEN)) {
    send(401, { error: { message: "Unauthorized: valid Companion token required" } });
    return;
  }
  const clientId = header(req, "x-stoa-client-id", 64) || `lan-${ip}`;
  if (isRevoked(clientId)) {
    send(403, { error: { message: "Device disconnected by desktop" } });
    return;
  }
  sawLanPeer({
    id: clientId,
    name: header(req, "x-stoa-device-name", 48) || "Stoa Mobile",
    platform: header(req, "x-stoa-platform", 24) || "mobile",
    transport: "lan",
    ip,
    lastSeenAt: Date.now(),
  });

  if (url === "/stoa/v1/status" && req.method === "GET") {
    const clientVersion = header(req, "x-stoa-state", 80);
    const rawUrl = req.url || url;
    const rawWait = rawUrl.includes("?")
      ? Number(new URL(rawUrl, "http://127.0.0.1").searchParams.get("wait") ?? "0")
      : 0;
    const waitMs = Number.isFinite(rawWait) && rawWait > 0 ? Math.min(25_000, Math.floor(rawWait)) : 0;
    if (waitMs > 0 && clientVersion && clientVersion === stateVersion()) {
      await waitForStateChange(clientVersion, waitMs, res);
      if (res.destroyed || res.writableEnded) return;
    }
    const version = stateVersion();
    const isKnown = clientVersion === version;
    const latest = isKnown ? null : stateFor(header(req, "x-stoa-has", 200), header(req, "x-stoa-reads", 40) === "session-parts");
    const state = latest ? await seal(latest, "state") : null;
    send(200, {
      ok: true,
      lanIp: getLanIp() || null,
      version,
      capabilities: getDesktopHostCapabilities(),
      state,
    });
  } else if (url === "/stoa/v1/screen/frame" && req.method === "GET") {
    const previousHash = header(req, "x-stoa-frame-hash", 80);
    const captured = await captureScreenFrame(previousHash, true);
    if (!isScreenShared()) {
      send(403, { error: { code: SCREEN_OFF.code, message: SCREEN_OFF.error } });
      return;
    }
    const frame = captured ?? { dataUrl: "", width: 0, height: 0, ts: Date.now() };
    send(200, await seal(frame, "screen_frame"));
  } else if (url === "/stoa/v1/dev-ports" && req.method === "GET") {
    const lanIp = getLanIp() || null;
    const ports = (await discoverGatewayDevPorts()).map((p) => ({
      ...p,
      // Only expose direct LAN preview URL for wildcard listeners; never proxy through Gateway origin
      lanUrl: lanIp && p.scope === "wildcard" ? `http://${lanIp}:${p.port}` : null,
    }));
    send(200, { ok: true, lanIp, ports });
  } else if (url === "/stoa/v1/command" && req.method === "POST") {
    await handleCommand(req, send);
  } else {
    send(404, { error: { message: "Unknown route" } });
  }
}

/** Every phone command arrives as one encrypted envelope, here as well as through the relay. */
async function handleCommand(req: IncomingMessage, send: (status: number, body: unknown) => void): Promise<void> {
  const envelope = await readJsonObject<E2eeEnvelope>(req);
  const { cmd, refusal } = await openCommand(envelope);
  if (refusal?.stale) {
    // Sealed, because it names the run that the phone puts into its next commands
    send(409, await seal({ id: envelope?.iv, ...refusal }, "ack"));
    return;
  }
  const answer: CommandAnswer =
    refusal ?? (cmd.type === "screen_input" ? await executeScreenInput(cmd) : forwardCommand(cmd));
  send(answer.ok ? 202 : 400, answer);
}
