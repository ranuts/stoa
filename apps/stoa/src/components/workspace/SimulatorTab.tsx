import type { ShowNotice } from "../../notice-duration";
import {
  cleanup,
  computed,
  effect,
  Image,
  lifecycle,
  type PressEvent,
  Scroll,
  signal,
  Text,
  View,
} from "nsh";
import { Input, Tooltip } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../../i18n";
import {
  bootSimulatorDevice,
  captureSimulatorScreenshot,
  listSimulatorDevices,
  pressSimulatorButton,
  simulatorActiveDeviceId,
  simulatorBusy,
  simulatorDevices,
  simulatorFrame,
  simulatorLastAction,
  simulatorLastError,
  swipeSimulator,
  tapSimulator,
  typeIntoSimulator,
} from "../../simulator";
import { Icon } from "../Icon";
import { LiveDot } from "../ui/Enter";
import { GLASS_PILL_STYLE, glassClusterClass } from "../ui/glass";

export interface SimulatorTabProps {
  locale: () => Locale;
  simulatorEnabled: () => boolean;
  onToggleSimulator: () => void;
  onNotice: ShowNotice;
}

/**
 * Interactive WYSIWYG local iOS Simulator / Android Emulator preview pane inside
 * the desktop right dock. Follows Claude Desktop's calm, canvas-first Preview
 * language: minimal header bar, framed interactive viewport, floating status
 * pill during AI actions, and a composer-matched footer for direct control.
 */
