import http from "node:http";
import process from "node:process";
import { setDesktopState } from "./desktop-state.ts";
import { onHostMessage, tellHost } from "./host.ts";
import { getLanIp, hostName, watchLanIp } from "./net.ts";
import { revokePeer } from "./peers.ts";
import { isRelayConfigured, relayDesktopState, relayRevoke, startRelay, stopSharingScreen } from "./relay.ts";
import { handleRequest } from "./routes.ts";
import { allowRfbLogin, keepMacAwake, resetRfbClient, sweepStaleScreenFrames } from "./screen.ts";
import { ALLOW_LAN, PORT, setRfbCredentials, setScreenShared, updateRouter } from "./settings.ts";
import { errorText, HttpError, sendJson } from "./util.ts";

function fail(message: string): never {
  tellHost({ __stoa_error: message });
  process.exit(1);
}

if (isRelayConfigured && typeof globalThis.WebSocket !== "function") {
  // Pushing state over HTTP would look connected while every command from the phone got lost
  fail("phone access through a relay needs Bun, or Node.js 22 or newer");
}

onHostMessage((msg) => {
  if (msg.type === "state") {
    setDesktopState(msg.snapshot);
    relayDesktopState();
  } else if (msg.type === "router_config") updateRouter(msg);
  else if (msg.type === "screen_access") {
    setScreenShared(msg.enabled);
    if (!msg.enabled) {
      stopSharingScreen();
      resetRfbClient();
    }
  } else if (msg.type === "rfb_credentials") {
    setRfbCredentials(msg.username, msg.password);
    allowRfbLogin();
  } else if (msg.type === "revoke_peer") {
    revokePeer(msg.clientId);
    relayRevoke(msg.clientId);
  }
});

keepMacAwake();
void sweepStaleScreenFrames();
if (isRelayConfigured) startRelay();
const tellAddress = () => tellHost({ __stoa_lan: getLanIp(), __stoa_host: hostName });
tellAddress();
if (ALLOW_LAN) watchLanIp(tellAddress);

const server = http.createServer((req, res) => {
  handleRequest(req, res).catch((err: unknown) => {
    const body = { error: { message: errorText(err) } };
    if (res.headersSent) res.end(JSON.stringify(body));
    else sendJson(res, err instanceof HttpError ? err.statusCode : 500, body);
  });
});
server.on("error", (err: NodeJS.ErrnoException) => fail(err.code ?? err.message));
server.listen(PORT, ALLOW_LAN ? "0.0.0.0" : "127.0.0.1", () => tellHost({ __stoa_ready: true, port: PORT }));
