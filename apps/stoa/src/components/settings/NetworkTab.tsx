import os from "os";
import process, { run } from "process";
import { Clipboard, computed, Image, signal, Text, View } from "nsh";
import { Input, Switch } from "nsh/base";
import { Icon } from "../Icon";
import { PairComputerForm } from "../PairComputerForm";
import {
  DEFAULT_GATEWAY_PORT,
  gatewayRelayStatus,
  getGatewayAuthToken,
  getGatewayLanIp,
  getGatewayPairPin,
  getMobilePairingLink,
  pushRfbCredentials,
  type RelayFailure,
} from "../../gateway";
import { tr, type I18nKey } from "../../i18n";
import { loadRfbCredentialsSecure, saveRfbCredentialsSecure } from "../../keychain";
import { detectPlatform, formatEnvCommand } from "../../platform";
import { renderQrSvgDataUrl } from "../../qr";
import { formatDisplayRemoteHost } from "../../remote-client";
import { getMonoFontFamily } from "../../theme";
import {
  ConfirmActionButton,
  SectionLabel,
  SettingsPageHeader,
  type SettingsModalProps,
} from "./shared";

const RELAY_FAILURE_TEXT: Record<RelayFailure, I18nKey> = {
  relay_secret: "relayStatus.relaySecret",
  not_configured: "relayStatus.notConfigured",
  credentials: "relayStatus.credentials",
  desktop_credential: "relayStatus.desktopCredential",
  room_closed: "relayStatus.roomClosed",
  not_relay: "relayStatus.notRelay",
  interrupted: "relayStatus.interrupted",
  unreachable: "relayStatus.unreachable",
};

