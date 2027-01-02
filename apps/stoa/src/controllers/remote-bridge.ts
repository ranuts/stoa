import type { ShowNotice } from "../notice-duration";
import { batch, signal, type Signal } from "nsh";
import { tr, type I18nKey, type Locale } from "../i18n";
import { requestOsNotificationPermission } from "../notifications";
import { PinPairError } from "../pin-pairing";
import {
  fetchRemoteDesktopStatus,
  formatDisplayRemoteHost,
  pairDesktopByPin,
  parsePairingLink,
  saveRemoteDevices,
  splitRemoteUrl,
  type RemoteDesktopConfig,
  type RemoteProblem,
} from "../remote-client";
import { restoreLocalSessions, type AppStore } from "../store/useAppStore";

const MAX_OPEN_LINKS = 3;
const NEXT_LINK_DELAY_MS = 400;

/** A pairing link that something outside the app opened, waiting for the user's consent. */
export interface PendingPairLink {
  name: string;
  host: string;
  isRelay: boolean;
  /** The saved computer whose entry it would overwrite: same address, new credentials. */
  replaces: string | null;
  /** A saved computer that has this name at another address, and stays. */
  sameName: string | null;
  resolve: (accepted: boolean) => void;
}

/** Plain words for why the phone does not reach its computer. */
export function remoteProblemText(locale: Locale, problem: RemoteProblem): string {
  const key: Record<RemoteProblem, I18nKey> = {
    desktop_offline: "remoteProblem.desktopOffline",
    relay_secret: "remoteProblem.relaySecret",
    not_configured: "remoteProblem.notConfigured",
    credentials: "remoteProblem.credentials",
    revoked: "mobileNav.errorRevoked",
    room_closed: "mobileNav.errorTokenExpired",
    not_relay: "remoteProblem.notRelay",
    unreachable: "remoteProblem.unreachable",
  };
  return tr(locale, key[problem]);
}

export interface RemoteBridgeController {
  /** Render `PairLinkModal` while this is set. */
  pendingPairLink: Signal<PendingPairLink | null>;
  remoteScreenOpen: Signal<boolean>;
  /** For a link the user pasted or typed. */
  pairDesktopFromLink: (raw: string) => boolean;
  /** For a link another app opened: any web page can do that, so it asks first. */
  pairDesktopFromDeepLink: (raw: string) => Promise<boolean>;
  pairDesktopFromPin: (hostOrIp: string, pin: string) => Promise<boolean>;
  retryRemoteConnection: () => void;
  selectRemoteDevice: (id: string) => void;
  renameRemoteDevice: (id: string, name: string) => void;
  unpairDesktop: (id?: string) => void;
}

/** What the phone shows of one computer must not stay while it talks to another, or to none. */
export function leaveComputer(store: AppStore): void {
  batch(() => {
    store.remoteConnected.set(false);
    store.remoteLastError.set("");
    store.remoteAvailableModels.set([]);
    store.remoteModelName.set("");
    store.remoteWorkspaceDir.set("");
    store.remoteFolders.set(null);
    store.remotePlaces.set({});
    store.remotePermissionLocked.set(false);
    store.remoteCliPermission.set(null);
    store.remotePermissionMode.set("ask");
    store.remoteHostCapabilities.set(null);
    store.remoteClockGap.set(0);
    store.remoteAutoRoute.set(true);
    store.remoteWebSearchEnabled.set(false);
    store.remoteEnableThinking.set(true);
    store.workActions.set({});
    store.terminalSessions.set({ state: "idle", list: [] });
    store.awaitedReports.set([]);
    store.unconfirmedReports.set([]);
    store.remoteRttMs.set(null);
    store.runningIds.set([]);
    store.queued.set([]);
    store.overlays.set({});
    store.approvals.set([]);
    store.questions.set([]);
    store.shownAskIds.set([]);
    store.remoteWaitingIds.set([]);
    // Privacy: the mirrored history leaves this device with its computer
    restoreLocalSessions(store);
  });
}

/**
 * Encapsulates multi-desktop remote pairing, device switching, and on-demand
 * online status probing for Stoa Mobile & Desktop companion bridge.
 */
