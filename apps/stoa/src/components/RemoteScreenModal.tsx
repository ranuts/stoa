import type { ShowNotice } from "../notice-duration";
import {
  batch,
  cleanup,
  computed,
  effect,
  Image,
  keyboardFrame,
  lifecycle,
  safeArea,
  Scroll,
  signal,
  Text,
  untracked,
  View,
  type InputRef,
} from "nsh";
import { Dialog, Input } from "nsh/base";
import { Haptics, isAvailable as isMobileNative } from "nsh/mobile";
import type { PressEvent } from "nsh";
import type { DesktopHostCapabilities } from "../gateway-protocol";
import { tr, type I18nKey, type Locale } from "../i18n";
import { Icon } from "./Icon";
import { GLASS_MOBILE_SHEET_IOS } from "./ui/glass";
import {
  fetchRemoteScreenFrame,
  formatDisplayRemoteHost,
  isRelayRoomUrl,
  RemoteHttpError,
  sendRemoteScreenControl,
  sendRemoteScreenInput,
  subscribeRemoteScreenFrames,
  UnconfirmedError,
  type RemoteDesktopConfig,
  type RemoteScreenFrame,
  type RemoteScreenInputPayload,
} from "../remote-client";

export interface RemoteScreenModalProps {
  open: () => boolean;
  locale: () => Locale;
  remoteConfig: () => RemoteDesktopConfig | null;
  remoteConnected?: () => boolean;
  remoteRttMs?: () => number | null;
  hostCapabilities?: () => DesktopHostCapabilities | null;
  onRetryConnection?: () => void;
  onClose: () => void;
  onNotice: ShowNotice;
}

function buildQuickKeys(primaryMod: "cmd" | "ctrl"): ReadonlyArray<{
  label: string;
  a11yLabel: string;
  key: string;
  modifiers?: string[];
}> {
  const modLabel = primaryMod === "ctrl" ? "Ctrl+" : "⌘";
  const modName = primaryMod === "ctrl" ? "Control" : "Command";
  return [
    { label: "⏎", a11yLabel: "Enter", key: "Enter" },
    { label: "Esc", a11yLabel: "Escape", key: "Escape" },
    { label: "Tab", a11yLabel: "Tab", key: "Tab" },
    { label: "⌫", a11yLabel: "Backspace", key: "Backspace" },
    ...(primaryMod === "cmd" ? [{ label: "⌃C", a11yLabel: "Control C", key: "c", modifiers: ["ctrl"] }] : []),
    { label: `${modLabel}C`, a11yLabel: `${modName} C`, key: "c", modifiers: [primaryMod] },
    { label: `${modLabel}V`, a11yLabel: `${modName} V`, key: "v", modifiers: [primaryMod] },
    { label: `${modLabel}Z`, a11yLabel: `${modName} Z`, key: "z", modifiers: [primaryMod] },
    { label: "↑", a11yLabel: "Arrow Up", key: "ArrowUp" },
    { label: "↓", a11yLabel: "Arrow Down", key: "ArrowDown" },
    { label: "←", a11yLabel: "Arrow Left", key: "ArrowLeft" },
    { label: "→", a11yLabel: "Arrow Right", key: "ArrowRight" },
  ];
}