export function NetworkTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const otherWays = signal(false);
  const addingComputer = signal(false);
  const relayExpanded = signal(false);
  const relayDraft = signal("");
  const devApiExpanded = signal(false);
  const isMacDesktop = props.desktop && detectPlatform() === "macos";
  const rfbExpanded = signal(false);
  const rfbConfigured = signal(false);
  const rfbServiceOn = signal<boolean | null>(null);
  const rfbEnabling = signal(false);
  const rfbShowUser = signal(false);
  const rfbUserDraft = signal("");
  const rfbPassDraft = signal("");
  const rfbSaving = signal(false);
  let defaultMacUser = "";
  const checkMacScreenSharing = async (): Promise<boolean> => {
    if (!isMacDesktop) return false;
    try {
      const res = await run(
        "/bin/sh",
        ["-c", "launchctl print system/com.apple.screensharing >/dev/null 2>&1"],
        { timeoutMs: 2500 },
      );
      const on = res.code === 0;
      rfbServiceOn.set(on);
      return on;
    } catch {
      rfbServiceOn.set(false);
      return false;
    }
  };
  if (isMacDesktop) {
    try {
      defaultMacUser =
        process.env.USER?.trim() ||
        os.homedir().split("/").filter(Boolean).pop() ||
        "";
    } catch {
      defaultMacUser = "";
    }
    void checkMacScreenSharing();
    void loadRfbCredentialsSecure()
      .then((creds) => {
        rfbConfigured.set(Boolean(creds.password));
        if (creds.username) rfbUserDraft.set(creds.username);
        else if (defaultMacUser) rfbUserDraft.set(defaultMacUser);
      })
      .catch(() => undefined);
  }
  const enableMacScreenSharingOneClick = async () => {
    if (!isMacDesktop || rfbEnabling()) return;
    rfbEnabling.set(true);
    try {
      await run(
        "/usr/bin/osascript",
        [
          "-e",
          'do shell script "launchctl enable system/com.apple.screensharing && (launchctl bootstrap system /System/Library/LaunchDaemons/com.apple.screensharing.plist || launchctl kickstart -k system/com.apple.screensharing)" with administrator privileges',
        ],
        { timeoutMs: 60_000 },
      );
      const on = await checkMacScreenSharing();
      props.onNotice(
        on ? L("settings.rfbEnabledNotice") : L("settings.rfbEnableFailedNotice"),
        !on,
      );
    } catch {
      const on = await checkMacScreenSharing();
      if (on) {
        props.onNotice(L("settings.rfbEnabledNotice"));
      } else {
        props.onNotice(L("settings.rfbEnableFailedNotice"), true);
      }
    } finally {
      rfbEnabling.set(false);
    }
  };
  const saveRfbCreds = async () => {
    const user = rfbUserDraft().trim();
    const pass = rfbPassDraft();
    if (!pass) {
      props.onNotice(L("settings.rfbPasswordRequired"));
      return;
    }
    rfbSaving.set(true);
    try {
      const ok = await saveRfbCredentialsSecure(user, pass);
      if (!ok) {
        props.onNotice(L("settings.rfbSaveFailed"), true);
        return;
      }
      if (props.gatewayRunning()) pushRfbCredentials(user, pass);
      rfbConfigured.set(true);
      rfbPassDraft.set("");
      rfbExpanded.set(false);
      props.onNotice(L("settings.rfbSavedNotice"));
    } finally {
      rfbSaving.set(false);
    }
  };
  const clearRfbCreds = async () => {
    rfbSaving.set(true);
    try {
      await saveRfbCredentialsSecure("", "");
      if (props.gatewayRunning()) pushRfbCredentials("", "");
      rfbConfigured.set(false);
      rfbPassDraft.set("");
      props.onNotice(L("settings.rfbClearedNotice"));
    } finally {
      rfbSaving.set(false);
    }
  };
  const openMacSharingSettings = () => {
    void run("/usr/bin/open", ["x-apple.systempreferences:com.apple.Sharing-Settings.extension"], {
      timeoutMs: 3000,
    }).catch(() => undefined);
  };
  const phonesOn = () => props.gatewayRunning() && props.phoneAccess() && !props.pairingUnreadable();
  const pairingQrDataUrl = computed(() => {
    if (!phonesOn()) return "";
    const link = getMobilePairingLink(DEFAULT_GATEWAY_PORT);
    if (!link) return "";
    try {
      return renderQrSvgDataUrl(link);
    } catch {
      return "";
    }
  });

  const relayInfo = () => formatDisplayRemoteHost(props.customRelayUrl?.() ?? "");

  const openRelayEditor = () => {
    relayDraft.set(props.customRelayUrl?.() ?? "");
    relayExpanded.set(true);
  };

  const copyDesktopPairingLink = () => {
    const link = getMobilePairingLink(DEFAULT_GATEWAY_PORT);
    if (!phonesOn() || !link) {
      props.onNotice(L("settings.startGatewayFirst"));
      return;
    }
    void Clipboard.writeText(link).then(() => {
      props.onNotice(
        relayInfo().host
          ? L("settings.copiedRelayPairLink", { host: relayInfo().host })
          : L("settings.copiedLanPairLink"),
      );
    });
  };

  const connection = (): { dot: string; text: string } => {
    const relay = gatewayRelayStatus();
    if (relayInfo().host && relay) {
      if (relay.state === "failed") {
        return { dot: "bg-destructive", text: L(RELAY_FAILURE_TEXT[relay.reason]) };
      }
      if (relay.state === "connected") {
        return { dot: "bg-emerald-500", text: L("relayStatus.connected", { host: relayInfo().host }) };
      }
      return { dot: "bg-amber-500", text: L("relayStatus.connecting", { host: relayInfo().host }) };
    }
    const lanIp = getGatewayLanIp();
    return lanIp
      ? { dot: "bg-emerald-500", text: L("relayStatus.sameWifi", { host: lanIp }) }
      : { dot: "bg-amber-500", text: L("relayStatus.noNetwork") };
  };

  const pairPin = () => {
    const pin = getGatewayPairPin() ?? "";
    return pin.length === 6 ? `${pin.slice(0, 3)} ${pin.slice(3)}` : pin;
  };

  return (
    <View class="flex-col gap-5">
      <If when={props.desktop}>
        <SettingsPageHeader
          title={L("settings.tabNetwork")}
        />
      </If>

      <View class="flex-col gap-1.5">
        <If when={props.desktop}>
          <SectionLabel id="settings.sectionMobileSync" title={L("settings.sectionMobileSync")} />
        </If>
        <View class="rounded-2xl bg-secondary">
          <If when={props.desktop}>
            <View class="p-4 flex-col gap-4">
              <View class="flex-row items-center justify-between gap-3">
                <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                  <View class="flex-1 min-w-0">
                    <Text class="text-sm font-medium text-foreground">
                      {L("settings.mobileBridgeHostTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground mt-0.5">
                      {L("settings.mobileBridgeHostDesc")}
                    </Text>
                  </View>
                </View>
                <Switch
                  checked={phonesOn()}
                  onChange={() => props.onTogglePhoneAccess()}
                  accessibilityLabel={L("settings.mobileBridgeHostTitle")}
                  trackClass="w-9 h-5 rounded-full bg-foreground/15 checked:bg-primary p-0.5 transition-colors"
                  thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
                />
              </View>

              <If when={phonesOn()}>
                <View class="flex-row items-center justify-between gap-3 pt-4 border-t border-border/60">
                  <View class="flex-1 min-w-0">
                    <Text class="text-sm font-medium text-foreground">{L("settings.phoneScreenTitle")}</Text>
                    <Text class="text-xs text-muted-foreground mt-0.5">{L("settings.phoneScreenDesc")}</Text>
                  </View>
                  <Switch
                    checked={props.phoneScreenControl()}
                    onChange={() => props.onTogglePhoneScreenControl()}
                    accessibilityLabel={L("settings.phoneScreenTitle")}
                    trackClass="w-9 h-5 rounded-full bg-foreground/15 checked:bg-primary p-0.5 transition-colors"
                    thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
                  />
                </View>

                <If when={isMacDesktop && props.phoneScreenControl()}>
                  <View class="pt-3 border-t border-border/40 flex-col gap-2.5">
                    <View
                      role="button"
                      accessibilityState={{ expanded: rfbExpanded() }}
                      class="flex-row items-center justify-between gap-2 active:opacity-75"
                      onPress={() => {
                        const next = !rfbExpanded();
                        rfbExpanded.set(next);
                        if (next) void checkMacScreenSharing();
                      }}
                    >
                      <View class="flex-1 min-w-0">
                        <Text class="text-xs font-medium text-foreground">
                          {L("settings.rfbTitle")}
                        </Text>
                        <Text class="text-xs text-muted-foreground mt-0.5">
                          {rfbConfigured() && rfbServiceOn()
                            ? L("settings.rfbReadyDesc")
                            : rfbConfigured()
                              ? L("settings.rfbNeedsSharingDesc")
                              : L("settings.rfbDesc")}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-1.5 shrink-0">
                        <View
                          class={`w-1.5 h-1.5 rounded-full ${
                            rfbConfigured() && rfbServiceOn()
                              ? "bg-emerald-500"
                              : rfbConfigured() || rfbServiceOn()
                                ? "bg-amber-500"
                                : "bg-muted-foreground/40"
                          }`}
                        />
                        <Icon name={rfbExpanded() ? "chevron-down" : "chevron-right"} size={12} tone="muted" />
                      </View>
                    </View>
                    <If when={rfbExpanded()}>
                      <View class="p-3 rounded-xl bg-background flex-col gap-3">
                        {/* Step 1: macOS Screen Sharing service status & 1-click enable */}
                        <View class="flex-col gap-2">
                          <View class="flex-row items-center justify-between gap-2">
                            <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                              <View
                                class={`w-2 h-2 rounded-full shrink-0 ${
                                  rfbServiceOn() ? "bg-emerald-500" : "bg-amber-500"
                                }`}
                              />
                              <Text class="text-xs font-medium text-foreground">
                                {rfbServiceOn()
                                  ? L("settings.rfbServiceOn")
                                  : L("settings.rfbServiceOff")}
                              </Text>
                            </View>
                            <View
                              role="button"
                              class="px-2 py-0.5 rounded-md bg-secondary hover:bg-muted/80 active:scale-95 transition-all"
                              onPress={() => void checkMacScreenSharing()}
                            >
                              <Text class="text-xs text-muted-foreground">
                                {L("permissions.recheck")}
                              </Text>
                            </View>
                          </View>
                          <View class="flex-row items-center gap-2 flex-wrap">
                            <If when={!rfbServiceOn()}>
                              <View
                                role="button"
                                class="px-3 py-1.5 rounded-lg bg-primary active:scale-95 transition-all"
                                onPress={() => void enableMacScreenSharingOneClick()}
                              >
                                <Text class="text-xs font-medium text-primary-foreground">
                                  {rfbEnabling()
                                    ? L("settings.rfbEnabling")
                                    : L("settings.rfbEnableOneClick")}
                                </Text>
                              </View>
                            </If>
                            <View
                              role="button"
                              class="px-2.5 py-1.5 rounded-lg bg-secondary hover:bg-muted/80 active:scale-95 transition-all"
                              onPress={openMacSharingSettings}
                            >
                              <Text class="text-xs font-medium text-foreground">
                                {L("settings.rfbOpenSharing")}
                              </Text>
                            </View>
                          </View>
                        </View>

                        {/* Step 2: Mac login password (auto-fills current user) */}
                        <View class="pt-2.5 border-t border-border/50 flex-col gap-2">
                          <View class="flex-row items-center justify-between gap-2">
                            <Text class="text-xs text-muted-foreground">
                              {L("settings.rfbAccountLabel", {
                                user: rfbUserDraft().trim() || defaultMacUser || "—",
                              })}
                            </Text>
                            <View
                              role="button"
                              class="active:opacity-70"
                              onPress={() => rfbShowUser.update((v) => !v)}
                            >
                              <Text class="text-xs text-accent">
                                {rfbShowUser() ? L("common.hide") : L("settings.rfbChangeAccount")}
                              </Text>
                            </View>
                          </View>
                          <If when={rfbShowUser()}>
                            <Input
                              class="w-full px-3 py-1.5 rounded-lg bg-secondary border border-input text-xs text-foreground placeholder:text-muted-foreground"
                              placeholder={L("settings.rfbUserPlaceholder")}
                              value={rfbUserDraft()}
                              onChange={(e) => rfbUserDraft.set(e.value)}
                            />
                          </If>
                          <Input
                            class="w-full px-3 py-1.5 rounded-lg bg-secondary border border-input text-xs text-foreground placeholder:text-muted-foreground"
                            placeholder={
                              rfbConfigured()
                                ? L("settings.rfbPassUpdatePlaceholder")
                                : L("settings.rfbPassPlaceholder")
                            }
                            masked
                            value={rfbPassDraft()}
                            onChange={(e) => rfbPassDraft.set(e.value)}
                            onSubmit={() => void saveRfbCreds()}
                          />
                          <View class="flex-row items-center gap-2 pt-0.5">
                            <View
                              role="button"
                              class="px-3 py-1.5 rounded-lg bg-primary active:scale-95 transition-all"
                              onPress={() => {
                                if (!rfbSaving()) void saveRfbCreds();
                              }}
                            >
                              <Text class="text-xs font-medium text-primary-foreground">
                                {L("settings.relaySave")}
                              </Text>
                            </View>
                            <If when={rfbConfigured()}>
                              <View
                                role="button"
                                class="px-3 py-1.5 rounded-lg bg-secondary hover:bg-muted/80 active:scale-95 transition-all"
                                onPress={() => {
                                  if (!rfbSaving()) void clearRfbCreds();
                                }}
                              >
                                <Text class="text-xs font-medium text-destructive">
                                  {L("settings.relayClear")}
                                </Text>
                              </View>
                            </If>
                          </View>
                        </View>
                      </View>
                    </If>
                  </View>
                </If>
              </If>

              <If when={props.pairingUnreadable()}>
                <View class="flex-row items-center justify-between gap-3">
                  <Text class="flex-1 min-w-0 text-xs text-foreground leading-5">
                    {L("settings.pairingUnreadable")}
                  </Text>
                  <ConfirmActionButton
                    label={L("settings.resetPairingBtn")}
                    confirmLabel={L("settings.resetPairingConfirm")}
                    onConfirm={() => props.onResetPairingCode?.()}
                  />
                </View>
              </If>

              <If when={phonesOn() && Boolean(pairingQrDataUrl())}>
                <View class="pt-4 border-t border-border/60 flex-row items-center gap-5">
                  <View class="p-2 rounded-xl bg-white border border-border/60 shrink-0 shadow-xs">
                    <Image src={pairingQrDataUrl()} class="w-36 h-36" />
                  </View>
                  <View class="flex-1 min-w-0 flex-col gap-2">
                    <Text class="text-sm font-semibold text-foreground">
                      {L("remote.qrTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground leading-5">
                      {L("remote.qrDesc")}
                    </Text>
                    <View class="flex-row items-center gap-1.5 pt-0.5">
                      <View class={`w-1.5 h-1.5 rounded-full shrink-0 ${connection().dot}`} />
                      <Text class="flex-1 min-w-0 text-xs text-muted-foreground">{connection().text}</Text>
                    </View>
                    <View class="flex-row items-center gap-2 pt-1 flex-wrap">
                      <View
                        role="button"
                        class="px-3 py-1.5 rounded-lg bg-background border border-border/80 hover:bg-muted/80 active:scale-95 transition-all"
                        onPress={copyDesktopPairingLink}
                      >
                        <Text class="text-xs font-medium text-foreground">
                          {L("settings.copyPairLink")}
                        </Text>
                      </View>
                      <If when={Boolean(props.onResetPairingCode)}>
                        <ConfirmActionButton
                          label={L("settings.resetPairingBtn")}
                          confirmLabel={L("settings.resetPairingConfirm")}
                          onConfirm={() => props.onResetPairingCode?.()}
                        />
                      </If>
                    </View>
                    <If when={Boolean(getGatewayPairPin()) && Boolean(getGatewayLanIp())}>
                      <View
                        role="button"
                        accessibilityState={{ expanded: otherWays() }}
                        class="self-start flex-row items-center gap-1 py-1 active:opacity-70 focus-visible:ring-2 focus-visible:ring-ring"
                        onPress={() => otherWays.update((v) => !v)}
                      >
                        <Text class="text-xs text-muted-foreground">{L("pairing.otherWays")}</Text>
                        <Icon name={otherWays() ? "chevron-down" : "chevron-right"} size={11} tone="muted" />
                      </View>
                      <If when={otherWays()}>
                        <View class="px-3 py-2.5 rounded-xl bg-background flex-col gap-2">
                          <Text class="text-xs font-medium text-foreground">
                            {L("settings.pairPinLanTitle")}
                          </Text>
                          <View
                            role="button"
                            class="flex-row items-center justify-between gap-2 py-0.5 active:opacity-70"
                            onPress={() => {
                              const ip = getGatewayLanIp();
                              if (!ip) return;
                              void Clipboard.writeText(ip)
                                .then(() => props.onNotice(L("common.copied")))
                                .catch(() => undefined);
                            }}
                          >
                            <Text class="text-xs text-muted-foreground">
                              {L("settings.pairPinHostLabel")}
                            </Text>
                            <Text
                              class="text-xs font-medium text-foreground"
                              style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                            >
                              {getGatewayLanIp()}
                            </Text>
                          </View>
                          <View
                            role="button"
                            class="flex-row items-center justify-between gap-2 py-0.5 active:opacity-70"
                            onPress={() => {
                              const raw = getGatewayPairPin();
                              if (!raw) return;
                              void Clipboard.writeText(raw)
                                .then(() => props.onNotice(L("common.copied")))
                                .catch(() => undefined);
                            }}
                          >
                            <Text class="text-xs text-muted-foreground">
                              {L("settings.pairPinLabel")}
                            </Text>
                            <Text
                              class="text-base font-bold text-foreground tracking-widest"
                              style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                            >
                              {pairPin()}
                            </Text>
                          </View>
                          <Text class="text-xs text-muted-foreground leading-5">
                            {L("settings.pairPinHint")}
                          </Text>
                        </View>
                      </If>
                    </If>
                  </View>
                </View>
              </If>

              {/* Connected Mobile Devices List (Desktop Many-to-Many Management) */}
              <If when={phonesOn()}>
                <View class="pt-3.5 border-t border-border/60 flex-col gap-2">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="text-xs font-medium text-muted-foreground">
                      {L("settings.connectedPhonesTitle", {
                        count: props.connectedMobilePeers?.().length ?? 0,
                      })}
                    </Text>
                  </View>
                  <If when={(props.connectedMobilePeers?.().length ?? 0) > 0 && Boolean(props.onRevokeMobilePeer)}>
                    <Text class="text-xs leading-5 text-muted-foreground">{L("settings.disconnectPeerHint")}</Text>
                  </If>
                  <If
                    when={(props.connectedMobilePeers?.().length ?? 0) > 0}
                    else={
                      <Text class="text-xs text-muted-foreground">
                        {L("settings.connectedPhonesEmpty")}
                      </Text>
                    }
                  >
                    <View class="flex-col gap-1.5">
                      <Each of={props.connectedMobilePeers?.() ?? []} key={(p) => p.id}>
                        {(peer) => (
                          <View class="px-3 py-2 rounded-xl bg-background flex-row items-center justify-between gap-2">
                            <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                              <View class="w-2 h-2 rounded-full bg-emerald-500 shrink-0" />
                              <View class="flex-1 min-w-0">
                                <Text
                                  class="text-xs font-medium text-foreground"
                                  style={{ numberOfLines: 1 }}
                                >
                                  {peer().name}
                                </Text>
                                <Text
                                  class="text-xs text-muted-foreground"
                                  style={{ numberOfLines: 1 }}
                                >
                                  {peer().transport === "relay" ? L("remote.viaRelay") : "Wi-Fi"}
                                  {peer().ip ? ` · ${peer().ip}` : ""}
                                </Text>
                              </View>
                            </View>
                            <If when={Boolean(props.onRevokeMobilePeer)}>
                              <ConfirmActionButton
                                label={L("settings.disconnectPeerBtn")}
                                confirmLabel={L("settings.disconnectPeerConfirm")}
                                onConfirm={() => props.onRevokeMobilePeer?.(peer().id)}
                              />
                            </If>
                          </View>
                        )}
                      </Each>
                    </View>
                  </If>
                </View>
              </If>

              {/* The user's own relay */}
              <If when={Boolean(props.onSaveCustomRelayUrl)}>
                <View class="pt-3.5 border-t border-border/60 flex-col gap-2">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-1 min-w-0">
                      <Text class="text-sm font-medium text-foreground">
                        {L("settings.relayTitle")}
                      </Text>
                      <Text class="text-xs text-muted-foreground mt-0.5">
                        {relayInfo().host
                          ? L("settings.relayConfiguredStatus", {
                              host: relayInfo().host,
                              auth: relayInfo().hasSecret ? L("settings.relayKeySaved") : "",
                            })
                          : L("settings.relayLanOnlyStatus")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      class="px-2.5 py-1 rounded-md bg-background border border-border/80 hover:bg-muted/80 active:scale-95"
                      onPress={() => {
                        if (relayExpanded()) {
                          relayExpanded.set(false);
                        } else {
                          openRelayEditor();
                        }
                      }}
                    >
                      <Text class="text-xs font-medium text-foreground">
                        {relayExpanded()
                          ? L("common.cancel")
                          : relayInfo().host
                            ? L("settings.relayEdit")
                            : L("settings.relayConfigure")}
                      </Text>
                    </View>
                  </View>

                  <If when={relayExpanded()}>
                    <View class="p-2.5 rounded-lg bg-background flex-col gap-2">
                      <Input
                        class="w-full px-3 py-1.5 rounded-lg bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground"
                        placeholder="https://your-relay.workers.dev?key=..."
                        value={relayDraft()}
                        onChange={(e) => relayDraft.set(e.value)}
                        onSubmit={() => {
                          props.onSaveCustomRelayUrl?.(relayDraft().trim());
                          relayExpanded.set(false);
                        }}
                      />
                      <View class="flex-row items-center justify-between gap-2 flex-wrap">
                        <Text class="text-xs text-muted-foreground flex-1 min-w-44">
                          {L("settings.relayHint")}
                        </Text>
                        <View class="flex-row items-center gap-1.5">
                          <If when={Boolean(relayInfo().host)}>
                            <View
                              role="button"
                              class="px-2.5 py-1 rounded-md bg-background border border-border/80 hover:bg-muted/80 active:scale-95"
                              onPress={() => {
                                props.onSaveCustomRelayUrl?.("");
                                relayDraft.set("");
                                relayExpanded.set(false);
                              }}
                            >
                              <Text class="text-xs font-medium text-muted-foreground">
                                {L("settings.relayClear")}
                              </Text>
                            </View>
                          </If>
                          <View
                            role="button"
                            class="px-3 py-1 rounded-md bg-primary hover:opacity-90 active:scale-95"
                            onPress={() => {
                              props.onSaveCustomRelayUrl?.(relayDraft().trim());
                              relayExpanded.set(false);
                            }}
                          >
                            <Text class="text-xs font-medium text-primary-foreground">
                              {phonesOn()
                                ? L("settings.relaySaveReconnect")
                                : L("settings.relaySave")}
                            </Text>
                          </View>
                        </View>
                      </View>
                    </View>
                  </If>
                </View>
              </If>
            </View>
          </If>

          <If when={!props.desktop && Boolean(props.onPairDesktop)}>
            <View class="px-4 py-3.5 flex-col gap-3">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-1 min-w-0">
                  <Text class="text-sm font-medium text-foreground">
                    {L("settings.mobileBridgeTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground mt-0.5">
                    {(() => {
                      const count = props.remoteDevices?.().length ?? (props.remoteDesktop?.() ? 1 : 0);
                      if (count === 0) return L("settings.mobileBridgeDesc");
                      const active = props.remoteDesktop?.();
                      const info = active ? formatDisplayRemoteHost(active.url) : null;
                      const state = props.remoteConnected?.() ? L("remote.online") : L("remote.offline");
                      const via = info ? ` · ${info.isRelay ? L("remote.viaRelay") : "Wi-Fi"}` : "";
                      return `${active?.name ?? L("mobileNav.remoteTitle")} · ${state}${via}`;
                    })()}
                  </Text>
                </View>
              </View>

              {/* Multi-Desktop Paired Devices List */}
              <If when={(props.remoteDevices?.().length ?? 0) > 0}>
                <View class="flex-col gap-1.5">
                  <Each of={props.remoteDevices?.() ?? []} key={(d) => d.id}>
                    {(dev) => {
                      const isActive = () => props.remoteDesktop?.()?.id === dev().id;
                      const info = () => formatDisplayRemoteHost(dev().url);
                      return (
                        <View
                          class={`px-3 py-2 rounded-lg border flex-row items-center justify-between gap-2 ${
                            isActive()
                              ? "bg-secondary/80 border-border"
                              : "bg-background/60 border-border/60"
                          }`}
                        >
                          <View
                            role="button"
                            class="flex-1 min-w-0 min-h-11 flex-row items-center gap-2"
                            onPress={() => {
                              if (!isActive()) props.onSelectRemoteDevice?.(dev().id);
                            }}
                          >
                            <View
                              class={`w-2 h-2 rounded-full ${
                                isActive()
                                  ? props.remoteConnected?.()
                                    ? "bg-emerald-500"
                                    : "bg-amber-500"
                                  : "bg-muted-foreground/40"
                              }`}
                            />
                            <View class="flex-col min-w-0 flex-1">
                              <Text class="text-xs font-medium text-foreground" style={{ numberOfLines: 1 }}>
                                {dev().name}
                              </Text>
                              <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                                {info().isRelay ? L("remote.viaRelay") : "Wi-Fi"} · {info().host}
                              </Text>
                            </View>
                          </View>
                          <View class="flex-row items-center gap-1.5">
                            <If
                              when={isActive()}
                              else={
                                <View
                                  role="button"
                                  class="h-11 px-3 rounded-xl bg-background border border-border/80 items-center justify-center active:scale-95"
                                  onPress={() => props.onSelectRemoteDevice?.(dev().id)}
                                >
                                  <Text class="text-xs font-medium text-foreground">
                                    {L("remote.switchDevice")}
                                  </Text>
                                </View>
                              }
                            >
                              <View class="px-2 py-0.5 rounded-full bg-emerald-500/15">
                                <Text class="text-xs font-medium text-emerald-800 dark:text-emerald-400">
                                  {L("remote.activeDevice")}
                                </Text>
                              </View>
                            </If>
                            <If when={Boolean(props.onUnpairDesktop)}>
                              <ConfirmActionButton
                                label={L("common.delete")}
                                confirmLabel={L("common.deleteShort")}
                                onConfirm={() => props.onUnpairDesktop?.(dev().id)}
                              />
                            </If>
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>

              {/* The computer's screen */}
              <If when={Boolean(props.remoteConnected?.()) && Boolean(props.onOpenRemoteScreen)}>
                <View
                  role="button"
                  class="w-full h-11 px-4 rounded-full bg-accent items-center justify-center active:opacity-85 transition-all"
                  onPress={props.onOpenRemoteScreen}
                >
                  <Text class="text-sm font-semibold text-accent-foreground">
                    {L("mobileOnboard.openRemoteScreenBtn")}
                  </Text>
                </View>
              </If>

              <If
                when={(props.remoteDevices?.().length ?? 0) === 0 || addingComputer()}
                else={
                  <View
                    role="button"
                    class="w-full h-11 px-4 rounded-full bg-secondary border border-border items-center justify-center active:opacity-85"
                    onPress={() => addingComputer.set(true)}
                  >
                    <Text class="text-sm font-medium text-foreground">{L("remote.addAnotherDesktop")}</Text>
                  </View>
                }
              >
                <View class="flex-col gap-2">
                  <PairComputerForm
                    locale={props.locale}
                    onPairLink={(raw) => props.onPairDesktop?.(raw) ?? false}
                    onNotice={props.onNotice}
                    onDone={() => addingComputer.set(false)}
                  />
                  <If when={(props.remoteDevices?.().length ?? 0) > 0 && addingComputer()}>
                    <View
                      role="button"
                      class="w-full h-11 rounded-full bg-secondary border border-border items-center justify-center active:opacity-80"
                      onPress={() => addingComputer.set(false)}
                    >
                      <Text class="text-sm font-medium text-muted-foreground">
                        {L("common.cancel")}
                      </Text>
                    </View>
                  </If>
                </View>
              </If>
            </View>
          </If>
        </View>
      </View>

      <If when={props.desktop}>
        <View class="flex-col gap-1.5">
          <SectionLabel id="settings.sectionDevApi" title={L("settings.sectionDevApi")} />
          <View class="rounded-2xl bg-secondary overflow-hidden">
            <View
              role="button"
              class="px-4 py-3.5 flex-row items-center justify-between gap-3 hover:bg-muted/40 transition-colors"
              onPress={() => devApiExpanded.update((v) => !v)}
            >
              <View class="flex-1 min-w-0">
                <Text class="text-sm font-medium text-foreground">
                  {L("settings.devApiTitle")}
                </Text>
                <Text class="text-xs text-muted-foreground mt-0.5">
                  http://127.0.0.1:{DEFAULT_GATEWAY_PORT} · stoa/auto · OpenAI / Anthropic
                </Text>
              </View>
              <Icon
                name={devApiExpanded() ? "chevron-down" : "chevron-right"}
                size={14}
                tone="muted"
              />
            </View>

            <If when={devApiExpanded()}>
              <View class="border-t border-border/60 flex-col">
                <View class="px-4 py-3 border-b border-border/50 flex-row items-center justify-between gap-3">
                  <Text class="text-xs text-muted-foreground flex-1">
                    {L(props.gatewayRunning() ? "settings.devApiRunning" : "settings.devApiStartHint")}
                  </Text>
                  <View
                    role="button"
                    class={`px-3 py-1.5 rounded-lg active:scale-95 shrink-0 focus-visible:ring-2 focus-visible:ring-ring ${
                      props.gatewayRunning()
                        ? "bg-background border border-border/80 hover:bg-muted/80"
                        : "bg-primary"
                    }`}
                    onPress={props.onToggleGateway}
                  >
                    <Text
                      class={`text-xs font-medium ${
                        props.gatewayRunning() ? "text-foreground" : "text-primary-foreground"
                      }`}
                    >
                      {L(props.gatewayRunning() ? "common.stop" : "common.start")}
                    </Text>
                  </View>
                </View>
                <View class="px-4 py-3 border-b border-border/50 flex-row items-center justify-between gap-3">
                  <View class="flex-1 min-w-0">
                    <Text class="text-xs font-medium text-foreground">Claude Code CLI</Text>
                    <Text
                      class="text-xs text-muted-foreground mt-0.5"
                      style={{
                        ...(getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}),
                        numberOfLines: 1,
                      }}
                    >
                      {formatEnvCommand(
                        {
                          ANTHROPIC_BASE_URL: `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`,
                          ANTHROPIC_AUTH_TOKEN: "•••",
                        },
                        "claude",
                      )}
                    </Text>
                  </View>
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-lg bg-background border border-border/80 hover:bg-muted/80 active:scale-95 shrink-0"
                    onPress={() => {
                      const tok = props.gatewayRunning() ? (getGatewayAuthToken() ?? "") : "";
                      if (!tok) {
                        props.onNotice(L("settings.devApiStartHint"));
                        return;
                      }
                      const cmd = formatEnvCommand(
                        {
                          ANTHROPIC_BASE_URL: `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`,
                          ANTHROPIC_AUTH_TOKEN: tok,
                        },
                        "claude",
                      );
                      void Clipboard.writeText(cmd).then(() => {
                        props.onNotice(L("settings.copiedClaudeCodeCmd"));
                      });
                    }}
                  >
                    <Text class="text-xs font-medium text-foreground">
                      {L("common.copy")}
                    </Text>
                  </View>
                </View>

                <View class="px-4 py-3 border-b border-border/50 flex-row items-center justify-between gap-3">
                  <View class="flex-1 min-w-0">
                    <Text class="text-xs font-medium text-foreground">Cursor, OpenAI SDK</Text>
                    <Text
                      class="text-xs text-muted-foreground mt-0.5"
                      style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                    >
                      http://127.0.0.1:{DEFAULT_GATEWAY_PORT}/v1 · model: stoa/auto
                    </Text>
                  </View>
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-lg bg-background border border-border/80 hover:bg-muted/80 active:scale-95 shrink-0"
                    onPress={() => {
                      const url = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/v1`;
                      void Clipboard.writeText(url).then(() => {
                        props.onNotice(L("connectors.copiedGatewayUrl", { url }));
                      });
                    }}
                  >
                    <Text class="text-xs font-medium text-foreground">
                      {L("common.copy")}
                    </Text>
                  </View>
                </View>

                <View class="px-4 py-3 flex-row items-center justify-between gap-3">
                  <View class="flex-1 min-w-0">
                    <Text class="text-xs font-medium text-foreground">{L("settings.devApiToken")}</Text>
                    <Text
                      class="text-xs text-muted-foreground mt-0.5"
                      style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                    >
                      {props.gatewayRunning() && getGatewayAuthToken()
                        ? `${getGatewayAuthToken()!.slice(0, 8)}••••••••`
                        : L("settings.devApiTokenLater")}
                    </Text>
                  </View>
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-lg bg-background border border-border/80 hover:bg-muted/80 active:scale-95 shrink-0"
                    onPress={() => {
                      const tok = props.gatewayRunning() ? (getGatewayAuthToken() ?? "") : "";
                      if (!tok) {
                        props.onNotice(L("settings.devApiStartHint"));
                        return;
                      }
                      void Clipboard.writeText(tok).then(() => {
                        props.onNotice(L("common.copied"));
                      });
                    }}
                  >
                    <Text class="text-xs font-medium text-foreground">
                      {L("common.copy")}
                    </Text>
                  </View>
                </View>
              </View>
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