export function createRemoteBridgeController(opts: {
  store: AppStore;
  showNotice: ShowNotice;
}): RemoteBridgeController {
  const { store, showNotice } = opts;
  const remoteScreenOpen = signal(false);
  const pendingPairLink = signal<PendingPairLink | null>(null);

  /** The relay key in the address may change; host and room name the computer. */
  const findSameComputer = (dev: RemoteDesktopConfig) =>
    store.remoteDevices().find((d) => splitRemoteUrl(d.url).base === splitRemoteUrl(dev.url).base);
  const findSameName = (dev: RemoteDesktopConfig) =>
    store.remoteDevices().find((d) => d.name === dev.name);

  const savePairedDevice = (parsed: RemoteDesktopConfig) => {
    const prev = store.remoteDevices();
    const existing = findSameComputer(parsed);
    // Kept, because a name proves nothing; but renewed pairing leaves such an entry behind
    const namesake = existing ? undefined : findSameName(parsed);
    const nextDev = existing
      ? { ...parsed, id: existing.id, name: existing.name || parsed.name }
      : parsed;
    const nextList = existing
      ? prev.map((d) => (d.id === existing.id ? nextDev : d))
      : [...prev, nextDev];
    batch(() => {
      const activeBefore = store.activeRemoteDeviceId();
      if (activeBefore !== null && activeBefore !== nextDev.id) leaveComputer(store);
      store.remoteDevices.set(nextList);
      store.activeRemoteDeviceId.set(nextDev.id);
      store.remoteLastError.set("");
      store.remoteRetryNonce.update((n) => n + 1);
    });
    void saveRemoteDevices(nextList, nextDev.id);
    showNotice(
      tr(store.locale(), namesake ? "pairing.pairedNamesake" : "remote.pairedNotice", {
        name: nextDev.name,
      }),
    );
    void requestOsNotificationPermission();
  };

  const pairDesktopFromLink = (raw: string): boolean => {
    const parsed = parsePairingLink(raw);
    if (!parsed) {
      showNotice(tr(store.locale(), "remote.invalidPairLink"), true);
      return false;
    }
    savePairedDevice(parsed);
    return true;
  };

  // Asked about one after another, so that no link takes the place of the one being read
  const openLinks = new Set<string>();
  const waitingLinks: Array<() => void> = [];

  const pairDesktopFromDeepLink = async (raw: string): Promise<boolean> => {
    const parsed = parsePairingLink(raw);
    if (!parsed) {
      showNotice(tr(store.locale(), "remote.invalidPairLink"), true);
      return false;
    }
    if (openLinks.has(raw) || openLinks.size >= MAX_OPEN_LINKS) return false;
    const isFirst = openLinks.size === 0;
    openLinks.add(raw);
    if (!isFirst) await new Promise<void>((start) => waitingLinks.push(start));
    try {
      return await askToPair(parsed);
    } finally {
      openLinks.delete(raw);
      // A tap meant for this question must not answer the next one
      const next = waitingLinks.shift();
      if (next) setTimeout(next, NEXT_LINK_DELAY_MS);
    }
  };

  const askToPair = async (parsed: RemoteDesktopConfig): Promise<boolean> => {
    const { host, isRelay } = formatDisplayRemoteHost(parsed.url);
    const replaced = findSameComputer(parsed);
    const accepted = await new Promise<boolean>((resolve) => {
      pendingPairLink.set({
        name: parsed.name,
        host,
        isRelay,
        replaces: replaced?.name ?? null,
        sameName: replaced ? null : (findSameName(parsed)?.name ?? null),
        resolve: (answer) => {
          pendingPairLink.set(null);
          resolve(answer);
        },
      });
    });
    if (accepted) savePairedDevice(parsed);
    return accepted;
  };

  const pinErrorText = (err: unknown): string => {
    if (!(err instanceof PinPairError)) return err instanceof Error ? err.message : String(err);
    const key: Record<PinPairError["code"], I18nKey> = {
      host: "mobileNav.pinIpMissing",
      code: "pairing.pinIncomplete",
      wrong: "pairing.pinWrong",
      wait: "pairing.pinWait",
      locked: "pairing.pinLocked",
      disabled: "pairing.pinDisabled",
        unreachable: "pairing.pinUnreachable",
      untrusted: "pairing.pinUntrusted",
    };
    return tr(store.locale(), key[err.code]);
  };

  const pairDesktopFromPin = async (hostOrIp: string, pin: string): Promise<boolean> => {
    try {
      const paired = await pairDesktopByPin(hostOrIp, pin);
      savePairedDevice(paired);
      return true;
    } catch (err) {
      showNotice(pinErrorText(err), true);
      return false;
    }
  };

  const retryRemoteConnection = () => {
    store.remoteLastError.set("");
    store.remoteRetryNonce.update((n) => n + 1);
  };

  const selectRemoteDevice = (id: string) => {
    const list = store.remoteDevices();
    const target = list.find((d) => d.id === id);
    if (!target) return;
    batch(() => {
      if (store.activeRemoteDeviceId() !== target.id) leaveComputer(store);
      store.activeRemoteDeviceId.set(target.id);
    });
    void saveRemoteDevices(list, target.id);
    showNotice(tr(store.locale(), "remote.switchedNotice", { name: target.name }));
  };

  const renameRemoteDevice = (id: string, name: string) => {
    const clean = name.trim().slice(0, 48);
    if (!clean) return;
    const list = store.remoteDevices();
    const target = list.find((d) => d.id === id);
    if (!target || target.name === clean) return;
    const nextList = list.map((d) => (d.id === id ? { ...d, name: clean } : d));
    store.remoteDevices.set(nextList);
    void saveRemoteDevices(nextList, store.activeRemoteDeviceId());
    showNotice(tr(store.locale(), "remote.renamedNotice", { name: clean }));
  };

  const unpairDesktop = (id?: string) => {
    const prev = store.remoteDevices();
    const targetId = id ?? store.remoteDesktop()?.id ?? null;
    const nextList = targetId ? prev.filter((d) => d.id !== targetId) : [];
    const activeBefore = store.activeRemoteDeviceId();
    const nextActive = activeBefore === targetId ? (nextList[0]?.id ?? null) : activeBefore;
    batch(() => {
      store.remoteDevices.set(nextList);
      store.activeRemoteDeviceId.set(nextActive);
      if (nextActive !== activeBefore || nextList.length === 0) leaveComputer(store);
    });
    void saveRemoteDevices(nextList, nextActive);
    showNotice(tr(store.locale(), "remote.removedNotice"));
  };

  return {
    pendingPairLink,
    remoteScreenOpen,
    pairDesktopFromLink,
    pairDesktopFromDeepLink,
    pairDesktopFromPin,
    retryRemoteConnection,
    selectRemoteDevice,
    renameRemoteDevice,
    unpairDesktop,
  };
}
