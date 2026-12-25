import {
  cleanup,
  effect,
  Image,
  keyboardFrame,
  safeArea,
  Scroll,
  signal,
  Text,
  View,
} from "nsh";
import { Input } from "nsh/base";
import type { PressEvent } from "nsh";
import type { Locale } from "../i18n";
import {
  fetchRemoteScreenFrame,
  formatDisplayRemoteHost,
  isRelayRoomUrl,
  sendRemoteScreenControl,
  sendRemoteScreenInput,
  subscribeRemoteScreenFrames,
  type RemoteDesktopConfig,
  type RemoteScreenFrame,
  type RemoteScreenInputPayload,
} from "../remote-client";

export interface RemoteScreenModalProps {
  open: () => boolean;
  locale: () => Locale;
  remoteConfig: () => RemoteDesktopConfig | null;
  onClose: () => void;
  onNotice: (msg: string) => void;
}

const QUICK_KEYS: ReadonlyArray<{
  label: string;
  key: string;
  modifiers?: string[];
}> = [
  { label: "⏎", key: "Enter" },
  { label: "Esc", key: "Escape" },
  { label: "Tab", key: "Tab" },
  { label: "⌫", key: "Backspace" },
  { label: "⌘C", key: "c", modifiers: ["cmd"] },
  { label: "⌘V", key: "v", modifiers: ["cmd"] },
  { label: "⌘Z", key: "z", modifiers: ["cmd"] },
  { label: "↑", key: "ArrowUp" },
  { label: "↓", key: "ArrowDown" },
  { label: "←", key: "ArrowLeft" },
  { label: "→", key: "ArrowRight" },
];

