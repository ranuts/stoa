import { Clipboard, effect, safeArea, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { RemoteDailyUsage, RemoteProviderHealth } from "../gateway";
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
  lastError?: () => string;
  customRelayUrl?: () => string;
  onSaveCustomRelayUrl?: (url: string) => void;
  pendingApproval: () => boolean;
  pendingApprovalDetail?: () => { toolName: string; summary: string } | null;
  modelName?: () => string;
  autoRoute?: () => boolean;
  availableModelCount?: () => number;
  providerHealth?: () => RemoteProviderHealth[];
  dailyUsage?: () => RemoteDailyUsage | null;
  workspaceDir?: () => string;
  permissionMode?: () => "readonly" | "ask" | "auto";
  engineRssMb?: () => number | null;
  contextLabel?: () => string;
  mcpCount?: () => number;
  rttMs?: () => number | null;
  isGenerating?: () => boolean;
  activeToolLabel?: () => string;
  sessionCount?: () => number;
  onOpenModelPicker?: () => void;
  onToggleAutoRoute?: () => void;
  onCyclePermission?: () => void;
  onStopGeneration?: () => void;
  onPairDesktop: (rawLink: string) => void;
  onPairByRelayCode?: (code: string, relayUrl?: string) => Promise<boolean>;
  onPairByPin?: (hostOrIp: string, pin: string) => Promise<boolean>;
  onRetryConnection?: () => void;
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
 * - Primary Android-friendly 6-digit PIN + IP pairing (zero QR / zero cross-device clipboard friction)
 * - 1-tap clipboard & manual link fallback
 * - Deduplicated active desktop card with real offline diagnostics + 1-tap Retry Connection
 * - Prominent UU-style Remote Screen & Control launch
 */
export function MobileRemoteHub(props: MobileRemoteHubProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const showManualPair = signal(false);
  const showLanOptions = signal(true);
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

  // Pre-fill saved personal 5G Relay URL (never overwrite with stale LAN IP)
  effect(() => {
    const savedRelay = props.customRelayUrl?.().trim() ?? "";
    if (savedRelay && !hostInput()) {
      hostInput.set(savedRelay);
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
    const isRelayTarget = /^https?:\/\//i.test(rawTarget);
    if (isRelayTarget && props.onPairByRelayCode) {
      hapticImpact("medium");
      pinBusy.set(true);
      if (rawTarget !== (props.customRelayUrl?.().trim() ?? "")) {
        props.onSaveCustomRelayUrl?.(rawTarget);
      }
      void props
        .onPairByRelayCode(pinInput(), rawTarget)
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
    props.onNotice(L("settings.relayRequiredNotice"));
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

  const formatRss = () => {
    const mb = props.engineRssMb?.();
    if (typeof mb !== "number" || mb <= 0) return L("mobileHub.cloudMode");
    return mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`;
  };

  const permLabel = () => {
    const m = props.permissionMode?.() ?? "ask";
    if (m === "readonly") return L("mobileHub.permReadonly");
    if (m === "auto") return L("mobileHub.permAuto");
    return L("mobileHub.permAsk");
  };

  const liveActivityText = () => {
    const tool = (props.activeToolLabel?.() ?? "").trim();
    if (tool === "thinking") return L("mobileHub.statusThinking");
    if (tool) return L("mobileHub.statusTool", { tool });
    return L("mobileHub.statusGenerating");
  };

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

      <If when={Boolean(props.onPairByPin || props.onPairByRelayCode)}>
        <View class="flex-col gap-2.5">
          <If when={showLanOptions()}>
            <Input
              class="w-full h-12 px-4 rounded-2xl bg-background border border-input text-sm text-foreground placeholder:text-muted-foreground"
              placeholder={L("mobileNav.pinIpPlaceholder")}
              value={hostInput()}
              onChange={(e) => hostInput.set(e.value)}
            />
          </If>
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
              <View class="flex-1 min-w-0">
                <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
                  {props.pendingApprovalDetail?.()
                    ? L("mobileHub.approvalToolTitle", { tool: props.pendingApprovalDetail!()!.toolName })
                    : L("mobileNav.pendingApprovalBanner")}
                </Text>
                <If when={Boolean(props.pendingApprovalDetail?.()?.summary)}>
                  <Text class="text-xs text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
                    {props.pendingApprovalDetail!()!.summary}
                  </Text>
                </If>
              </View>
            </View>
            <Icon name="chevron-right" size={15} tone="foreground" />
          </View>
        </If>

        {/* Live Desktop Generation Banner */}
        <If when={props.connected() && Boolean(props.isGenerating?.()) && !props.pendingApproval()}>
          <View class="w-full rounded-2xl bg-emerald-500/10 border border-emerald-500/30 px-4 py-3 flex-row items-center justify-between gap-3">
            <View
              role="button"
              class="flex-row items-center gap-2.5 flex-1 min-w-0"
              onPress={() => {
                hapticSelection();
                props.onGoToChat();
              }}
            >
              <View class="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
              <Text class="text-xs font-medium text-foreground flex-1" style={{ numberOfLines: 1 }}>
                {liveActivityText()}
              </Text>
            </View>
            <If when={Boolean(props.onStopGeneration)}>
              <View
                role="button"
                class="h-8 px-3 rounded-full bg-destructive/15 border border-destructive/30 items-center justify-center active:scale-95 shrink-0"
                onPress={() => {
                  hapticImpact("medium");
                  props.onStopGeneration?.();
                }}
              >
                <Text class="text-xs font-semibold text-destructive">{L("mobileHub.stopBtn")}</Text>
              </View>
            </If>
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
                        ? ` · ${activeInfo()!.isRelay ? "5G Relay" : "Wi-Fi"} · ${activeInfo()!.host}`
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
                {/* 2x2 Live Desktop Telemetry Dashboard */}
                <View class="flex-col gap-2">
                  <View class="flex-row gap-2">
                    <View
                      role="button"
                      class="flex-1 min-w-0 rounded-2xl bg-secondary/60 border border-border/50 px-3 py-2.5 active:bg-muted transition-all"
                      onPress={() => {
                        hapticSelection();
                        props.onOpenModelPicker?.();
                      }}
                    >
                      <View class="flex-row items-center justify-between gap-1">
                        <Text class="text-xs text-muted-foreground">{L("mobileHub.cardModel")}</Text>
                        <Icon name="chevron-right" size={11} tone="muted" />
                      </View>
                      <Text
                        class="text-sm font-semibold text-foreground mt-1"
                        style={{ numberOfLines: 1 }}
                      >
                        {props.autoRoute?.()
                          ? `✨ ${props.modelName?.() || L("mobileHub.autoRouteShort")}`
                          : props.modelName?.() || "—"}
                      </Text>
                      <Text class="text-xs text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
                        {props.autoRoute?.() ? `${L("mobileHub.autoRouteShort")} · ` : ""}
                        {L("mobileHub.modelsReadyCount", {
                          count: props.availableModelCount?.() ?? 0,
                        })}
                      </Text>
                    </View>

                    <View
                      role="button"
                      class="flex-1 min-w-0 rounded-2xl bg-secondary/60 border border-border/50 px-3 py-2.5 active:bg-muted transition-all"
                      onPress={() => {
                        hapticSelection();
                        const full = (props.workspaceDir?.() ?? "").trim();
                        props.onNotice(full || L("mobileHub.noWorkspace"));
                      }}
                    >
                      <Text class="text-xs text-muted-foreground">{L("mobileHub.cardWorkspace")}</Text>
                      <Text
                        class="text-sm font-semibold text-foreground mt-1"
                        style={{ numberOfLines: 1 }}
                      >
                        {workspaceBase() || L("mobileHub.noWorkspace")}
                      </Text>
                      <Text class="text-xs text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
                        {(props.workspaceDir?.() ?? "").trim() || L("mobileHub.workspaceHint")}
                      </Text>
                    </View>
                  </View>

                  <View class="flex-row gap-2">
                    <View class="flex-1 min-w-0 rounded-2xl bg-secondary/60 border border-border/50 px-3 py-2.5">
                      <Text class="text-xs text-muted-foreground">{L("mobileHub.cardEngine")}</Text>
                      <Text
                        class="text-sm font-semibold text-foreground mt-1"
                        style={{ numberOfLines: 1 }}
                      >
                        {formatRss()}
                      </Text>
                      <Text class="text-xs text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
                        {[
                          props.contextLabel?.() || "",
                          (props.mcpCount?.() ?? 0) > 0 ? `MCP ${props.mcpCount!()}` : "",
                        ]
                          .filter(Boolean)
                          .join(" · ") ||
                          L("mobileHub.sessionsCount", { count: props.sessionCount?.() ?? 0 })}
                      </Text>
                    </View>

                    <View
                      role="button"
                      class="flex-1 min-w-0 rounded-2xl bg-secondary/60 border border-border/50 px-3 py-2.5 active:bg-muted transition-all"
                      onPress={() => {
                        hapticSelection();
                        props.onCyclePermission?.();
                      }}
                    >
                      <View class="flex-row items-center justify-between gap-1">
                        <Text class="text-xs text-muted-foreground">
                          {L("mobileHub.cardPermission")}
                        </Text>
                        <View
                          class={`w-1.5 h-1.5 rounded-full ${
                            props.permissionMode?.() === "auto"
                              ? "bg-emerald-500"
                              : props.permissionMode?.() === "readonly"
                                ? "bg-muted-foreground"
                                : "bg-amber-500"
                          }`}
                        />
                      </View>
                      <Text
                        class="text-sm font-semibold text-foreground mt-1"
                        style={{ numberOfLines: 1 }}
                      >
                        {permLabel()}
                      </Text>
                      <Text class="text-xs text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
                        {activeInfo()?.isRelay ? "E2EE" : "LAN"}
                        {props.rttMs?.() ? ` · ${props.rttMs!()}ms` : ""}
                      </Text>
                    </View>
                  </View>
                </View>

                {/* Router Health & Today's Usage Strip */}
                <View class="rounded-2xl bg-secondary/50 border border-border/50 px-3.5 py-3 flex-col gap-2.5">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                      <Icon name="sparkles" size={13} tone="accent" />
                      <Text class="text-xs font-semibold text-foreground" style={{ numberOfLines: 1 }}>
                        {L("mobileHub.routerSectionTitle")}
                      </Text>
                    </View>
                    <If when={Boolean(props.onToggleAutoRoute)}>
                      <View
                        role="button"
                        class={`h-7 px-2.5 rounded-full flex-row items-center gap-1 active:scale-95 ${
                          props.autoRoute?.()
                            ? "bg-accent/15 border border-accent/40"
                            : "bg-card border border-border/70"
                        }`}
                        onPress={() => {
                          hapticSelection();
                          props.onToggleAutoRoute?.();
                        }}
                      >
                        <View
                          class={`w-1.5 h-1.5 rounded-full ${
                            props.autoRoute?.() ? "bg-accent" : "bg-muted-foreground/50"
                          }`}
                        />
                        <Text
                          class={`text-xs font-medium ${
                            props.autoRoute?.() ? "text-accent" : "text-muted-foreground"
                          }`}
                        >
                          {props.autoRoute?.()
                            ? L("mobileHub.autoRouteOn")
                            : L("mobileHub.autoRouteOff")}
                        </Text>
                      </View>
                    </If>
                  </View>

                  <If when={Boolean(props.dailyUsage?.())}>
                    <Text class="text-xs text-muted-foreground">
                      {L("mobileHub.todayUsageSummary", {
                        local: props.dailyUsage!()!.localRequests,
                        cloud: props.dailyUsage!()!.cloudRequests,
                        saved: props.dailyUsage!()!.estimatedLocalSavedUsd.toFixed(2),
                      })}
                    </Text>
                  </If>

                  <If when={(props.providerHealth?.().length ?? 0) > 0}>
                    <View class="flex-row flex-wrap gap-1.5">
                      <Each of={props.providerHealth!()} key={(p) => p.id}>
                        {(p) => (
                          <View class="px-2.5 py-1 rounded-full bg-card border border-border/60 flex-row items-center gap-1.5">
                            <View
                              class={`w-1.5 h-1.5 rounded-full ${
                                p().healthy ? "bg-emerald-500" : "bg-amber-500"
                              }`}
                            />
                            <Text class="text-xs text-foreground">{p().label}</Text>
                            <If when={Boolean(p().cooldownSec)}>
                              <Text class="text-xs text-amber-500">{p().cooldownSec}s</Text>
                            </If>
                            <If when={!p().cooldownSec && Boolean(p().lastLatencyMs)}>
                              <Text class="text-xs text-muted-foreground">
                                {Math.round(p().lastLatencyMs!)}ms
                              </Text>
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>

                <View
                  role="button"
                  class="w-full h-12 rounded-full bg-accent flex-row items-center justify-center gap-2 active:opacity-85 transition-all"
                  onPress={() => {
                    hapticImpact("medium");
                    props.onOpenRemoteScreen();
                  }}
                >
                  <Icon name="terminal" size={16} tone="primary-foreground" />
                  <Text class="text-sm font-semibold text-primary-foreground">
                    {L("mobileOnboard.openRemoteScreenBtn")}
                  </Text>
                </View>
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
                              {info().isRelay ? "5G Relay" : "Wi-Fi"} · {info().host}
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
