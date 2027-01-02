import type { IncomingMessage, ServerResponse } from "node:http";
import { handleAnthropicMessages, handleCountTokens } from "./anthropic-api.ts";
import { handleChatCompletions, handleModels } from "./chat-api.ts";
import { discoverGatewayDevPorts } from "./dev-ports.ts";
import { handleMcp } from "./mcp.ts";
import { handlePhoneRequest } from "./phone-api.ts";
import { handlePairPin } from "./pin.ts";
import { ALLOW_LAN, AUTH_TOKEN, isCloudReady, PORT } from "./settings.ts";
import { hasToken, sendJson } from "./util.ts";

function isPrivateIpv4(host: string): boolean {
  const octets = host.split(".").map(Number);
  if (octets.length !== 4 || !octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) return false;
  const [a, b] = octets;
  return (
    a === 10 ||
    (a === 192 && b === 168) ||
    (a === 172 && b >= 16 && b <= 31) ||
    // Carrier-grade NAT, which Tailscale uses
    (a === 100 && b >= 64 && b <= 127)
  );
}

/** Stops web pages that point their own domain at this computer (DNS rebinding). */
function isAllowedHost(hostHeader: string | undefined): boolean {
  if (!hostHeader) return false;
  const h = hostHeader.toLowerCase().trim();
  let host: string;
  if (h.startsWith("[")) {
    const bracketEnd = h.indexOf("]");
    if (bracketEnd <= 0) return false;
    const rest = h.slice(bracketEnd + 1);
    if (rest && !/^:\d+$/.test(rest)) return false;
    host = h.slice(0, bracketEnd + 1);
  } else {
    const portAt = h.lastIndexOf(":");
    if (portAt > 0) {
      if (!/^:\d+$/.test(h.slice(portAt))) return false;
      host = h.slice(0, portAt);
    } else {
      host = h;
    }
  }
  if (host === "127.0.0.1" || host === "localhost" || host === "[::1]") return true;
  return ALLOW_LAN && (host.endsWith(".local") || isPrivateIpv4(host));
}

function pathOf(req: IncomingMessage): string {
  const raw = req.url || "/";
  return URL.canParse(raw, "http://127.0.0.1") ? new URL(raw, "http://127.0.0.1").pathname : raw.split("?")[0];
}

export async function handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const url = pathOf(req);
  if (!isAllowedHost(req.headers.host)) {
    sendJson(res, 403, { error: { message: "Forbidden host" } });
    return;
  }
  // Reject cross-origin browser requests to prevent drive-by localhost exfiltration.
  if (req.headers.origin) {
    sendJson(res, 403, { error: { message: "Cross-origin browser requests are blocked" } });
    return;
  }
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }
  if (url === "/health") {
    sendJson(res, 200, {
      status: "ok",
      gateway: "stoa",
      port: PORT,
      authRequired: Boolean(AUTH_TOKEN),
      cloudConfigured: isCloudReady(),
    });
    return;
  }

  const ip = String(req.socket.remoteAddress || "").replace(/^::ffff:/, "") || "lan";
  if (url === "/stoa/v1/pair-pin" && req.method === "POST") return handlePairPin(req, res, ip);
  if (url.startsWith("/stoa/v1/")) return handlePhoneRequest(req, res, url, ip);

  if (AUTH_TOKEN && !hasToken(req, AUTH_TOKEN)) {
    sendJson(res, 401, { error: { message: "Unauthorized: valid Bearer token required" } });
    return;
  }
  if (url === "/v1/models" && req.method === "GET") return handleModels(res);
  if (url === "/v1/dev-ports" && req.method === "GET") {
    const ports = await discoverGatewayDevPorts();
    sendJson(res, 200, { ok: true, ports }, { "Cache-Control": "no-store" });
    return;
  }
  if (url.startsWith("/v1/chat/completions") && req.method === "POST") return handleChatCompletions(req, res);
  if (url === "/v1/messages" && req.method === "POST") return handleAnthropicMessages(req, res);
  if (url === "/v1/messages/count_tokens" && req.method === "POST") return handleCountTokens(req, res);
  if (url === "/mcp" && req.method === "POST") return handleMcp(req, res);
  sendJson(res, 404, { error: { message: `Unknown route: ${url}` } });
}
