import type { RouterConfig } from "@stoa/core/protocol";
import { config } from "./host.ts";

export function trimSlash(url: string): string {
  let out = url;
  while (out.endsWith("/")) out = out.slice(0, -1);
  return out;
}

export const PORT = config.port;
export const ALLOW_LAN = config.allowLan && Boolean(config.authToken);
export const DATA_DIR = config.dataDir;
export const AUTH_TOKEN = config.authToken;
export const COMPANION_TOKEN = config.companionToken;
export const E2EE_KEY = config.e2eeKey;
export const LOCAL_UPSTREAM = trimSlash(config.localUpstream);

let isScreenAllowed = config.phoneScreenControl;
/** Whether phones may see this screen and click or type on it; the desktop app changes it while the gateway runs. */
export const isScreenShared = () => isScreenAllowed;
export function setScreenShared(enabled: boolean): void {
  isScreenAllowed = enabled;
}

const rfbState = {
  username: (config.rfbUsername ?? "").trim(),
  password: config.rfbPassword ?? "",
};
export const getRfbCredentials = () => ({ username: rfbState.username, password: rfbState.password });
export const hasRfbCredentials = () => Boolean(rfbState.password);
export function setRfbCredentials(username: string, password: string): void {
  rfbState.username = username.trim();
  rfbState.password = password;
}

/** Where cloud requests go; the desktop app changes it while the gateway runs. */
export const router = {
  cloudUpstream: trimSlash(config.cloudUpstream),
  cloudKey: config.cloudApiKey,
  cloudModel: config.cloudModel,
  autoRoute: true,
  failoverCandidates: [] as NonNullable<RouterConfig["failoverCandidates"]>,
};

export const isCloudReady = () =>
  Boolean(router.cloudUpstream && router.cloudKey && !router.cloudUpstream.toLowerCase().startsWith("cli://"));

export function updateRouter(cfg: RouterConfig): void {
  if (cfg.cloudUpstream !== undefined) router.cloudUpstream = trimSlash(cfg.cloudUpstream);
  if (cfg.cloudApiKey !== undefined) router.cloudKey = cfg.cloudApiKey;
  if (cfg.cloudModel?.trim()) router.cloudModel = cfg.cloudModel.trim();
  if (cfg.autoRoute !== undefined) router.autoRoute = cfg.autoRoute;
  if (cfg.failoverCandidates) router.failoverCandidates = cfg.failoverCandidates;
}
