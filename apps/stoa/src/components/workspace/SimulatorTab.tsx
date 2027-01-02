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
import { Input } from "nsh/base";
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

export interface SimulatorTabProps {
  locale: () => Locale;
  simulatorEnabled: () => boolean;
  onToggleSimulator: () => void;
  onNotice: ShowNotice;
}

/**
 * Interactive WYSIWYG local iOS Simulator / Android Emulator panel inside the
 * desktop right dock. Shows live frames updated by AI actions and supports direct
 * click-to-tap, scrolling, hardware buttons, and Unicode text input.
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
    const dev = activeDevice();
    if (!isLive || !isActive || !dev || dev.state !== "booted") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      if (cancelled) return;
      await captureSimulatorScreenshot(dev.id).catch(() => undefined);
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

  // Tick every 500ms only while an action overlay badge is visible (< 2.5s old)
  effect(() => {
    const act = simulatorLastAction();
    if (!act) return;
    nowTick.set(Date.now());
    const t = setInterval(() => nowTick.set(Date.now()), 500);
    const stop = setTimeout(() => clearInterval(t), 2800);
    cleanup(() => {
      clearInterval(t);
      clearTimeout(stop);
    });
  });

  const visibleAction = computed(() => {
    const act = simulatorLastAction();
    if (!act) return null;
    return nowTick() - act.ts < 2500 ? act : null;
  });

  const canvasBox = computed(() => {
    const vp = viewport();
    const f = simulatorFrame();
    const ratio = f && f.width > 0 && f.height > 0 ? f.width / f.height : 9 / 19.5;
    const availW = Math.max(0, vp.w - 24);
    const availH = Math.max(0, vp.h - 24);
    if (availW > 0 && availH > 0) {
      const w = Math.min(availW, availH * ratio);
      const h = w / ratio;
      return { w: Math.round(w), h: Math.round(h) };
    }
    return { w: 220, h: Math.round(220 / ratio) };
  });

  const handleBoot = () => {
    const dev = activeDevice();
    void bootSimulatorDevice(dev?.id)
      .then(async (booted) => {
        await captureSimulatorScreenshot(booted.id).catch(() => undefined);
        props.onNotice(L("simulator.bootedNotice", { name: booted.name }));
      })
      .catch((err) => {
        props.onNotice(err instanceof Error ? err.message : String(err), true);
      });
  };

  const runInteraction = (fn: () => Promise<unknown>) => {
    const dev = activeDevice();
    if (!dev || dev.state !== "booted") return;
    void fn()
      .then(() => {
        setTimeout(() => void captureSimulatorScreenshot(dev.id).catch(() => undefined), 280);
      })
      .catch((err) => {
        props.onNotice(err instanceof Error ? err.message : String(err), true);
      });
  };

  const handleCanvasPress = (e: PressEvent) => {
    const box = canvasBox();
    const dev = activeDevice();
    if (!dev || dev.state !== "booted" || box.w <= 0 || box.h <= 0) return;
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

  return (
    <View class="flex-1 flex-col">
      {/* Device Header & Controls */}
      <View class="px-3 py-2 border-b border-border flex-col gap-2">
        <View class="flex-row items-center justify-between gap-2">
          <View
            role="button"
            class="flex-1 min-w-0 flex-row items-center gap-1.5 py-0.5 rounded-md hover:bg-muted/60"
            onPress={() => devicePickerOpen.update((v) => !v)}
          >
            <View
              class={`w-2 h-2 rounded-full shrink-0 ${
                activeDevice()?.state === "booted" ? "bg-emerald-500" : "bg-muted-foreground/40"
              }`}
            />
            <Text class="text-xs font-medium text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
              {activeDevice()
                ? `${activeDevice()!.name} · ${activeDevice()!.runtime}`
                : L("simulator.noDevices")}
            </Text>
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
                  class={`px-2.5 py-1 rounded-md bg-primary active:scale-95 ${
                    simulatorBusy() || !activeDevice() ? "opacity-50" : ""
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
                class={`px-2 py-1 rounded-md border active:scale-95 ${
                  liveMode()
                    ? "bg-emerald-600/15 border-emerald-600/40"
                    : "bg-muted/80 border-border"
                }`}
                onPress={() => liveMode.update((v) => !v)}
              >
                <Text
                  class={`text-xs font-medium ${
                    liveMode() ? "text-emerald-700 dark:text-emerald-400" : "text-muted-foreground"
                  }`}
                >
                  {L("remote.liveBtn")}
                </Text>
              </View>
              <View
                role="button"
                accessibilityLabel={L("simulator.refresh")}
                class="w-6 h-6 rounded-md bg-muted/80 hover:bg-muted items-center justify-center active:scale-95"
                onPress={() => void refreshAll(false)}
              >
                <Icon name="rotate-ccw" size={11} tone="foreground" />
              </View>
            </If>
          </View>
        </View>

        {/* Collapsible Device Picker */}
        <If when={devicePickerOpen() && simulatorDevices().length > 0}>
          <Scroll class="max-h-36 rounded-lg bg-background border border-border">
            <View class="p-1 flex-col gap-0.5">
              <Each of={simulatorDevices()} key={(d) => d.id}>
                {(dev) => (
                  <View
                    role="button"
                    class={`px-2 py-1.5 rounded-md flex-row items-center justify-between gap-2 ${
                      activeDevice()?.id === dev().id ? "bg-accent/15" : "hover:bg-muted/70"
                    }`}
                    onPress={() => {
                      simulatorActiveDeviceId.set(dev().id);
                      devicePickerOpen.set(false);
                      if (dev().state === "booted") {
                        void captureSimulatorScreenshot(dev().id).catch(() => undefined);
                      }
                    }}
                  >
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                      <View
                        class={`w-1.5 h-1.5 rounded-full shrink-0 ${
                          dev().state === "booted" ? "bg-emerald-500" : "bg-muted-foreground/40"
                        }`}
                      />
                      <Text class="text-xs text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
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

        {/* One-click AI Enablement Hint */}
        <If when={!props.simulatorEnabled()}>
          <View class="px-2.5 py-1.5 rounded-lg bg-accent/10 border border-accent/25 flex-row items-center justify-between gap-2">
            <Text class="text-xs text-foreground flex-1 min-w-0" style={{ numberOfLines: 2 }}>
              {L("simulator.aiDisabledHint")}
            </Text>
            <View
              role="button"
              class="px-2 py-1 rounded-md bg-primary shrink-0 active:scale-95"
              onPress={props.onToggleSimulator}
            >
              <Text class="text-xs font-medium text-primary-foreground">{L("simulator.enableAiBtn")}</Text>
            </View>
          </View>
        </If>
      </View>

      {/* WYSIWYG Interactive Simulator Screen Viewport */}
      <View
        class="flex-1 items-center justify-center p-3 overflow-hidden"
        onLayout={(e) => {
          const { width, height } = e.bounds.size;
          if (width > 0 && height > 0) viewport.set({ w: width, h: height });
        }}
      >
        <If
          when={Boolean(simulatorFrame()?.dataUrl) && activeDevice()?.state === "booted"}
          else={
            <View class="items-center justify-center px-4 gap-3">
              <View class="w-10 h-10 rounded-2xl bg-muted items-center justify-center">
                <Icon name="monitor" size={18} tone="muted" />
              </View>
              <Text class="text-xs text-muted-foreground text-center leading-5">
                {simulatorLastError() ||
                  (activeDevice()
                    ? L("simulator.bootHint", { name: activeDevice()!.name })
                    : L("simulator.installHint"))}
              </Text>
              <If when={Boolean(activeDevice())}>
                <View
                  role="button"
                  accessibilityState={{ disabled: simulatorBusy() }}
                  class={`px-3.5 py-1.5 rounded-lg bg-primary active:scale-95 ${
                    simulatorBusy() ? "opacity-50" : ""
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
          <View class="flex-col items-center gap-1.5">
            <View
              role="button"
              accessibilityLabel={L("simulator.canvasA11y")}
              class="relative rounded-2xl border border-border bg-zinc-950 shadow-sm overflow-hidden"
              style={{ width: canvasBox().w, height: canvasBox().h }}
              onPress={handleCanvasPress}
            >
              <Image
                src={simulatorFrame()!.dataUrl}
                style={{ width: canvasBox().w, height: canvasBox().h }}
              />
              {/* Live Tap / AI Action Visual Indicator */}
              <If
                when={
                  visibleAction() !== null &&
                  typeof visibleAction()?.nx === "number" &&
                  typeof visibleAction()?.ny === "number"
                }
              >
                <View
                  class="absolute w-7 h-7 rounded-full border-2 border-accent bg-accent/25"
                  style={{
                    left: Math.max(0, Math.round(visibleAction()!.nx! * canvasBox().w) - 14),
                    top: Math.max(0, Math.round(visibleAction()!.ny! * canvasBox().h) - 14),
                    pointerEvents: "none",
                  }}
                />
              </If>
              <If when={Boolean(visibleAction()?.label)}>
                <View
                  class="absolute bottom-2 left-2 right-2 items-center"
                  style={{ pointerEvents: "none" }}
                >
                  <View class="px-2.5 py-1 rounded-full bg-zinc-900/85 border border-zinc-700/80">
                    <Text class="text-xs font-medium text-white" style={{ numberOfLines: 1 }}>
                      {`${visibleAction()!.source === "ai" ? "AI · " : ""}${visibleAction()!.label}`}
                    </Text>
                  </View>
                </View>
              </If>
            </View>
            <Text class="text-xs text-muted-foreground">{L("simulator.tapHint")}</Text>
          </View>
        </If>
      </View>

      {/* Quick Control Bar & Unicode Input */}
      <If when={activeDevice()?.state === "booted"}>
        <View class="px-3 py-2 border-t border-border flex-col gap-2">
          <View class="flex-row flex-wrap items-center gap-1.5">
            <View
              role="button"
              class="px-2 py-1 rounded-md bg-muted/80 hover:bg-muted active:scale-95"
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
              class="px-2 py-1 rounded-md bg-muted/80 hover:bg-muted active:scale-95"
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
              class="px-2 py-1 rounded-md bg-muted/80 hover:bg-muted active:scale-95"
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
              class="px-2 py-1 rounded-md bg-muted/80 hover:bg-muted active:scale-95"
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
              class="px-2 py-1 rounded-md bg-muted/80 hover:bg-muted active:scale-95"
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

          <View class="flex-row items-center gap-1.5">
            <Input
              accessibilityLabel={L("simulator.typePlaceholder")}
              class="flex-1 h-8 px-2.5 rounded-lg bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground"
              placeholder={L("simulator.typePlaceholder")}
              value={textDraft()}
              onChange={(e) => textDraft.set(e.value)}
              onSubmit={handleSendText}
            />
            <View
              role="button"
              accessibilityState={{ disabled: !textDraft() }}
              class={`h-8 px-2.5 rounded-lg bg-primary items-center justify-center active:scale-95 ${
                textDraft() ? "" : "opacity-40"
              }`}
              onPress={handleSendText}
            >
              <Text class="text-xs font-medium text-primary-foreground">{L("common.send")}</Text>
            </View>
          </View>
        </View>
      </If>
    </View>
  );
}
