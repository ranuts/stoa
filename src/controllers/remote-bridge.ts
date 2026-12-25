import { batch, signal, type Signal } from "nsh";
import { tr } from "../i18n";
import {
  fetchRemoteDesktopStatus,
  isRelayRoomUrl,
  pairDesktopByPin,
  pairDesktopByRelayCode,
  parsePairingLink,
  saveRemoteDevices,
  type RemoteDesktopConfig,
} from "../remote-client";
import { makeSession, type AppStore } from "../store/useAppStore";

export interface RemoteBridgeController {
  remoteScreenOpen: Signal<boolean>;
  deviceSwitcherOpen: Signal<boolean>;
  deviceOnlineMap: Signal<Record<string, boolean>>;
  openDeviceSwitcher: () => void;
  pairDesktopFromLink: (raw: string) => boolean;
  pairDesktopFromRelayCode: (code: string, relayUrlOverride?: string) => Promise<boolean>;
  pairDesktopFromPin: (hostOrIp: string, pin: string) => Promise<boolean>;
  retryRemoteConnection: () => void;
  selectRemoteDevice: (id: string) => void;
  unpairDesktop: (id?: string) => void;
}

/**
 * Encapsulates multi-desktop remote pairing, device switching, and on-demand
 * online status probing for Stoa Mobile & Desktop companion bridge.
 */
export function createRemoteBridgeController(opts: {
  store: AppStore;
  showNotice: (msg: string) => void;
}): RemoteBridgeController {
  const { store, showNotice } = opts;
  const remoteScreenOpen = signal(false);
  const deviceSwitcherOpen = signal(false);
  const deviceOnlineMap = signal<Record<string, boolean>>({});

  const openDeviceSwitcher = () => {
    deviceSwitcherOpen.set(true);
    const list = store.remoteDevices();
    for (const dev of list) {
      void fetchRemoteDesktopStatus(dev)
        .then((res) => {
          deviceOnlineMap.update((m) => ({ ...m, [dev.id]: Boolean(res.ok) }));
        })
        .catch(() => {
          deviceOnlineMap.update((m) => ({ ...m, [dev.id]: false }));
        });
    }
  };

  const savePairedDevice = (parsed: RemoteDesktopConfig) => {
    const prev = store.remoteDevices();
    // Match by exact URL, or replace stale 5G Relay room entry for the same desktop name
    const existing = prev.find(
      (d) =>
        d.url === parsed.url ||
        (isRelayRoomUrl(d.url) && isRelayRoomUrl(parsed.url) && d.name === parsed.name),
    );
    const nextDev = existing ? { ...parsed, id: existing.id } : parsed;
    const nextList = existing
      ? prev.map((d) => (d.id === existing.id ? nextDev : d))
      : [...prev, nextDev];
    batch(() => {
      store.remoteDevices.set(nextList);
      store.activeRemoteDeviceId.set(nextDev.id);
      store.remoteLastError.set("");
      store.remoteRetryNonce.update((n) => n + 1);
    });
    void saveRemoteDevices(nextList, nextDev.id);
    showNotice(tr(store.locale(), "remote.pairedNotice", { name: nextDev.name }));
  };

  const pairDesktopFromLink = (raw: string): boolean => {
    const parsed = parsePairingLink(raw);
    if (!parsed) {
      showNotice(tr(store.locale(), "remote.invalidPairLink"));
      return false;
    }
    savePairedDevice(parsed);
    return true;
  };

  const pairDesktopFromRelayCode = async (
    code: string,
    relayUrlOverride?: string,
  ): Promise<boolean> => {
    try {
      const targetRelay = (relayUrlOverride ?? store.customRelayUrl()).trim();
      const paired = await pairDesktopByRelayCode(code, targetRelay || undefined);
      savePairedDevice(paired);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice(msg);
      return false;
    }
  };

  const pairDesktopFromPin = async (hostOrIp: string, pin: string): Promise<boolean> => {
    try {
      const paired = await pairDesktopByPin(hostOrIp, pin);
      savePairedDevice(paired);
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      showNotice(msg);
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
      store.activeRemoteDeviceId.set(target.id);
      store.remoteConnected.set(false);
      deviceSwitcherOpen.set(false);
    });
    void saveRemoteDevices(list, target.id);
    showNotice(tr(store.locale(), "remote.switchedNotice", { name: target.name }));
  };

  const unpairDesktop = (id?: string) => {
    const prev = store.remoteDevices();
    const targetId = id ?? store.remoteDesktop()?.id ?? null;
    const nextList = targetId ? prev.filter((d) => d.id !== targetId) : [];
    const nextActive =
      store.activeRemoteDeviceId() === targetId
        ? (nextList[0]?.id ?? null)
        : store.activeRemoteDeviceId();
    batch(() => {
      store.remoteDevices.set(nextList);
      store.activeRemoteDeviceId.set(nextActive);
      if (nextList.length === 0) {
        store.remoteConnected.set(false);
        store.remoteAvailableModels.set([]);
        store.remoteProviderHealth.set([]);
        store.remoteDailyUsage.set(null);
        store.remoteModelName.set("");
        store.remoteWorkspaceDir.set("");
        store.remoteRttMs.set(null);
        // Privacy: wipe synced desktop conversation history from mobile when unpaired
        const fresh = makeSession();
        store.sessions.set([fresh]);
        store.activeSessionId.set(fresh.id);
      }
    });
    void saveRemoteDevices(nextList, nextActive);
    showNotice(tr(store.locale(), "remote.removedNotice"));
  };

  return {
    remoteScreenOpen,
    deviceSwitcherOpen,
    deviceOnlineMap,
    openDeviceSwitcher,
    pairDesktopFromLink,
    pairDesktopFromRelayCode,
    pairDesktopFromPin,
    retryRemoteConnection,
    selectRemoteDevice,
    unpairDesktop,
  };
}
