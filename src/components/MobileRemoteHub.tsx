import { Clipboard, effect, safeArea, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
import { hapticImpact, hapticSelection } from "../mobile-haptics";
import { formatDisplayRemoteHost, type RemoteDesktopConfig } from "../remote-client";
import { Icon } from "./Icon";
import { ConfirmActionButton } from "./settings/shared";

export interface MobileRemoteHubProps {
  locale: () => Locale;
  devices: () => RemoteDesktopConfig[];
  activeDevice: () => RemoteDesktopConfig | null;
  connected: () => boolean;
  pendingApproval: () => boolean;
  onPairDesktop: (rawLink: string) => void;
  onSelectDevice: (id: string) => void;
  onUnpairDevice: (id?: string) => void;
  onOpenRemoteScreen: () => void;
  onOpenDeviceSwitcher: () => void;
  onGoToChat: () => void;
  onNotice: (msg: string) => void;
  autoExpandManual?: () => boolean;
  onConsumeAutoExpandManual?: () => void;
}

/**
 * First-class Mobile Tab 2 ("Remote" / "远程"):
 * Unifies Desktop pairing (Camera QR + 1-tap clipboard), live connection status,
 * UU-style Remote Screen & Control launch, and multi-desktop management into
 * a single zero-nesting native screen.
 */
export function MobileRemoteHub(props: MobileRemoteHubProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const showManualPair = signal(false);
  const pairInput = signal("");

  effect(() => {
    if (props.autoExpandManual?.()) {
      showManualPair.set(true);
      props.onConsumeAutoExpandManual?.();
    }
  });

  const pasteAndPair = () => {
    hapticImpact("medium");
    void Clipboard.readText().then((raw) => {
      const trimmed = (raw ?? "").trim();
      if (!trimmed) {
        props.onNotice(L("settings.clipboardEmpty"));
        return;
      }
      props.onPairDesktop(trimmed);
    });
  };

  const submitManualPair = () => {
    const v = pairInput().trim();
    if (!v) return;
    hapticImpact("medium");
    props.onPairDesktop(v);
    pairInput.set("");
    showManualPair.set(false);
  };

  const activeInfo = () => {
    const dev = props.activeDevice();
    return dev ? formatDisplayRemoteHost(dev.url) : null;
  };

  return (
    <View class="flex-1 flex-col bg-background">
      {/* Native Mobile Top Header */}
      <View
        class="px-5 pb-3 border-b border-border/50 bg-background"
        style={{ paddingTop: Math.max(safeArea().top, 14) }}
      >
        <View class="h-10 flex-row items-center justify-between gap-2">
          <Text class="text-xl font-semibold text-foreground tracking-tight">
            {L("mobileNav.remoteTitle")}
          </Text>
          <If when={props.devices().length > 1}>
            <View
              role="button"
              class="h-9 px-3 rounded-full bg-secondary border border-border/70 flex-row items-center gap-1.5 active:scale-95 transition-all"
              onPress={() => {
                hapticSelection();
                props.onOpenDeviceSwitcher();
              }}
            >
              <Text class="text-xs font-medium text-foreground">
                {L("remote.switchDevice")}
              </Text>
              <Icon name="chevron-down" size={12} tone="muted" />
            </View>
          </If>
        </View>
      </View>

      <Scroll class="flex-1" contentClass="px-4 py-4 pb-8 flex-col gap-4">
        {/* Pending Approval Alert Banner */}
        <If when={props.pendingApproval()}>
          <View
            role="button"
            class="w-full rounded-2xl bg-amber-500/15 border border-amber-500/40 px-4 py-3.5 flex-row items-center justify-between gap-3 active:opacity-85"
            onPress={() => {
              hapticSelection();
              props.onGoToChat();
            }}
          >
            <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
              <View class="w-2.5 h-2.5 rounded-full bg-amber-500 shrink-0" />
              <Text class="text-sm font-medium text-foreground flex-1" style={{ numberOfLines: 1 }}>
                {L("mobileNav.pendingApprovalBanner")}
              </Text>
            </View>
            <Icon name="chevron-right" size={15} tone="foreground" />
          </View>
        </If>

        <If
          when={props.devices().length > 0}
          else={
            /* Unpaired State: Single-Screen Pairing Hero + Unlocked Capabilities */
            <>
              <View class="w-full rounded-3xl bg-card border border-border/60 p-5 flex-col gap-4">
                <View class="flex-row items-center gap-3">
                  <View class="w-11 h-11 rounded-2xl bg-accent/15 items-center justify-center shrink-0">
                    <Icon name="share" size={20} tone="accent" />
                  </View>
                  <View class="flex-1 min-w-0">
                    <Text class="text-base font-semibold text-foreground">
                      {L("mobileOnboard.desktopTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground mt-0.5">
                      {L("mobileOnboard.desktopSub")}
                    </Text>
                  </View>
                </View>

                <Text class="text-xs text-muted-foreground leading-5">
                  {L("mobileOnboard.cameraQrHint")}
                </Text>

                <View
                  role="button"
                  class="w-full h-12 rounded-full bg-accent items-center justify-center active:opacity-85 transition-all"
                  onPress={pasteAndPair}
                >
                  <Text class="text-sm font-semibold text-white">
                    {L("settings.mobilePastePair")}
                  </Text>
                </View>

                <If
                  when={showManualPair()}
                  else={
                    <View
                      role="button"
                      class="h-9 items-center justify-center active:opacity-70"
                      onPress={() => {
                        hapticSelection();
                        showManualPair.set(true);
                      }}
                    >
                      <Text class="text-xs text-muted-foreground">
                        {L("mobileOnboard.manualPairLink")}
                      </Text>
                    </View>
                  }
                >
                  <View class="flex-row items-center gap-2 pt-1">
                    <Input
                      class="flex-1 h-11 px-3.5 rounded-2xl bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground"
                      placeholder="stoa://pair?url=..."
                      value={pairInput()}
                      onChange={(e) => pairInput.set(e.value)}
                      onSubmit={submitManualPair}
                    />
                    <View
                      role="button"
                      class="h-11 px-4 rounded-2xl bg-secondary border border-border items-center justify-center active:scale-95"
                      onPress={submitManualPair}
                    >
                      <Text class="text-xs font-semibold text-foreground">
                        {L("settings.mobilePairBtn")}
                      </Text>
                    </View>
                  </View>
                </If>
              </View>

              {/* Clear Value Preview: What Connecting Unlocks */}
              <View class="w-full rounded-3xl bg-card border border-border/60 p-4 flex-col gap-3.5">
                <Text class="text-xs font-medium text-muted-foreground px-1">
                  {L("mobileNav.unlocksTitle")}
                </Text>

                <View class="flex-row items-start gap-3 px-1">
                  <View class="w-9 h-9 rounded-xl bg-secondary items-center justify-center shrink-0">
                    <Icon name="terminal" size={16} tone="foreground" />
                  </View>
                  <View class="flex-1 min-w-0">
                    <Text class="text-sm font-medium text-foreground">
                      {L("mobileNav.featureScreenTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground mt-0.5 leading-4">
                      {L("mobileNav.featureScreenDesc")}
                    </Text>
                  </View>
                </View>

                <View class="flex-row items-start gap-3 px-1">
                  <View class="w-9 h-9 rounded-xl bg-secondary items-center justify-center shrink-0">
                    <Icon name="cpu" size={16} tone="foreground" />
                  </View>
                  <View class="flex-1 min-w-0">
                    <Text class="text-sm font-medium text-foreground">
                      {L("mobileNav.featureModelsTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground mt-0.5 leading-4">
                      {L("mobileNav.featureModelsDesc")}
                    </Text>
                  </View>
                </View>

                <View class="flex-row items-start gap-3 px-1">
                  <View class="w-9 h-9 rounded-xl bg-secondary items-center justify-center shrink-0">
                    <Icon name="shield" size={16} tone="foreground" />
                  </View>
                  <View class="flex-1 min-w-0">
                    <Text class="text-sm font-medium text-foreground">
                      {L("mobileNav.featureApproveTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground mt-0.5 leading-4">
                      {L("mobileNav.featureApproveDesc")}
                    </Text>
                  </View>
                </View>
              </View>
            </>
          }
        >
          {/* Paired State: UU-style Remote Control Hub */}
          <View class="w-full rounded-3xl bg-card border border-border/60 p-5 flex-col gap-4">
            <View class="flex-row items-center justify-between gap-3">
              <View class="flex-row items-center gap-3 flex-1 min-w-0">
                <View
                  class={`w-11 h-11 rounded-2xl items-center justify-center shrink-0 ${
                    props.connected() ? "bg-emerald-500/15" : "bg-amber-500/15"
                  }`}
                >
                  <Icon
                    name="terminal"
                    size={20}
                    tone={props.connected() ? "foreground" : "muted"}
                  />
                </View>
                <View class="flex-1 min-w-0">
                  <Text class="text-base font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                    {props.activeDevice()?.name ?? "Desktop"}
                  </Text>
                  <View class="flex-row items-center gap-1.5 mt-0.5">
                    <View
                      class={`w-2 h-2 rounded-full ${
                        props.connected() ? "bg-emerald-500" : "bg-amber-500"
                      }`}
                    />
                    <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {props.connected() ? L("remote.online") : L("remote.offline")}
                      {activeInfo()
                        ? ` · ${activeInfo()!.isRelay ? "5G Relay" : "Wi-Fi"} · ${activeInfo()!.host}`
                        : ""}
                    </Text>
                  </View>
                </View>
              </View>
            </View>

            {/* Primary UU-style Remote Screen CTA */}
            <If
              when={props.connected()}
              else={
                <View class="w-full rounded-2xl bg-secondary/70 px-4 py-3">
                  <Text class="text-xs text-muted-foreground text-center leading-5">
                    {L("mobileNav.reconnectingHint")}
                  </Text>
                </View>
              }
            >
              <View
                role="button"
                class="w-full h-12 rounded-full bg-accent flex-row items-center justify-center gap-2 active:opacity-85 transition-all"
                onPress={() => {
                  hapticImpact("medium");
                  props.onOpenRemoteScreen();
                }}
              >
                <Icon name="terminal" size={16} tone="primary-foreground" />
                <Text class="text-sm font-semibold text-white">
                  {L("mobileOnboard.openRemoteScreenBtn")}
                </Text>
              </View>
            </If>

            <View
              role="button"
              class="w-full h-11 rounded-full bg-secondary border border-border/70 items-center justify-center active:bg-muted transition-all"
              onPress={() => {
                hapticSelection();
                props.onGoToChat();
              }}
            >
              <Text class="text-sm font-medium text-foreground">
                {L("mobileNav.chatWithDesktop")}
              </Text>
            </View>
          </View>

          {/* Paired Devices Management List */}
          <View class="flex-col gap-1.5">
            <Text class="px-2 text-xs font-medium text-muted-foreground">
              {L("mobileNav.pairedDevicesLabel")}
            </Text>
            <View class="rounded-3xl bg-card border border-border/60 overflow-hidden">
              <Each of={props.devices()} key={(d) => d.id}>
                {(dev, idx) => {
                  const isActive = () => props.activeDevice()?.id === dev().id;
                  const info = () => formatDisplayRemoteHost(dev().url);
                  return (
                    <View
                      class={`px-4 min-h-14 py-2.5 flex-row items-center justify-between gap-2 ${
                        idx() < props.devices().length - 1 ? "border-b border-border/50" : ""
                      }`}
                    >
                      <View
                        role="button"
                        class="flex-1 min-w-0 flex-row items-center gap-2.5"
                        onPress={() => {
                          if (!isActive()) {
                            hapticSelection();
                            props.onSelectDevice(dev().id);
                          }
                        }}
                      >
                        <View
                          class={`w-2 h-2 rounded-full shrink-0 ${
                            isActive()
                              ? props.connected()
                                ? "bg-emerald-500"
                                : "bg-amber-500"
                              : "bg-muted-foreground/40"
                          }`}
                        />
                        <View class="flex-1 min-w-0">
                          <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
                            {dev().name}
                          </Text>
                          <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                            {info().isRelay ? "5G Relay" : "Wi-Fi"} · {info().host}
                          </Text>
                        </View>
                      </View>
                      <View class="flex-row items-center gap-1.5 shrink-0">
                        <If when={isActive()}>
                          <View class="px-2 py-0.5 rounded-full bg-emerald-500/15">
                            <Text class="text-xs font-medium text-emerald-600">
                              {L("remote.activeDevice")}
                            </Text>
                          </View>
                        </If>
                        <ConfirmActionButton
                          label={L("common.delete")}
                          confirmLabel={L("common.deleteShort")}
                          onConfirm={() => props.onUnpairDevice(dev().id)}
                        />
                      </View>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          {/* Add Another Computer */}
          <View class="flex-col gap-2">
            <View
              role="button"
              class="w-full h-11 rounded-full bg-card border border-border/70 items-center justify-center active:bg-muted transition-all"
              onPress={pasteAndPair}
            >
              <Text class="text-sm font-medium text-foreground">
                {L("remote.addAnotherDesktop")}
              </Text>
            </View>
            <If
              when={showManualPair()}
              else={
                <View
                  role="button"
                  class="h-9 items-center justify-center active:opacity-70"
                  onPress={() => {
                    hapticSelection();
                    showManualPair.set(true);
                  }}
                >
                  <Text class="text-xs text-muted-foreground">
                    {L("mobileOnboard.manualPairLink")}
                  </Text>
                </View>
              }
            >
              <View class="flex-row items-center gap-2 pt-1">
                <Input
                  class="flex-1 h-11 px-3.5 rounded-2xl bg-card border border-input text-xs text-foreground placeholder:text-muted-foreground"
                  placeholder="stoa://pair?url=..."
                  value={pairInput()}
                  onChange={(e) => pairInput.set(e.value)}
                  onSubmit={submitManualPair}
                />
                <View
                  role="button"
                  class="h-11 px-4 rounded-2xl bg-secondary border border-border items-center justify-center active:scale-95"
                  onPress={submitManualPair}
                >
                  <Text class="text-xs font-semibold text-foreground">
                    {L("settings.mobilePairBtn")}
                  </Text>
                </View>
              </View>
            </If>
          </View>
        </If>
      </Scroll>
    </View>
  );
}