export function RemoteScreenModal(props: RemoteScreenModalProps) {
  const frame = signal<RemoteScreenFrame | null>(null);
  const paused = signal(false);
  const textDraft = signal("");
  const canvasSize = signal<{ w: number; h: number }>({ w: 0, h: 0 });
  const tapMarker = signal<{ x: number; y: number; right?: boolean } | null>(null);
  let lastTapAt = 0;
  let lastTapPos = { x: 0, y: 0 };

  const isZh = () => props.locale() === "zh";

  // Start/stop remote screen streaming cleanly on open/close/pause
  effect(() => {
    const isOpen = props.open();
    const cfg = props.remoteConfig();
    const isPaused = paused();
    if (!isOpen || !cfg) {
      return;
    }

    if (isRelayRoomUrl(cfg.url)) {
      const unsub = subscribeRemoteScreenFrames((next) => {
        if (!paused()) frame.set(next);
      });
      if (!isPaused) {
        sendRemoteScreenControl(cfg, "start");
      } else {
        sendRemoteScreenControl(cfg, "stop");
      }
      cleanup(() => {
        unsub();
        sendRemoteScreenControl(cfg, "stop");
      });
      return;
    }

    // LAN Wi-Fi direct mode: poll `/stoa/v1/screen/frame` only while open & unpaused
    if (isPaused) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const pullLoop = async () => {
      if (cancelled) return;
      try {
        const next = await fetchRemoteScreenFrame(cfg);
        if (!cancelled) frame.set(next);
      } catch (err) {
        if (!cancelled) {
          frame.set({
            dataUrl: frame()?.dataUrl ?? "",
            width: frame()?.width ?? 0,
            height: frame()?.height ?? 0,
            ts: Date.now(),
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
      if (!cancelled) {
        timer = setTimeout(() => void pullLoop(), 800);
      }
    };
    void pullLoop();
    cleanup(() => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    });
  });

  const triggerInput = (payload: RemoteScreenInputPayload) => {
    const cfg = props.remoteConfig();
    if (!cfg) return;
    void sendRemoteScreenInput(cfg, payload)
      .then((res) => {
        if (!res.ok && res.error) {
          props.onNotice(res.error);
        } else if (!isRelayRoomUrl(cfg.url) && !paused()) {
          // Fast refresh on LAN after tap/input
          setTimeout(() => {
            void fetchRemoteScreenFrame(cfg)
              .then((next) => frame.set(next))
              .catch(() => undefined);
          }, 220);
        }
      })
      .catch((err) => {
        props.onNotice(err instanceof Error ? err.message : String(err));
      });
  };

  const showTapFeedback = (x: number, y: number, right = false) => {
    tapMarker.set({ x, y, right });
    setTimeout(() => {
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
    const isDouble =
      e.clickCount >= 2 ||
      (now - lastTapAt < 320 &&
        Math.abs(lx - lastTapPos.x) < 28 &&
        Math.abs(ly - lastTapPos.y) < 28);
    lastTapAt = now;
    lastTapPos = { x: lx, y: ly };
    showTapFeedback(lx, ly, false);
    triggerInput({ action: isDouble ? "double_click" : "click", x: nx, y: ny });
  };

  const handleScreenLongPress = (e: PressEvent) => {
    const size = canvasSize();
    if (size.w <= 0 || size.h <= 0) return;
    const lx = Math.max(0, Math.min(size.w, e.position.x));
    const ly = Math.max(0, Math.min(size.h, e.position.y));
    showTapFeedback(lx, ly, true);
    triggerInput({ action: "right_click", x: lx / size.w, y: ly / size.h });
  };

  const sendTypedText = () => {
    const text = textDraft();
    if (!text) return;
    textDraft.set("");
    triggerInput({ action: "type", text });
  };

  const requestManualSnapshot = () => {
    const cfg = props.remoteConfig();
    if (!cfg) return;
    if (isRelayRoomUrl(cfg.url)) {
      sendRemoteScreenControl(cfg, "snapshot");
    } else {
      void fetchRemoteScreenFrame(cfg)
        .then((next) => frame.set(next))
        .catch(() => undefined);
    }
  };

  const displayHost = () => {
    const cfg = props.remoteConfig();
    return cfg ? formatDisplayRemoteHost(cfg.url).host : "";
  };

  return (
    <If when={props.open()}>
      <View
        class="absolute inset-0 z-50 bg-zinc-950 flex-col"
        style={{
          paddingTop: Math.max(safeArea().top, 14),
          paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom),
        }}
      >
        {/* Top Remote Control Header */}
        <View class="px-3 py-2 border-b border-zinc-800/90 flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2 flex-1 min-w-0">
            <View
              class={`w-2 h-2 rounded-full ${
                paused()
                  ? "bg-amber-400"
                  : frame()?.dataUrl
                    ? "bg-emerald-400"
                    : "bg-zinc-500"
              }`}
            />
            <View class="flex-col min-w-0">
              <Text class="text-xs font-medium text-zinc-100">
                {isZh() ? "远程桌面" : "Remote Screen"}
                {frame()?.width ? ` · ${frame()!.width}×${frame()!.height}` : ""}
              </Text>
              <Text class="text-[10px] text-zinc-400">{displayHost()}</Text>
            </View>
          </View>

          <View class="flex-row items-center gap-1.5">
            <View
              role="button"
              class="px-2 py-1 rounded-md bg-zinc-800 active:scale-95"
              onPress={() => triggerInput({ action: "scroll", dy: 5 })}
            >
              <Text class="text-[11px] text-zinc-200">↑</Text>
            </View>
            <View
              role="button"
              class="px-2 py-1 rounded-md bg-zinc-800 active:scale-95"
              onPress={() => triggerInput({ action: "scroll", dy: -5 })}
            >
              <Text class="text-[11px] text-zinc-200">↓</Text>
            </View>
            <View
              role="button"
              class="px-2 py-1 rounded-md bg-zinc-800 active:scale-95"
              onPress={requestManualSnapshot}
            >
              <Text class="text-[11px] text-zinc-200">{isZh() ? "刷新" : "Sync"}</Text>
            </View>
            <View
              role="button"
              class="px-2 py-1 rounded-md bg-zinc-800 active:scale-95"
              onPress={() => paused.update((v) => !v)}
            >
              <Text class="text-[11px] text-zinc-200">
                {paused() ? (isZh() ? "继续" : "Play") : isZh() ? "暂停" : "Pause"}
              </Text>
            </View>
            <View
              role="button"
              class="px-2.5 py-1 rounded-md bg-zinc-700 active:scale-95"
              onPress={props.onClose}
            >
              <Text class="text-[11px] font-medium text-white">
                {isZh() ? "关闭" : "Done"}
              </Text>
            </View>
          </View>
        </View>

        {/* Interactive Screen Viewport */}
        <View class="flex-1 items-center justify-center px-2 py-2 overflow-hidden">
          <If
            when={Boolean(frame()?.dataUrl)}
            else={
              <View class="px-5 py-4 rounded-2xl bg-zinc-900 border border-zinc-800 max-w-sm items-center gap-2">
                <Text class="text-sm font-medium text-zinc-100">
                  {frame()?.error
                    ? isZh()
                      ? "无法获取桌面画面"
                      : "Screen Capture Unavailable"
                    : isZh()
                      ? "正在连接 Mac 屏幕…"
                      : "Connecting to Mac screen…"}
                </Text>
                <Text class="text-xs text-zinc-400 text-center">
                  {frame()?.error ??
                    (isZh()
                      ? "轻点左键 · 双击双击 · 长按右键"
                      : "Tap to click · Double-tap · Long-press for right-click")}
                </Text>
              </View>
            }
          >
            <View
              role="button"
              accessibilityLabel="Remote desktop screen"
              class="w-full relative rounded-lg overflow-hidden bg-black border border-zinc-800"
              style={{
                aspectRatio:
                  frame()?.width && frame()?.height
                    ? frame()!.width / frame()!.height
                    : 16 / 10,
              }}
              onLayout={(e) => {
                if (e.bounds.size.width > 0 && e.bounds.size.height > 0) {
                  canvasSize.set({ w: e.bounds.size.width, h: e.bounds.size.height });
                }
              }}
              onPress={handleScreenPress}
              onLongPress={handleScreenLongPress}
            >
              <Image src={frame()!.dataUrl} class="w-full h-full" />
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
          </If>

          <If when={Boolean(frame()?.dataUrl)}>
            <Text class="text-[10.5px] text-zinc-500 mt-2">
              {isZh()
                ? "轻点 = 左键 · 双击 = 双击 · 长按 = 右键"
                : "Tap = Click · Double-tap = Double-click · Long-press = Right-click"}
            </Text>
          </If>
        </View>

        {/* Bottom Quick Keys & Remote Keyboard Bar */}
        <View class="border-t border-zinc-800/90 bg-zinc-900/95 px-3 pt-2 pb-2.5 flex-col gap-2">
          <Scroll horizontal>
            <View class="flex-row items-center gap-1.5">
              <Each of={QUICK_KEYS} key={(k) => k.label}>
                {(item) => (
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-md bg-zinc-800 border border-zinc-700/80 active:scale-95"
                    onPress={() =>
                      triggerInput({
                        action: "key",
                        key: item().key,
                        modifiers: item().modifiers,
                      })
                    }
                  >
                    <Text class="text-[11px] font-medium text-zinc-200">{item().label}</Text>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>

          <View class="flex-row items-center gap-2">
            <Input
              class="flex-1 px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-700 text-xs text-zinc-100"
              placeholder={
                isZh() ? "输入文字发送到 Mac 当前光标处…" : "Type text to send to Mac cursor…"
              }
              value={textDraft()}
              onChange={(e) => textDraft.set(e.value)}
              onSubmit={sendTypedText}
            />
            <View
              role="button"
              class="px-3.5 py-1.5 rounded-lg bg-sky-500 active:scale-95"
              onPress={sendTypedText}
            >
              <Text class="text-xs font-medium text-white">{isZh() ? "发送" : "Send"}</Text>
            </View>
          </View>
        </View>
      </View>
    </If>
  );
}
