import { Clipboard, effect, keyboardFrame, safeArea, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
import { hapticImpact, hapticSelection } from "../mobile-haptics";
import { formatDisplayRemoteHost, type RemoteDesktopConfig } from "../remote-client";
import { PageHeader } from "./PageHeader";
import { Icon } from "./Icon";
import { ConfirmActionButton } from "./settings/shared";

export interface MobileRemoteHubProps {
  locale: () => Locale;
  devices: () => RemoteDesktopConfig[];
  activeDevice: () => RemoteDesktopConfig | null;
  connected: () => boolean;
  lastError?: () => string;
  /** The thread that waits for an answer, by title. */
  waitingTitle: () => string | null;
  modelName?: () => string;
  autoRoute?: () => boolean;
  workspaceDir?: () => string;
  permissionMode?: () => "readonly" | "ask" | "auto";
  onOpenModelPicker?: () => void;
  onCyclePermission?: () => void;
  onPairDesktop: (rawLink: string) => void;
  onPairByPin?: (hostOrIp: string, pin: string) => Promise<boolean>;
  onRetryConnection?: () => void;
  onSelectDevice: (id: string) => void;
  onUnpairDevice: (id?: string) => void;
  onOpenRemoteScreen: () => void;
  onShowWaiting: () => void;
  onBack: () => void;
  onNotice: (msg: string) => void;
  autoExpandManual?: () => boolean;
  onConsumeAutoExpandManual?: () => void;
}

/**
 * First-class Mobile Tab 2 ("Remote" / "远程"):
 * - Pairing on the same network: IP + 6-digit code
 * - Pairing from anywhere: QR code, or the link copied on the desktop
 * - Deduplicated active desktop card with real offline diagnostics + 1-tap Retry Connection
 * - Prominent UU-style Remote Screen & Control launch
 */
export function MobileRemoteHub(props: MobileRemoteHubProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const showManualPair = signal(false);
  const showAddForm = signal(false);
  const pairInput = signal("");
  const hostInput = signal("");
  const pinInput = signal("");
  const pinBusy = signal(false);

  effect(() => {
    if (props.autoExpandManual?.()) {
      showManualPair.set(true);
      if (props.devices().length > 0) showAddForm.set(true);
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
      showAddForm.set(false);
    });
  };

  const submitManualPair = () => {
    const v = pairInput().trim();
    if (!v) return;
    hapticImpact("medium");
    props.onPairDesktop(v);
    pairInput.set("");
    showManualPair.set(false);
    showAddForm.set(false);
  };

  const submitPinPair = () => {
    if (pinBusy()) return;
    const rawTarget = hostInput().trim();
    // The 6-digit code only works on the same network; a relay never sees pairing secrets
    if (/^https:\/\//i.test(rawTarget)) {
      props.onNotice(L("mobileNav.pinRelayNotice"));
      return;
    }
    if (rawTarget && props.onPairByPin) {
      hapticImpact("medium");
      pinBusy.set(true);
      void props
        .onPairByPin(rawTarget, pinInput())
        .then((ok) => {
          if (ok) {
            pinInput.set("");
            showAddForm.set(false);
          }
        })
        .finally(() => {
          pinBusy.set(false);
        });
      return;
    }
    props.onNotice(L("mobileNav.pinIpMissing"));
  };

  const activeInfo = () => {
    const dev = props.activeDevice();
    return dev ? formatDisplayRemoteHost(dev.url) : null;
  };

  const otherDevices = () => {
    const activeId = props.activeDevice()?.id;
    return props.devices().filter((d) => d.id !== activeId);
  };

  const workspaceBase = () => {
    const raw = (props.workspaceDir?.() ?? "").trim().replace(/[\\/]+$/, "");
    if (!raw) return "";
    const parts = raw.split(/[\\/]/);
    return parts[parts.length - 1] || raw;
  };

  const permLabel = () => {
    const m = props.permissionMode?.() ?? "ask";
    if (m === "readonly") return L("mobileHub.permReadonly");
    if (m === "auto") return L("mobileHub.permAuto");
    return L("mobileHub.permAsk");
  };

  const renderRow = (label: string, value: () => string, onPress: () => void, last = false) => (
    <View
      role="button"
      class={`px-4 min-h-12 flex-row items-center gap-3 active:bg-muted transition-colors ${
        last ? "" : "border-b border-border/50"
      }`}
      onPress={() => {
        hapticSelection();
        onPress();
      }}
    >
      <Text class="text-sm text-muted-foreground shrink-0">{label}</Text>
      <Text class="flex-1 min-w-0 text-sm text-foreground text-right" style={{ numberOfLines: 1 }}>
        {value()}
      </Text>
      <Icon name="chevron-right" size={13} tone="muted" />
    </View>
  );

  const renderPairingForm = (closable = false) => (
    <View class="w-full rounded-3xl bg-card border border-border/60 p-5 flex-col gap-3.5">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-row items-center gap-3 flex-1 min-w-0">
          <View class="w-11 h-11 rounded-2xl bg-accent/15 items-center justify-center shrink-0">
            <Icon name="share" size={20} tone="accent" />
          </View>
          <View class="flex-1 min-w-0">
            <Text class="text-base font-semibold text-foreground">
              {L("mobileOnboard.desktopTitle")}
            </Text>
            <Text class="text-xs text-muted-foreground mt-0.5">
              {L("mobileNav.pinTabTitle")}
            </Text>
          </View>
        </View>
        <If when={closable}>
          <View
            role="button"
            class="h-9 px-3 rounded-full bg-secondary items-center justify-center active:scale-95 shrink-0"
            onPress={() => {
              hapticSelection();
              showAddForm.set(false);
            }}
          >
            <Text class="text-xs font-medium text-muted-foreground">{L("common.cancel")}</Text>
          </View>
        </If>
      </View>

      <If when={Boolean(props.onPairByPin)}>
        <View class="flex-col gap-2.5">
          <Input
            class="w-full h-12 px-4 rounded-2xl bg-background border border-input text-sm text-foreground placeholder:text-muted-foreground"
            placeholder={L("mobileNav.pinIpPlaceholder")}
            value={hostInput()}
            onChange={(e) => hostInput.set(e.value)}
          />
          <Input
            class="w-full h-12 px-4 rounded-2xl bg-background border border-input text-base font-medium text-foreground placeholder:text-muted-foreground"
            placeholder={L("mobileNav.pinCodePlaceholder")}
            value={pinInput()}
            onChange={(e) => pinInput.set(e.value.replace(/\D/g, "").slice(0, 6))}
            onSubmit={submitPinPair}
          />
          <View
            role="button"
            class={`w-full h-12 rounded-full bg-accent items-center justify-center active:opacity-85 transition-all ${
              pinBusy() ? "opacity-60" : ""
            }`}
            onPress={submitPinPair}
          >
            <Text class="text-sm font-semibold text-white">
              {pinBusy() ? L("mobileNav.pinConnectingBtn") : L("mobileNav.pinConnectBtn")}
            </Text>
          </View>
        </View>
      </If>

      <View class="flex-row items-center gap-2 pt-1">
        <View class="flex-1 h-px bg-border/60" />
        <Text class="text-xs text-muted-foreground/75">{L("mobileNav.orDivider")}</Text>
        <View class="flex-1 h-px bg-border/60" />
      </View>

      <View
        role="button"
        class="w-full h-11 rounded-full bg-secondary border border-border/70 items-center justify-center active:bg-muted transition-all"
        onPress={pasteAndPair}
      >
        <Text class="text-sm font-medium text-foreground">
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
  );

  return (
    <View
      class="absolute inset-0 flex-col bg-background"
      style={{ zIndex: 50, paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom) }}
    >
      <View class="px-3 pb-1.5" style={{ paddingTop: Math.max(safeArea().top, 12) }}>
        <PageHeader
          title={() => L("mobileNav.remoteTitle")}
          backLabel={() => L("settings.backToChat")}
          onBack={props.onBack}
        />
      </View>

      <Scroll class="flex-1" contentClass="px-4 pt-2 pb-8 flex-col gap-4">
        <If when={props.waitingTitle() !== null}>
          <View
            role="button"
            class="w-full min-h-12 rounded-2xl bg-amber-500/10 px-4 py-3 flex-row items-center gap-3 active:opacity-85"
            onPress={() => {
              hapticSelection();
              props.onShowWaiting();
            }}
          >
            <Text class="flex-1 min-w-0 text-sm text-foreground" style={{ numberOfLines: 1 }}>
              {L("task.waitingElsewhere", { title: props.waitingTitle() ?? "" })}
            </Text>
            <Icon name="chevron-right" size={15} tone="foreground" />
          </View>
        </If>

        <If
          when={props.devices().length > 0}
          else={
            /* Unpaired State: 6-Digit PIN + Clipboard Hero & Value Preview */
            <>
              {renderPairingForm(false)}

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
          {/* Paired State: Deduplicated Single Hero Card */}
          <View class="w-full rounded-3xl bg-card border border-border/60 p-5 flex-col gap-4">
            <View class="flex-row items-center justify-between gap-2">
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
                        ? ` · ${activeInfo()!.isRelay ? L("remote.viaRelay") : "Wi-Fi"}`
                        : ""}
                    </Text>
                  </View>
                </View>
              </View>
              <ConfirmActionButton
                label={L("common.delete")}
                confirmLabel={L("common.deleteShort")}
                onConfirm={() => props.onUnpairDevice(props.activeDevice()?.id)}
              />
            </View>

            {/* Primary UU-style Remote Screen CTA or Real Offline Diagnostic + Retry */}
            <If
              when={props.connected()}
              else={
                <View class="w-full rounded-2xl bg-secondary/70 px-4 py-3.5 flex-col gap-3">
                  <Text class="text-xs text-muted-foreground leading-5">
                    {props.lastError?.() || L("mobileNav.reconnectingHint")}
                  </Text>
                  <View class="flex-row items-center gap-2">
                    <If when={Boolean(props.onRetryConnection)}>
                      <View
                        role="button"
                        class="flex-1 h-10 rounded-full bg-accent items-center justify-center active:opacity-85"
                        onPress={() => {
                          hapticImpact("light");
                          props.onRetryConnection?.();
                        }}
                      >
                        <Text class="text-xs font-semibold text-white">
                          {L("mobileNav.retryNowBtn")}
                        </Text>
                      </View>
                    </If>
                    <View
                      role="button"
                      class="flex-1 h-10 rounded-full bg-card border border-border items-center justify-center active:bg-muted"
                      onPress={() => {
                        hapticSelection();
                        showAddForm.update((v) => !v);
                      }}
                    >
                      <Text class="text-xs font-medium text-foreground">
                        {L("mobileNav.repairBtn")}
                      </Text>
                    </View>
                  </View>
                </View>
              }
            >
              <View class="flex-col gap-3">
                <View class="rounded-2xl bg-secondary/60 overflow-hidden">
                  {renderRow(
                    L("mobileHub.cardModel"),
                    () =>
                      props.autoRoute?.()
                        ? `${L("task.runsAuto")} · ${props.modelName?.() ?? ""}`
                        : props.modelName?.() || "—",
                    () => props.onOpenModelPicker?.(),
                  )}
                  {renderRow(L("mobileHub.cardPermission"), permLabel, () => props.onCyclePermission?.())}
                  {renderRow(
                    L("mobileHub.cardWorkspace"),
                    () => workspaceBase() || L("mobileHub.noWorkspace"),
                    () =>
                      props.onNotice((props.workspaceDir?.() ?? "").trim() || L("mobileHub.noWorkspace")),
                    true,
                  )}
                </View>

                <View
                  role="button"
                  class="w-full h-12 rounded-full bg-primary flex-row items-center justify-center gap-2 active:opacity-85 transition-all"
                  onPress={() => {
                    hapticImpact("medium");
                    props.onOpenRemoteScreen();
                  }}
                >
                  <Icon name="terminal" size={16} tone="primary-foreground" />
                  <Text class="text-sm font-semibold text-primary-foreground">
                    {L("mobileHub.openRemoteScreenBtn")}
                  </Text>
                </View>
              </View>
            </If>

          </View>

          {/* Other Paired Computers (only shown when 2+ desktops exist — zero duplication!) */}
          <If when={otherDevices().length > 0}>
            <View class="flex-col gap-1.5">
              <Text class="px-2 text-xs font-medium text-muted-foreground">
                {L("mobileNav.pairedDevicesLabel")}
              </Text>
              <View class="rounded-3xl bg-card border border-border/60 overflow-hidden">
                <Each of={otherDevices()} key={(d) => d.id}>
                  {(dev, idx) => {
                    const info = () => formatDisplayRemoteHost(dev().url);
                    return (
                      <View
                        class={`px-4 min-h-14 py-2.5 flex-row items-center justify-between gap-2 ${
                          idx() < otherDevices().length - 1 ? "border-b border-border/50" : ""
                        }`}
                      >
                        <View
                          role="button"
                          class="flex-1 min-w-0 flex-row items-center gap-2.5"
                          onPress={() => {
                            hapticSelection();
                            props.onSelectDevice(dev().id);
                          }}
                        >
                          <View class="w-2 h-2 rounded-full bg-muted-foreground/40 shrink-0" />
                          <View class="flex-1 min-w-0">
                            <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
                              {dev().name}
                            </Text>
                            <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                              {info().isRelay ? L("remote.viaRelay") : `Wi-Fi · ${info().host}`}
                            </Text>
                          </View>
                        </View>
                        <ConfirmActionButton
                          label={L("common.delete")}
                          confirmLabel={L("common.deleteShort")}
                          onConfirm={() => props.onUnpairDevice(dev().id)}
                        />
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>
          </If>

          {/* Expandable Add / Re-pair Form */}
          <If
            when={showAddForm()}
            else={
              <View
                role="button"
                class="w-full h-11 rounded-full bg-card border border-border/70 items-center justify-center active:bg-muted transition-all"
                onPress={() => {
                  hapticSelection();
                  showAddForm.set(true);
                }}
              >
                <Text class="text-sm font-medium text-foreground">
                  {L("remote.addAnotherDesktop")}
                </Text>
              </View>
            }
          >
            {renderPairingForm(true)}
          </If>
        </If>
      </Scroll>
    </View>
  );
}