export function RemoteScreenModal(props: RemoteScreenModalProps) {
  const frame = signal<RemoteScreenFrame | null>(null);
  const slotAUrl = signal("");
  const slotBUrl = signal("");
  const visibleSlot = signal<0 | 1>(0);
  const hasDecodedOnce = signal(false);
  const imageError = signal<string | null>(null);
  const liveMode = signal(true);
  const zoomScale = signal<1 | 1.5 | 2 | 3>(1);
  const zoomed = computed(() => zoomScale() > 1);
  const passwordMode = signal(false);
  const textDraft = signal("");
  const viewportSize = signal<{ w: number; h: number }>({ w: 0, h: 0 });
  const canvasSize = signal<{ w: number; h: number }>({ w: 0, h: 0 });
  const tapMarker = signal<{ x: number; y: number; right?: boolean } | null>(null);
  const inlineNotice = signal<{ text: string; isFailure: boolean } | null>(null);
  const recentFps = signal<number | null>(null);
  const lastHeartbeatAt = signal(0);
  const frameTimestamps: number[] = [];
  let remoteInputRef: InputRef | null = null;
  let lastTapAt = 0;
  let lastTapPos = { x: 0, y: 0 };
  let latestSlot: 0 | 1 = 0;
  let pausedByHost = false;
  let lastLanActivityAt = Date.now();
  let screenControlQueue: Promise<void> = Promise.resolve();
  const enqueueScreenControl = (
    cfg: RemoteDesktopConfig,
    action: "start" | "stop" | "snapshot",
    onError?: (err: unknown) => void,
    retryOnSwap = action !== "stop",
  ) => {
    screenControlQueue = screenControlQueue
      .catch(() => undefined)
      .then(() => sendRemoteScreenControl(cfg, action))
      .catch((err) => {
        // When a foreground dead-socket swap fails an in-flight start/snapshot immediately, retry once on the new socket
        if (
          retryOnSwap &&
          err instanceof UnconfirmedError &&
          props.open() &&
          lifecycle() === "active" &&
          (!props.remoteConnected || props.remoteConnected())
        ) {
          return new Promise<void>((resolve) => setTimeout(resolve, 250))
            .then(() => {
              if (props.open() && lifecycle() === "active" && (!props.remoteConnected || props.remoteConnected())) {
                return sendRemoteScreenControl(cfg, action).then(() => undefined);
              }
            })
            .catch((retryErr) => {
              onError?.(retryErr);
            });
        }
        onError?.(err);
      });
  };

  const isSharingOff = () => frame()?.code === "screen_off";

  let tapMarkerTimer: ReturnType<typeof setTimeout> | null = null;
  let lanRefreshTimer: ReturnType<typeof setTimeout> | null = null;
  let wakeRetryTimer: ReturnType<typeof setTimeout> | null = null;
  let inlineNoticeTimer: ReturnType<typeof setTimeout> | null = null;
  let lastDeviceId = "";

  const clearInteractionTimers = () => {
    if (tapMarkerTimer) {
      clearTimeout(tapMarkerTimer);
      tapMarkerTimer = null;
    }
    if (lanRefreshTimer) {
      clearTimeout(lanRefreshTimer);
      lanRefreshTimer = null;
    }
    if (wakeRetryTimer) {
      clearTimeout(wakeRetryTimer);
      wakeRetryTimer = null;
    }
    if (inlineNoticeTimer) {
      clearTimeout(inlineNoticeTimer);
      inlineNoticeTimer = null;
    }
  };

  const reportNotice = (text: string, isFailure = false) => {
    props.onNotice(text, isFailure);
    inlineNotice.set({ text, isFailure });
    if (inlineNoticeTimer) clearTimeout(inlineNoticeTimer);
    inlineNoticeTimer = setTimeout(() => {
      inlineNoticeTimer = null;
      inlineNotice.set(null);
    }, 4500);
  };

  const resetScreenState = (resetModes = false) => {
    latestSlot = 0;
    batch(() => {
      frame.set(null);
      slotAUrl.set("");
      slotBUrl.set("");
      visibleSlot.set(0);
      hasDecodedOnce.set(false);
      imageError.set(null);
      lastHeartbeatAt.set(0);
      if (resetModes) {
        liveMode.set(true);
        zoomScale.set(1);
        recentFps.set(null);
        frameTimestamps.length = 0;
        inlineNotice.set(null);
        // Out of password mode the field would show it
        if (passwordMode()) textDraft.set("");
        passwordMode.set(false);
      }
    });
  };

  const applyFrame = (next: RemoteScreenFrame) => {
    if (wakeRetryTimer) {
      clearTimeout(wakeRetryTimer);
      wakeRetryTimer = null;
    }
    if (next.code === "screen_off") {
      pausedByHost = true;
      resetScreenState(false);
      liveMode.set(false);
    } else if (next.code === "stream_paused") {
      // Desktop ended idle stream; keep last decoded image visible and flip Live indicator off without re-waking
      pausedByHost = true;
      liveMode.set(false);
      return;
    }
    batch(() => {
      if (next.dataUrl) {
        const now = Date.now();
        lastHeartbeatAt.set(now);
        frameTimestamps.push(now);
        while (frameTimestamps.length > 0 && now - frameTimestamps[0] > 5000) {
          frameTimestamps.shift();
        }
        if (frameTimestamps.length >= 2) {
          const spanSec = Math.max(0.5, (now - frameTimestamps[0]) / 1000);
          recentFps.set(Math.round(((frameTimestamps.length - 1) / spanSec) * 10) / 10);
        }
        imageError.set(null);
        if (!hasDecodedOnce()) {
          // First frame goes straight into slot 0 and becomes visible as soon as it loads
          latestSlot = 0;
          slotAUrl.set(next.dataUrl);
          visibleSlot.set(0);
        } else if (visibleSlot() === 0) {
          if (next.dataUrl === slotAUrl()) {
            latestSlot = 0;
          } else if (next.dataUrl === slotBUrl()) {
            latestSlot = 1;
            visibleSlot.set(1);
          } else {
            // Write into hidden back slot 1; onLoad will promote it atomically with zero black flash
            latestSlot = 1;
            slotBUrl.set(next.dataUrl);
          }
        } else if (next.dataUrl === slotBUrl()) {
          latestSlot = 1;
        } else if (next.dataUrl === slotAUrl()) {
          latestSlot = 0;
          visibleSlot.set(0);
        } else {
          // Write into hidden back slot 0; onLoad will promote it atomically with zero black flash
          latestSlot = 0;
          slotAUrl.set(next.dataUrl);
        }
      }
      frame.set(next);
    });
  };

  const showFrameError = (err: unknown) => {
    if (!props.open()) return;
    const code = err instanceof RemoteHttpError ? err.code : "";
    applyFrame({
      dataUrl: code === "screen_off" ? "" : (frame()?.dataUrl ?? ""),
      width: frame()?.width ?? 0,
      height: frame()?.height ?? 0,
      ts: Date.now(),
      error: err instanceof Error ? err.message : String(err),
      code,
    });
  };

  const handleSlotLoaded = (slot: 0 | 1) => {
    // Ignore stale slot loads (e.g. concurrent mount during 1x/2x zoom toggle)
    if (slot !== latestSlot) return;
    batch(() => {
      imageError.set(null);
      hasDecodedOnce.set(true);
      visibleSlot.set(slot);
    });
  };

  const handleSlotError = (slot: 0 | 1, msg: string) => {
    if (slot !== latestSlot) return;
    if (msg) imageError.set(msg);
  };

  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  effect(() => {
    const devId = props.remoteConfig()?.id ?? "";
    if (devId !== lastDeviceId) {
      lastDeviceId = devId;
      clearInteractionTimers();
      resetScreenState(true);
    }
  });

  effect(() => {
    if (!props.open()) {
      clearInteractionTimers();
      resetScreenState(true);
      return;
    }
    cleanup(() => {
      clearInteractionTimers();
    });
  });

  // On-demand single snapshot by default (zero idle traffic & zero flicker),
  // with optional continuous Live stream when user explicitly toggles "Live".
  effect(() => {
    const isOpen = props.open();
    const cfg = props.remoteConfig();
    const isLive = liveMode();
    const isActive = lifecycle() === "active";
    const isConnected = props.remoteConnected ? props.remoteConnected() : true;
    if (!isOpen || !cfg || !isActive) {
      return;
    }

    if (isRelayRoomUrl(cfg.url)) {
      if (!isConnected) return;
      const unsub = subscribeRemoteScreenFrames((next) => {
        if (next.unchanged) lastHeartbeatAt.set(Date.now());
        if (next.dataUrl || next.error || next.code) applyFrame(next);
      });
      let keepAliveTimer: ReturnType<typeof setInterval> | null = null;
      if (isLive) {
        pausedByHost = false;
        enqueueScreenControl(cfg, "start", showFrameError);
        // Refresh desktop's 180s idle guard while user is actively viewing the live screen
        keepAliveTimer = setInterval(() => {
          enqueueScreenControl(cfg, "start");
        }, 120_000);
      } else if (pausedByHost) {
        pausedByHost = false;
      } else {
        enqueueScreenControl(cfg, "stop");
        enqueueScreenControl(cfg, "snapshot", showFrameError);
      }
      cleanup(() => {
        if (keepAliveTimer) clearInterval(keepAliveTimer);
        unsub();
        // Avoid sending a trailing stop when transitioning straight into a new live session
        if (!props.open() || !liveMode() || lifecycle() !== "active") {
          enqueueScreenControl(cfg, "stop");
        }
      });
      return;
    }

    // LAN Wi-Fi direct mode: fetch 1 snapshot on open; only poll if user enables Live mode
    if (!isLive && pausedByHost) {
      pausedByHost = false;
      return;
    }
    pausedByHost = false;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastHash = untracked(() => frame()?.hash ?? "");
    lastLanActivityAt = Date.now();
    const LAN_IDLE_PAUSE_MS = 180_000;
    const pullOnce = async () => {
      if (cancelled) return;
      try {
        const next = await fetchRemoteScreenFrame(cfg, lastHash || undefined);
        if (!cancelled) {
          if (next.hash) lastHash = next.hash;
          if (next.unchanged) {
            lastHeartbeatAt.set(Date.now());
          } else if (next.dataUrl || next.error) {
            lastLanActivityAt = Date.now();
            applyFrame(next);
          }
        }
      } catch (err) {
        if (!cancelled) showFrameError(err);
      }
      if (!cancelled && isLive) {
        if (Date.now() - lastLanActivityAt >= LAN_IDLE_PAUSE_MS) {
          pausedByHost = true;
          liveMode.set(false);
          return;
        }
        timer = setTimeout(() => void pullOnce(), 800);
      }
    };
    void pullOnce();
    cleanup(() => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    });
  });

  /** Resolves with whether the computer accepted it. */
  const triggerInput = (payload: RemoteScreenInputPayload): Promise<boolean> => {
    const cfg = props.remoteConfig();
    if (!cfg) return Promise.resolve(false);
    lastLanActivityAt = Date.now();
    return sendRemoteScreenInput(cfg, payload)
      .then(() => {
        if (!isRelayRoomUrl(cfg.url) && props.open()) {
          // Auto-refresh 1 snapshot after tap/input on LAN
          if (lanRefreshTimer) clearTimeout(lanRefreshTimer);
          lanRefreshTimer = setTimeout(() => {
            lanRefreshTimer = null;
            if (!props.open()) return;
            void fetchRemoteScreenFrame(cfg)
              .then((next) => {
                if (props.open() && (next.dataUrl || next.error)) applyFrame(next);
              })
              .catch(() => undefined);
          }, 100);
        }
        return true;
      })
      .catch((err) => {
        reportNotice(err instanceof Error ? err.message : String(err), true);
        return false;
      });
  };

  const showTapFeedback = (x: number, y: number, right = false) => {
    tapMarker.set({ x, y, right });
    if (tapMarkerTimer) clearTimeout(tapMarkerTimer);
    tapMarkerTimer = setTimeout(() => {
      tapMarkerTimer = null;
      const cur = tapMarker();
      if (cur && cur.x === x && cur.y === y) tapMarker.set(null);
    }, 380);
  };

  const handleScreenPress = (e: PressEvent) => {
    const size = canvasSize();
    if (size.w <= 0 || size.h <= 0) return;
    const lx = Math.max(0, Math.min(size.w, e.position.x));
    const ly = Math.max(0, Math.min(size.h, e.position.y));
    const nx = lx / size.w;
    const ny = ly / size.h;
    const now = Date.now();
    const isQuickSecondTap =
      now - lastTapAt < 260 &&
      Math.abs(lx - lastTapPos.x) < 28 &&
      Math.abs(ly - lastTapPos.y) < 28;
    // Tap 1 already sent a single click immediately (0ms delay), so a rapid second tap sends
    // another single click — the remote OS synthesizes a native double-click (1+1=2, not 1+2=3).
    lastTapAt = isQuickSecondTap ? 0 : now;
    lastTapPos = { x: lx, y: ly };
    showTapFeedback(lx, ly, false);
    triggerInput({ action: "click", x: nx, y: ny });
  };

  const handleScreenLongPress = (e: PressEvent) => {
    const size = canvasSize();
    if (size.w <= 0 || size.h <= 0) return;
    const lx = Math.max(0, Math.min(size.w, e.position.x));
    const ly = Math.max(0, Math.min(size.h, e.position.y));
    showTapFeedback(lx, ly, true);
    triggerInput({ action: "right_click", x: lx / size.w, y: ly / size.h });
  };

  const sendTypedText = async () => {
    const text = textDraft();
    if (!text) return;
    const deviceId = props.remoteConfig()?.id;
    const autoEnter = passwordMode();
    textDraft.set("");
    const isAccepted = await triggerInput({ action: "type", text });
    if (props.remoteConfig()?.id !== deviceId) return;
    if (!isAccepted) {
      if (props.open() && !textDraft() && passwordMode() === autoEnter) textDraft.set(text);
    } else if (autoEnter) {
      void triggerInput({ action: "key", key: "Enter" });
    }
  };

  const requestManualSnapshot = () => {
    const cfg = props.remoteConfig();
    if (!cfg) return;
    if (isRelayRoomUrl(cfg.url)) {
      enqueueScreenControl(cfg, "snapshot", showFrameError);
    } else {
      void fetchRemoteScreenFrame(cfg)
        .then((next) => {
          if (next.dataUrl || next.error) applyFrame(next);
        })
        .catch(showFrameError);
    }
  };

  const handleWakeAndRetry = () => {
    resetScreenState(false);
    triggerInput({ action: "wake" });
    if (wakeRetryTimer) clearTimeout(wakeRetryTimer);
    // Fallback snapshot only if Mac's post-wake auto-frame has not arrived yet
    wakeRetryTimer = setTimeout(() => {
      wakeRetryTimer = null;
      if (props.open() && !frame()?.dataUrl) {
        requestManualSnapshot();
      }
    }, 1200);
  };

  const displayHost = () => {
    const cfg = props.remoteConfig();
    return cfg ? formatDisplayRemoteHost(cfg.url).host : "";
  };

  const nowTick = signal(Date.now());
  effect(() => {
    if (!props.open()) return;
    const t = setInterval(() => nowTick.set(Date.now()), 1000);
    cleanup(() => clearInterval(t));
  });

  const frameStatusText = () => {
    const f = frame();
    if (!f?.dataUrl) return L("remote.connectingShort");
    const rtt = props.remoteRttMs?.();
    const rttPart = typeof rtt === "number" && rtt > 0 ? ` · ${Math.round(rtt)}ms` : "";
    const ageSec = Math.max(0, Math.floor((nowTick() - Math.max(f.ts, lastHeartbeatAt())) / 1000));
    if (liveMode()) {
      const fps = recentFps();
      const fpsPart = fps && fps >= 0.3 && ageSec <= 5 ? ` · ${fps.toFixed(1)} fps` : ageSec > 5 ? ` · ${ageSec}s` : "";
      return `${L("remote.liveMode")}${rttPart}${fpsPart}`;
    }
    if (ageSec <= 4) return `${L("remote.onDemandMode")}${rttPart}`;
    return `${L("remote.onDemandMode")} · ${ageSec}s${rttPart}`;
  };

  const fitBoxStyle = computed(() => {
    const f = frame();
    const ratio = f?.width && f?.height ? f.width / f.height : 16 / 10;
    const vp = viewportSize();
    const availW = Math.max(0, vp.w - 16);
    const availH = Math.max(0, vp.h - (keyboardFrame().height === 0 ? 36 : 16));
    if (availW > 0 && availH > 0) {
      const boxW = Math.min(availW, availH * ratio);
      const boxH = boxW / ratio;
      return { width: Math.round(boxW), height: Math.round(boxH) };
    }
    return { aspectRatio: ratio };
  });

  const zoomedBoxStyle = computed(() => {
    const f = frame();
    const ratio = f?.width && f?.height ? f.width / f.height : 16 / 10;
    const fit = fitBoxStyle();
    const baseW = "width" in fit && typeof fit.width === "number" ? fit.width : 480;
    const width = Math.max(520, Math.min(2160, Math.round(baseW * zoomScale())));
    return { width, height: Math.round(width / ratio) };
  });

  const cycleZoom = () => {
    const cur = zoomScale();
    const next: 1 | 1.5 | 2 | 3 = cur === 1 ? 1.5 : cur === 1.5 ? 2 : cur === 2 ? 3 : 1;
    zoomScale.set(next);
  };

  const quickKeys = computed(() => buildQuickKeys(props.hostCapabilities?.()?.primaryMod ?? "cmd"));

  return (
    <Dialog
      open={props.open()}
      onOpenChange={(e) => {
        if (!e.open) props.onClose();
      }}
      animation="fade"
      accessibilityLabel={L("remote.screenTitle")}
      statusBar={{ foreground: "light" }}
      android={{ statusBarTranslucent: true }}
      class="w-full h-full bg-zinc-950 flex-col"
      style={{
        paddingLeft: safeArea().left,
        paddingRight: safeArea().right,
      }}
    >
      <If when={props.open()}>
        {/* Top Remote Control Header (edge-to-edge safeArea top + dark Liquid Glass pills) */}
        <View
          class="px-3 pb-2 border-b border-zinc-800/90 bg-zinc-900/90 flex-row items-center justify-between gap-2"
          style={{ paddingTop: Math.max(safeArea().top, 12) }}
        >
          <View class="flex-row items-center gap-2 flex-1 min-w-0">
            <View
              class={`w-2 h-2 rounded-full shrink-0 ${
                props.remoteConnected && !props.remoteConnected()
                  ? "bg-amber-400"
                  : liveMode()
                    ? "bg-emerald-400"
                    : frame()?.dataUrl
                      ? "bg-sky-400"
                      : "bg-zinc-500"
              }`}
            />
            <View class="flex-col min-w-0 flex-1">
              <Text class="text-xs font-medium text-zinc-100" style={{ numberOfLines: 1 }}>
                {L("remote.screenTitle")}
                {frame()?.width ? ` · ${frame()!.width}×${frame()!.height}` : ""}
              </Text>
              <Text class="text-xs text-zinc-400" style={{ numberOfLines: 1 }}>
                {displayHost()} · {props.remoteConnected && !props.remoteConnected() ? L("remote.connecting") : frameStatusText()}
              </Text>
            </View>
          </View>

          <View class="flex-row items-center gap-1.5 shrink-0">
            <View
              role="button"
              accessibilityLabel={`${zoomScale()}x`}
              class={`h-11 px-2.5 rounded-xl border items-center justify-center active:scale-95 transition-all ${
                zoomed() ? "bg-sky-700/80 border-sky-400/40" : "bg-zinc-800/70 border-white/15"
              }`}
              style={{ glassEffect: "regular interactive", backdropFilter: "blur(20px)" }}
              ios={GLASS_MOBILE_SHEET_IOS}
              onPress={() => {
                try {
                  if (isMobileNative) Haptics.selection();
                } catch {
                  // ignore
                }
                cycleZoom();
              }}
            >
              <Text class="text-xs font-medium text-zinc-100">{`${zoomScale()}×`}</Text>
            </View>
            <View
              role="button"
              accessibilityState={{ selected: liveMode() }}
              class={`h-11 px-3 rounded-xl border items-center justify-center active:scale-95 transition-all ${
                liveMode() ? "bg-emerald-700/80 border-emerald-400/40" : "bg-zinc-800/70 border-white/15"
              }`}
              style={{ glassEffect: "regular interactive", backdropFilter: "blur(20px)" }}
              ios={GLASS_MOBILE_SHEET_IOS}
              onPress={() => {
                try {
                  if (isMobileNative) Haptics.selection();
                } catch {
                  // ignore
                }
                liveMode.update((v) => !v);
              }}
            >
              <Text class="text-xs font-medium text-zinc-100">
                {L("remote.liveBtn")}
              </Text>
            </View>
            <View
              role="button"
              class="h-11 px-3.5 rounded-xl bg-zinc-700/80 border border-white/15 items-center justify-center active:scale-95 transition-all"
              style={{ glassEffect: "regular interactive", backdropFilter: "blur(20px)" }}
              ios={GLASS_MOBILE_SHEET_IOS}
              onPress={() => props.onClose()}
            >
              <Text class="text-xs font-medium text-white">{L("remote.done")}</Text>
            </View>
          </View>
        </View>

        <If when={Boolean(props.remoteConnected && !props.remoteConnected())}>
          <View class="px-3 pt-2">
            <View class="px-3 py-2 rounded-xl bg-amber-950/80 border border-amber-700/60 flex-row items-center justify-between gap-2">
              <Text class="flex-1 text-xs text-amber-200" style={{ numberOfLines: 1 }}>
                {L("remote.connecting")}
              </Text>
              <If when={Boolean(props.onRetryConnection)}>
                <View
                  role="button"
                  class="min-h-11 px-3.5 rounded-lg bg-amber-600 items-center justify-center active:scale-95"
                  onPress={() => props.onRetryConnection?.()}
                >
                  <Text class="text-xs font-medium text-white">{L("task.retry")}</Text>
                </View>
              </If>
            </View>
          </View>
        </If>

        <If when={Boolean(inlineNotice())}>
          <View
            role={inlineNotice()?.isFailure ? "alert" : "status"}
            accessibilityLiveRegion={inlineNotice()?.isFailure ? "assertive" : "polite"}
            class="px-3 pt-2"
          >
            <View
              role="button"
              class="px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-700 flex-row items-center gap-2 active:opacity-80"
              onPress={() => inlineNotice.set(null)}
            >
              <If when={Boolean(inlineNotice()?.isFailure)}>
                <View class="w-1.5 h-1.5 rounded-full bg-red-500 shrink-0" />
              </If>
              <Text class="flex-1 text-xs leading-4 text-zinc-100">
                {inlineNotice()?.text ?? ""}
              </Text>
            </View>
          </View>
        </If>

        {/* Interactive Screen Viewport (supports 1x fit & 2x scrollable zoom) */}
        <View
          class="flex-1 items-center justify-center px-2 py-2 overflow-hidden"
          onLayout={(e) => {
            const { width, height } = e.bounds.size;
            if (width > 0 && height > 0) {
              viewportSize.set({ w: width, h: height });
            }
          }}
        >
          <If
            when={Boolean(frame()?.dataUrl) && !imageError()}
            else={
              <View class="px-5 py-4 rounded-2xl bg-zinc-900 border border-zinc-800 max-w-sm items-center gap-2.5">
                <Text class="text-sm font-medium text-zinc-100">
                  {imageError() || frame()?.error ? L("remote.captureUnavailable") : L("remote.connectingScreen")}
                </Text>
                <Text class="text-xs text-zinc-400 text-center">
                  {isSharingOff()
                    ? L("remote.screenOff")
                    : (imageError() ?? frame()?.error ?? L("remote.gestureHint"))}
                </Text>
                <If when={Boolean(imageError() || frame()?.error) && !isSharingOff()}>
                  <View
                    role="button"
                    class="mt-1 min-h-11 px-4 py-2 rounded-full bg-sky-700 items-center justify-center active:scale-95"
                    onPress={handleWakeAndRetry}
                  >
                    <Text class="text-xs font-medium text-white">{L("remote.wakeAndRetry")}</Text>
                  </View>
                </If>
              </View>
            }
          >
            <If
              when={zoomed()}
              else={
                <View
                  role="button"
                  accessibilityLabel={L("a11y.remoteDesktopScreen")}
                  class="relative rounded-lg overflow-hidden bg-black border border-zinc-800"
                  style={fitBoxStyle()}
                  onLayout={(e) => {
                    if (e.bounds.size.width > 0 && e.bounds.size.height > 0) {
                      canvasSize.set({ w: e.bounds.size.width, h: e.bounds.size.height });
                    }
                  }}
                  onPress={handleScreenPress}
                  onLongPress={handleScreenLongPress}
                  onPinchEnd={(e) => {
                    if (e.scale > 1.15) {
                      zoomScale.set(e.scale > 1.8 ? 2 : 1.5);
                    }
                  }}
                >
                  {/* True onLoad-gated double buffering + fadeDuration=0 prevents Android 300ms black-fade */}
                  <If when={Boolean(slotAUrl())}>
                    <Image
                      src={slotAUrl()}
                      fadeDuration={0}
                      class="absolute inset-0 w-full h-full"
                      style={{
                        objectFit: "contain",
                        zIndex: visibleSlot() === 0 ? 2 : 1,
                        opacity: visibleSlot() === 0 ? 1 : 0,
                      }}
                      onLoad={() => handleSlotLoaded(0)}
                      onError={(e) => handleSlotError(0, e.message)}
                    />
                  </If>
                  <If when={Boolean(slotBUrl())}>
                    <Image
                      src={slotBUrl()}
                      fadeDuration={0}
                      class="absolute inset-0 w-full h-full"
                      style={{
                        objectFit: "contain",
                        zIndex: visibleSlot() === 1 ? 2 : 1,
                        opacity: visibleSlot() === 1 ? 1 : 0,
                      }}
                      onLoad={() => handleSlotLoaded(1)}
                      onError={(e) => handleSlotError(1, e.message)}
                    />
                  </If>
                  <If when={Boolean(tapMarker())}>
                    <View
                      class={`absolute w-7 h-7 rounded-full border-2 ${
                        tapMarker()?.right
                          ? "border-amber-400 bg-amber-400/25"
                          : "border-sky-400 bg-sky-400/25"
                      }`}
                      style={{
                        left: Math.max(0, (tapMarker()?.x ?? 0) - 14),
                        top: Math.max(0, (tapMarker()?.y ?? 0) - 14),
                        pointerEvents: "none",
                      }}
                    />
                  </If>
                </View>
              }
            >
              <Scroll horizontal class="w-full flex-1">
                <Scroll class="flex-1">
                  <View
                    role="button"
                    accessibilityLabel={L("a11y.remoteDesktopScreenZoomed")}
                    class="relative rounded-lg overflow-hidden bg-black border border-zinc-800"
                    style={zoomedBoxStyle()}
                    onLayout={(e) => {
                      if (e.bounds.size.width > 0 && e.bounds.size.height > 0) {
                        canvasSize.set({ w: e.bounds.size.width, h: e.bounds.size.height });
                      }
                    }}
                    onPress={handleScreenPress}
                    onLongPress={handleScreenLongPress}
                    onPinchEnd={(e) => {
                      if (e.scale < 0.88) {
                        zoomScale.set(zoomScale() >= 3 ? 2 : 1);
                      } else if (e.scale > 1.2) {
                        zoomScale.set(zoomScale() < 2 ? 2 : 3);
                      }
                    }}
                  >
                    {/* True onLoad-gated double buffering + fadeDuration=0 prevents Android 300ms black-fade */}
                  <If when={Boolean(slotAUrl())}>
                    <Image
                      src={slotAUrl()}
                      fadeDuration={0}
                      class="absolute inset-0 w-full h-full"
                      style={{
                        objectFit: "contain",
                        zIndex: visibleSlot() === 0 ? 2 : 1,
                        opacity: visibleSlot() === 0 ? 1 : 0,
                      }}
                      onLoad={() => handleSlotLoaded(0)}
                      onError={(e) => handleSlotError(0, e.message)}
                    />
                  </If>
                  <If when={Boolean(slotBUrl())}>
                    <Image
                      src={slotBUrl()}
                      fadeDuration={0}
                      class="absolute inset-0 w-full h-full"
                      style={{
                        objectFit: "contain",
                        zIndex: visibleSlot() === 1 ? 2 : 1,
                        opacity: visibleSlot() === 1 ? 1 : 0,
                      }}
                      onLoad={() => handleSlotLoaded(1)}
                      onError={(e) => handleSlotError(1, e.message)}
                    />
                  </If>
                    <If when={Boolean(tapMarker())}>
                      <View
                        class={`absolute w-7 h-7 rounded-full border-2 ${
                          tapMarker()?.right
                            ? "border-amber-400 bg-amber-400/25"
                            : "border-sky-400 bg-sky-400/25"
                        }`}
                        style={{
                          left: Math.max(0, (tapMarker()?.x ?? 0) - 14),
                          top: Math.max(0, (tapMarker()?.y ?? 0) - 14),
                          pointerEvents: "none",
                        }}
                      />
                    </If>
                  </View>
                </Scroll>
              </Scroll>
            </If>
          </If>

          <If when={Boolean(frame()?.dataUrl) && !zoomed() && keyboardFrame().height === 0}>
            <Text class="text-xs text-zinc-400 mt-2">{L("remote.gestureHint")}</Text>
          </If>
        </View>

        {/* Bottom Quick Keys & Remote Keyboard Bar (extends edge-to-edge into home-indicator inset) */}
        <View
          class="border-t border-zinc-800/90 bg-zinc-900/95 px-3 pt-2 flex-col gap-2"
          style={{ paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom, 10) }}
        >
          <Scroll horizontal>
            <View class="flex-row items-center gap-1.5">
              <View
                role="button"
                class="h-11 px-3 rounded-lg bg-zinc-800 border border-zinc-700/80 items-center justify-center active:scale-95"
                onPress={() => requestManualSnapshot()}
              >
                <Text class="text-xs font-medium text-zinc-200">{L("remote.sync")}</Text>
              </View>
              <View
                role="button"
                class="h-11 px-3 rounded-lg bg-zinc-800 border border-zinc-700/80 items-center justify-center active:scale-95"
                onPress={() => {
                  triggerInput({ action: "scroll", dy: 5 });
                }}
              >
                <Text class="text-xs font-medium text-zinc-200">{L("remote.scrollUp")}</Text>
              </View>
              <View
                role="button"
                class="h-11 px-3 rounded-lg bg-zinc-800 border border-zinc-700/80 items-center justify-center active:scale-95"
                onPress={() => {
                  triggerInput({ action: "scroll", dy: -5 });
                }}
              >
                <Text class="text-xs font-medium text-zinc-200">{L("remote.scrollDown")}</Text>
              </View>
              <Each of={quickKeys()} key={(k) => k.label}>
                {(item) => (
                  <View
                    role="button"
                    accessibilityLabel={item().a11yLabel}
                    class="h-11 px-3 rounded-lg bg-zinc-800 border border-zinc-700/80 items-center justify-center active:scale-95"
                    onPress={() => {
                      triggerInput({
                        action: "key",
                        key: item().key,
                        modifiers: item().modifiers,
                      });
                    }}
                  >
                    <Text class="text-xs font-medium text-zinc-200">{item().label}</Text>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>

          <View class="flex-row items-center gap-2">
            <View
              role="button"
              accessibilityLabel={L("remote.passwordModeToggle")}
              accessibilityState={{ selected: passwordMode() }}
              class={`w-11 h-11 rounded-lg border items-center justify-center active:scale-95 transition-all shrink-0 ${
                passwordMode()
                  ? "bg-amber-500/20 border-amber-500/60"
                  : "bg-zinc-800 border-zinc-700/80"
              }`}
              onPress={() => {
                if (passwordMode()) {
                  batch(() => {
                    textDraft.set("");
                    passwordMode.set(false);
                  });
                } else {
                  passwordMode.set(true);
                }
              }}
            >
              <Icon name="lock" size={15} tone={passwordMode() ? "foreground" : "muted"} />
            </View>
            <Input
              ref={(el: InputRef) => {
                remoteInputRef = el;
              }}
              accessibilityLabel={
                passwordMode() ? L("remote.passwordPlaceholder") : L("remote.typePlaceholder")
              }
              class="flex-1 h-11 px-3 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100 placeholder:text-muted-foreground"
              placeholder={
                passwordMode() ? L("remote.passwordPlaceholder") : L("remote.typePlaceholder")
              }
              masked={passwordMode()}
              value={textDraft()}
              onChange={(e) => textDraft.set(e.value)}
              onSubmit={sendTypedText}
            />
            <If when={keyboardFrame().height > 0}>
              <View
                role="button"
                accessibilityLabel={L("a11y.dismissKeyboard")}
                class="w-11 h-11 rounded-lg bg-zinc-800 border border-zinc-700/80 items-center justify-center active:scale-95 shrink-0"
                onPress={() => remoteInputRef?.blur()}
              >
                <Icon name="chevron-down" size={16} tone="foreground" />
              </View>
            </If>
            <View
              role="button"
              accessibilityState={{ disabled: !textDraft() }}
              class={`h-11 px-3.5 rounded-lg items-center justify-center active:scale-95 shrink-0 ${
                passwordMode() ? "bg-amber-700" : "bg-sky-700"
              } ${textDraft() ? "" : "opacity-40"}`}
              onPress={() => {
                if (textDraft()) void sendTypedText();
              }}
            >
              <Text class="text-xs font-medium text-white">
                {passwordMode() ? L("remote.unlockSend") : L("remote.send")}
              </Text>
            </View>
          </View>
        </View>
      </If>
    </Dialog>
  );
}
