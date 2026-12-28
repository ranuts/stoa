import type { ConnectedMobilePeer } from "../../stoa/src/gateway-protocol.ts";
import { tellHost } from "./host.ts";

const LAN_PEER_TIMEOUT_MS = 90_000;

const lanPeers = new Map<string, ConnectedMobilePeer>();
const relayPeers = new Map<string, ConnectedMobilePeer>();
const revokedClientIds = new Set<string>();
let lastEmitAt = 0;

export function emitPeers(force = false): void {
  const now = Date.now();
  if (!force && now - lastEmitAt < 4000) return;
  lastEmitAt = now;
  const list: ConnectedMobilePeer[] = [];
  for (const p of relayPeers.values()) {
    list.push({ ...p, transport: "relay", ip: p.ip || "", lastSeenAt: p.lastSeenAt || now });
  }
  for (const [id, p] of lanPeers) {
    if (now - p.lastSeenAt > LAN_PEER_TIMEOUT_MS) lanPeers.delete(id);
    else if (!relayPeers.has(id)) list.push(p);
  }
  tellHost({ __stoa_peers: list });
}

setInterval(() => {
  const before = lanPeers.size;
  const now = Date.now();
  for (const [id, p] of lanPeers) {
    if (now - p.lastSeenAt > LAN_PEER_TIMEOUT_MS) lanPeers.delete(id);
  }
  if (lanPeers.size !== before) emitPeers(true);
}, 15_000).unref();

export const isRevoked = (clientId: string) => revokedClientIds.has(clientId);

export function revokePeer(clientId: string): void {
  revokedClientIds.add(clientId);
  lanPeers.delete(clientId);
  relayPeers.delete(clientId);
  emitPeers(true);
}

export function sawLanPeer(peer: ConnectedMobilePeer): void {
  const isNew = !lanPeers.has(peer.id);
  lanPeers.set(peer.id, peer);
  emitPeers(isNew);
}

export function setRelayPeers(peers: ConnectedMobilePeer[]): void {
  relayPeers.clear();
  for (const p of peers) {
    if (typeof p?.id === "string" && !revokedClientIds.has(p.id)) relayPeers.set(p.id, p);
  }
  emitPeers(true);
}