export function SimulatorTab(props: SimulatorTabProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const liveMode = signal(true);
  const darkPreview = signal(false);
  const textDraft = signal("");
  const viewport = signal({ w: 0, h: 0 });
  const nowTick = signal(Date.now());
  const devicePickerOpen = signal(false);

  const activeDevice = computed(() => {
    const id = simulatorActiveDeviceId();
    const list = simulatorDevices();
    return list.find((d) => d.id === id) ?? list.find((d) => d.state === "booted") ?? list[0] ?? null;
  });
  // Primitive key so live polling effect never resets on array/object identity churn
  const activeBootedId = computed(() => {
    const dev = activeDevice();
    return dev && dev.state === "booted" ? dev.id : null;
  });

  const refreshAll = async (silent = false) => {
    try {
      const list = await listSimulatorDevices();
      const target =
        list.find((d) => d.id === simulatorActiveDeviceId()) ??
        list.find((d) => d.state === "booted") ??
        list[0] ??
        null;
      if (target && target.state === "booted") {
        await captureSimulatorScreenshot(target.id);
      }
    } catch (err) {
      if (!silent) {
        props.onNotice(err instanceof Error ? err.message : String(err), true);
      }
    }
  };

  // Load devices & initial frame when panel mounts
  effect(() => {
    void refreshAll(true);
  });

  // Live 1.5s refresh while Live mode is on, window is active, and a device is booted
  effect(() => {
    const isLive = liveMode();
    const isActive = lifecycle() === "active";
    const devId = activeBootedId();
    if (!isLive || !isActive || !devId) return;
    let cancelled = false;
    let inFlight = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        await captureSimulatorScreenshot(devId, { background: true }).catch(() => undefined);
      } finally {
        inFlight = false;
      }
      if (!cancelled) {
        timer = setTimeout(() => void tick(), 1500);
      }
    };
    timer = setTimeout(() => void tick(), 1200);
    cleanup(() => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    });
  });

  // Tick every 500ms only while an action overlay badge is visible (< 2.8s old)
  effect(() => {
    const act = simulatorLastAction();
    if (!act) return;
    nowTick.set(Date.now());
    const t = setInterval(() => nowTick.set(Date.now()), 500);
    const stop = setTimeout(() => clearInterval(t), 3100);
    cleanup(() => {
      clearInterval(t);
      clearTimeout(stop);
    });
  });

  const visibleAction = computed(() => {
    const act = simulatorLastAction();
    if (!act) return null;
    return nowTick() - act.ts < 2800 ? act : null;
  });

  const canvasBox = computed(() => {
    const vp = viewport();
    const f = simulatorFrame();
    const ratio = f && f.width > 0 && f.height > 0 ? f.width / f.height : 9 / 19.5;
    // Leave generous calm breathing room around the device bezel + tap hint
    const availW = Math.max(0, vp.w - 40);
    const availH = Math.max(0, vp.h - 80);
    if (availW > 0 && availH > 0) {
      const w = Math.min(availW, availH * ratio);
      const h = w / ratio;
      return { w: Math.round(w), h: Math.round(h) };
    }
    return { w: 220, h: Math.round(220 / ratio) };
  });

  const handleBoot = () => {
    if (simulatorBusy()) return;
    const dev = activeDevice();
    if (!dev) return;
    void bootSimulatorDevice(dev.id)
      .then(async (booted) => {
        await captureSimulatorScreenshot(booted.id).catch(() => undefined);
        props.onNotice(L("simulator.bootedNotice", { name: booted.name }));
      })
      .catch((err) => {
        props.onNotice(err instanceof Error ? err.message : String(err), true);
      });
  };

  const pendingInteractionTimers = new Set<ReturnType<typeof setTimeout>>();
  effect(() => {
    void activeBootedId();
    for (const t of pendingInteractionTimers) clearTimeout(t);
    pendingInteractionTimers.clear();
    cleanup(() => {
      for (const t of pendingInteractionTimers) clearTimeout(t);
      pendingInteractionTimers.clear();
    });
  });

  const runInteraction = (fn: () => Promise<unknown>) => {
    const dev = activeDevice();
    if (!dev || dev.state !== "booted") return;
    const targetId = dev.id;
    void fn()
      .then(() => {
        const timer = setTimeout(() => {
          pendingInteractionTimers.delete(timer);
          if (activeDevice()?.id !== targetId) return;
          void captureSimulatorScreenshot(targetId, { background: true }).catch(() => undefined);
        }, 280);
        pendingInteractionTimers.add(timer);
      })
      .catch((err) => {
        props.onNotice(err instanceof Error ? err.message : String(err), true);
      });
  };

  const matchingFrame = computed(() => {
    const f = simulatorFrame();
    const dev = activeDevice();
    return f && dev && dev.state === "booted" && f.deviceId === dev.id ? f : null;
  });

  const handleCanvasPress = (e: PressEvent) => {
    const box = canvasBox();
    const dev = activeDevice();
    if (!matchingFrame() || !dev || dev.state !== "booted" || box.w <= 0 || box.h <= 0) return;
    const nx = Math.max(0.005, Math.min(0.995, e.position.x / box.w));
    const ny = Math.max(0.005, Math.min(0.995, e.position.y / box.h));
    runInteraction(() => tapSimulator({ deviceId: dev.id, x: nx, y: ny, source: "user" }));
  };

  const handleSendText = () => {
    const text = textDraft();
    const dev = activeDevice();
    if (!text || !dev || dev.state !== "booted") return;
    textDraft.set("");
    runInteraction(() => typeIntoSimulator({ deviceId: dev.id, text, submit: true, source: "user" }));
  };

  const controlPill =
    "h-7 px-2.5 rounded-lg bg-card border border-border/80 hover:bg-muted items-center justify-center active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring";

  return (
    <View class="flex-1 flex-col bg-card">
      {/* Minimal Claude Desktop-style Device Header */}
      <View class="px-3 py-2 border-b border-border/70 flex-col gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <View
            role="button"
            class="flex-1 min-w-0 px-2 py-1 -ml-1 rounded-lg hover:bg-muted/70 flex-row items-center gap-2 transition-colors"
            onPress={() => devicePickerOpen.update((v) => !v)}
          >
            <View
              class={`w-2 h-2 rounded-full shrink-0 ${
                activeDevice()?.state === "booted" ? "bg-emerald-500" : "bg-muted-foreground/40"
              }`}
            />
            <Text class="text-xs font-medium text-foreground shrink min-w-0" style={{ numberOfLines: 1 }}>
              {activeDevice() ? activeDevice()!.name : L("simulator.noDevices")}
            </Text>
            <If when={Boolean(activeDevice()?.runtime)}>
              <Text class="text-xs text-muted-foreground shrink-0">{activeDevice()!.runtime}</Text>
            </If>
            <If when={simulatorDevices().length > 1}>
              <Icon name={devicePickerOpen() ? "chevron-down" : "chevron-right"} size={11} tone="muted" />
            </If>
          </View>

          <View class="flex-row items-center gap-1 shrink-0">
            <If
              when={activeDevice()?.state === "booted"}
              else={
                <View
                  role="button"
                  accessibilityState={{ disabled: simulatorBusy() || !activeDevice() }}
                  class={`h-7 px-3 rounded-lg bg-primary items-center justify-center active:scale-95 transition-opacity ${
                    simulatorBusy() || !activeDevice() ? "opacity-50" : "hover:opacity-90"
                  }`}
                  onPress={handleBoot}
                >
                  <Text class="text-xs font-medium text-primary-foreground">
                    {simulatorBusy() ? L("common.starting") : L("simulator.bootBtn")}
                  </Text>
                </View>
              }
            >
              <View
                role="button"
                accessibilityState={{ selected: liveMode() }}
                class={`h-7 px-2.5 rounded-lg border flex-row items-center gap-1.5 active:scale-95 transition-colors ${
                  liveMode()
                    ? "bg-card border-border text-foreground"
                    : "bg-transparent border-transparent hover:bg-muted/70"
                }`}
                onPress={() => liveMode.update((v) => !v)}
              >
                <View
                  class={`w-1.5 h-1.5 rounded-full ${
                    liveMode() ? "bg-emerald-500" : "bg-muted-foreground/40"
                  }`}
                />
                <Text
                  class={`text-xs font-medium ${
                    liveMode() ? "text-foreground" : "text-muted-foreground"
                  }`}
                >
                  {liveMode() ? L("simulator.livePill") : L("simulator.pausedPill")}
                </Text>
              </View>
              <View
                role="button"
                accessibilityLabel={L("simulator.refresh")}
                tooltip={<Tooltip>{L("simulator.refresh")}</Tooltip>}
                class="w-7 h-7 rounded-lg hover:bg-muted items-center justify-center active:scale-95 transition-colors"
                onPress={() => void refreshAll(false)}
              >
                <Icon name="rotate-ccw" size={12} tone="muted" />
              </View>
            </If>
          </View>
        </View>

        {/* Clean Card Popover Device Picker */}
        <If when={devicePickerOpen() && simulatorDevices().length > 0}>
          <Scroll class="max-h-40 rounded-xl bg-card border border-border shadow-sm">
            <View class="p-1 flex-col gap-0.5">
              <Each of={simulatorDevices()} key={(d) => d.id}>
                {(dev) => (
                  <View
                    role="button"
                    class={`px-2.5 py-1.5 rounded-lg flex-row items-center justify-between gap-2 transition-colors ${
                      activeDevice()?.id === dev().id ? "bg-secondary" : "hover:bg-muted/60"
                    }`}
                    onPress={() => {
                      simulatorActiveDeviceId.set(dev().id);
                      devicePickerOpen.set(false);
                      if (dev().state === "booted") {
                        void captureSimulatorScreenshot(dev().id).catch(() => undefined);
                      }
                    }}
                  >
                    <View class="flex-row items-center gap-2 flex-1 min-w-0">
                      <View
                        class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          dev().state === "booted" ? "bg-emerald-500" : "bg-muted-foreground/40"
                        }`}
                      />
                      <Text
                        class={`text-xs flex-1 min-w-0 ${
                          activeDevice()?.id === dev().id
                            ? "font-medium text-foreground"
                            : "text-foreground/85"
                        }`}
                        style={{ numberOfLines: 1 }}
                      >
                        {dev().name}
                      </Text>
                    </View>
                    <Text class="text-xs text-muted-foreground shrink-0">{dev().runtime}</Text>
                  </View>
                )}
              </Each>
            </View>
          </Scroll>
        </If>

        {/* Quiet Inline Note only if user explicitly disabled AI Simulator access */}
        <If when={!props.simulatorEnabled()}>
          <View class="px-2.5 py-1.5 rounded-xl bg-secondary border border-border/70 flex-row items-center justify-between gap-2">
            <Text class="text-xs text-muted-foreground flex-1 min-w-0" style={{ numberOfLines: 2 }}>
              {L("simulator.aiDisabledHint")}
            </Text>
            <View
              role="button"
              class="h-6 px-2.5 rounded-lg bg-card border border-border hover:bg-muted items-center justify-center shrink-0 active:scale-95"
              onPress={props.onToggleSimulator}
            >
              <Text class="text-xs font-medium text-foreground">{L("simulator.enableAiBtn")}</Text>
            </View>
          </View>
        </If>
      </View>

      {/* Calm, Canvas-First Interactive Preview Stage */}
      <View
        class="flex-1 bg-secondary/40 items-center justify-center p-4 overflow-hidden relative"
        onLayout={(e) => {
          const { width, height } = e.bounds.size;
          if (width > 0 && height > 0) viewport.set({ w: width, h: height });
        }}
      >
        <If
          when={Boolean(matchingFrame()?.dataUrl)}
          else={
            <View class="items-center justify-center px-5 gap-3 max-w-xs">
              <View class="w-11 h-11 rounded-2xl bg-card border border-border shadow-xs items-center justify-center">
                <Icon name="monitor" size={18} tone="muted" />
              </View>
              <Text class="text-xs text-muted-foreground text-center leading-5">
                {simulatorLastError() ||
                  (activeDevice()
                    ? L("simulator.bootHint", { name: activeDevice()!.name })
                    : L("simulator.installHint"))}
              </Text>
              <If
                when={Boolean(activeDevice())}
                else={
                  <View
                    role="button"
                    class="h-8 px-3 rounded-xl bg-card border border-border hover:bg-muted items-center justify-center active:scale-95"
                    onPress={() => void refreshAll(false)}
                  >
                    <Text class="text-xs font-medium text-foreground">{L("simulator.refreshDevices")}</Text>
                  </View>
                }
              >
                <View
                  role="button"
                  accessibilityState={{ disabled: simulatorBusy() }}
                  class={`h-8 px-4 rounded-xl bg-primary items-center justify-center active:scale-95 transition-opacity ${
                    simulatorBusy() ? "opacity-50" : "hover:opacity-90"
                  }`}
                  onPress={handleBoot}
                >
                  <Text class="text-xs font-medium text-primary-foreground">
                    {simulatorBusy() ? L("common.starting") : L("simulator.bootAndPreview")}
                  </Text>
                </View>
              </If>
            </View>
          }
        >
          <View class="flex-col items-center gap-2.5">
            {/* Refined Hardware Bezel Frame */}
            <View class="p-1.5 rounded-3xl bg-zinc-950 border border-border shadow-md">
              <View
                role="button"
                accessibilityLabel={L("simulator.canvasA11y")}
                class="relative rounded-2xl bg-zinc-950 overflow-hidden"
                style={{ width: canvasBox().w, height: canvasBox().h }}
                onPress={handleCanvasPress}
              >
                <Image
                  src={matchingFrame()?.dataUrl ?? ""}
                  style={{ width: canvasBox().w, height: canvasBox().h }}
                />
                {/* Crisp Tap Location Ring */}
                <If
                  when={
                    visibleAction() !== null &&
                    typeof visibleAction()?.nx === "number" &&
                    typeof visibleAction()?.ny === "number"
                  }
                >
                  <View
                    class="absolute w-7 h-7 rounded-full border-2 border-accent bg-accent/20"
                    style={{
                      left: Math.max(0, Math.round(visibleAction()!.nx! * canvasBox().w) - 14),
                      top: Math.max(0, Math.round(visibleAction()!.ny! * canvasBox().h) - 14),
                      pointerEvents: "none",
                    }}
                  />
                </If>
                {/* Floating Claude-style Status Pill during AI / User Interaction */}
                <If when={Boolean(visibleAction()?.label)}>
                  <View
                    class="absolute bottom-2.5 left-2.5 right-2.5 items-center"
                    style={{ pointerEvents: "none" }}
                  >
                    <View
                      class={`px-3 py-1 rounded-full shadow-sm flex-row items-center gap-1.5 ${glassClusterClass()}`}
                      style={GLASS_PILL_STYLE}
                    >
                      <If when={visibleAction()!.source === "ai"}>
                        <LiveDot />
                      </If>
                      <Text class="text-xs font-medium text-foreground" style={{ numberOfLines: 1 }}>
                        {visibleAction()!.source === "ai"
                          ? `${L("simulator.aiActing")} · ${visibleAction()!.label}`
                          : visibleAction()!.label}
                      </Text>
                    </View>
                  </View>
                </If>
              </View>
            </View>
            <Text class="text-xs text-muted-foreground">{L("simulator.tapHint")}</Text>
          </View>
        </If>
      </View>

      {/* Clean Claude-style Control & Composer Footer */}
      <If when={activeDevice()?.state === "booted"}>
        <View class="px-3 py-2.5 border-t border-border/70 bg-card flex-col gap-2">
          <View class="flex-row flex-wrap items-center gap-1.5">
            <View
              role="button"
              class={controlPill}
              onPress={() =>
                runInteraction(() =>
                  pressSimulatorButton({ deviceId: activeDevice()?.id, button: "home", source: "user" }),
                )
              }
            >
              <Text class="text-xs text-foreground">{L("simulator.homeBtn")}</Text>
            </View>
            <View
              role="button"
              class={controlPill}
              onPress={() =>
                runInteraction(() =>
                  pressSimulatorButton({ deviceId: activeDevice()?.id, button: "back", source: "user" }),
                )
              }
            >
              <Text class="text-xs text-foreground">{L("simulator.backBtn")}</Text>
            </View>
            <View
              role="button"
              class={controlPill}
              onPress={() =>
                runInteraction(() =>
                  swipeSimulator({ deviceId: activeDevice()?.id, direction: "down", source: "user" }),
                )
              }
            >
              <Text class="text-xs text-foreground">{L("remote.scrollUp")}</Text>
            </View>
            <View
              role="button"
              class={controlPill}
              onPress={() =>
                runInteraction(() =>
                  swipeSimulator({ deviceId: activeDevice()?.id, direction: "up", source: "user" }),
                )
              }
            >
              <Text class="text-xs text-foreground">{L("remote.scrollDown")}</Text>
            </View>
            <View
              role="button"
              class={controlPill}
              onPress={() => {
                const nextDark = !darkPreview();
                darkPreview.set(nextDark);
                runInteraction(() =>
                  pressSimulatorButton({
                    deviceId: activeDevice()?.id,
                    button: nextDark ? "appearance_dark" : "appearance_light",
                    source: "user",
                  }),
                );
              }}
            >
              <Text class="text-xs text-foreground">
                {darkPreview() ? L("common.themeLight") : L("common.themeDark")}
              </Text>
            </View>
          </View>

          <View class="pl-3 pr-1 py-1 rounded-xl bg-card border border-border flex-row items-center gap-1.5">
            <Input
              accessibilityLabel={L("simulator.typePlaceholder")}
              class="flex-1 h-7 bg-transparent text-xs text-foreground placeholder:text-muted-foreground"
              placeholder={L("simulator.typePlaceholder")}
              value={textDraft()}
              onChange={(e) => textDraft.set(e.value)}
              onSubmit={handleSendText}
            />
            <View
              role="button"
              accessibilityLabel={L("common.send")}
              accessibilityState={{ disabled: !textDraft() }}
              class={`w-7 h-7 rounded-full bg-primary items-center justify-center active:scale-95 transition-opacity ${
                textDraft() ? "hover:opacity-90" : "opacity-40"
              }`}
              onPress={handleSendText}
            >
              <Icon name="arrow-up" size={13} tone="primary-foreground" />
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
