import { Clipboard, Image, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../Icon";
import {
  DEFAULT_GATEWAY_PORT,
  getGatewayAuthToken,
  getGatewayLanIp,
  getGatewayPairPin,
  getMobilePairingLink,
} from "../../gateway";
import { tr, type I18nKey } from "../../i18n";
import { renderQrSvgDataUrl } from "../../qr";
import { formatDisplayRemoteHost } from "../../remote-client";
import { getMonoFontFamily } from "../../theme";
import {
  ConfirmActionButton,
  SectionLabel,
  SettingsPageHeader,
  type SettingsModalProps,
} from "./shared";

export function NetworkTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const pairInput = signal("");
  const showManualPair = signal(false);
  const relayExpanded = signal(false);
  const relayDraft = signal("");
  const devApiExpanded = signal(false);
  const pairingQrDataUrl = () => {
    if (!props.gatewayRunning()) return "";
    const link = getMobilePairingLink(DEFAULT_GATEWAY_PORT);
    if (!link) return "";
    try {
      return renderQrSvgDataUrl(link);
    } catch {
      return "";
    }
  };

  const relayInfo = () => formatDisplayRemoteHost(props.customRelayUrl?.() ?? "");

  const openRelayEditor = () => {
    relayDraft.set(props.customRelayUrl?.() ?? "");
    relayExpanded.set(true);
  };

  const copyDesktopPairingLink = () => {
    const link = getMobilePairingLink(DEFAULT_GATEWAY_PORT);
    if (!props.gatewayRunning() || !link) {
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

  const pasteAndPairFromClipboard = () => {
    void Clipboard.readText().then((raw) => {
      const trimmed = (raw ?? "").trim();
      if (!trimmed) {
        props.onNotice(L("settings.clipboardEmpty"));
        return;
      }
      props.onPairDesktop?.(trimmed);
    });
  };

  return (
    <View class="flex-col gap-5">
      <If when={props.desktop}>
        <SettingsPageHeader
          title={L("settings.tabNetwork")}
          subtitle={L("settings.networkSubtitle")}
        />
      </If>

      {/* Card 1: Mobile Companion Connection (Plain-Language, Zero Nested Boxes) */}
      <View class="flex-col gap-1.5">
        <If when={props.desktop}>
          <SectionLabel title={L("settings.sectionMobileSync")} />
        </If>
        <View class="rounded-2xl bg-card border border-border/80">
          <If when={props.desktop}>
            <View class="px-5 py-4 flex-col gap-4">
              <View class="flex-row items-center justify-between gap-3">
                <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                  <View
                    class={`w-2 h-2 rounded-full shrink-0 ${
                      props.gatewayRunning() ? "bg-emerald-500" : "bg-muted-foreground/40"
                    }`}
                  />
                  <View class="flex-1 min-w-0">
                    <Text class="text-sm font-medium text-foreground">
                      {L("settings.mobileBridgeHostTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground mt-0.5">
                      {L("settings.mobileBridgeHostDesc")}
                    </Text>
                  </View>
                </View>
                <View
                  role="button"
                  class={`px-3.5 py-1.5 rounded-lg active:scale-95 transition-all ${
                    props.gatewayRunning()
                      ? "bg-secondary border border-border hover:bg-muted/80"
                      : "bg-primary hover:opacity-90"
                  }`}
                  onPress={() => {
                    props.onToggleGateway();
                  }}
                >
                  <Text
                    class={`text-xs font-medium ${
                      props.gatewayRunning() ? "text-foreground" : "text-primary-foreground"
                    }`}
                  >
                    {props.gatewayRunning() ? props.t().stop : props.t().start}
                  </Text>
                </View>
              </View>

              {/* Flat, serene QR Pairing Area (zero Russian-doll nesting) */}
              <If when={props.gatewayRunning() && Boolean(pairingQrDataUrl())}>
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
                      <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                      <Text class="text-xs text-muted-foreground">
                        {relayInfo().host
                          ? `E2EE · 5G/Wi-Fi · ${relayInfo().host}`
                          : getGatewayLanIp()
                            ? `Wi-Fi · ${getGatewayLanIp()}`
                            : `127.0.0.1:${DEFAULT_GATEWAY_PORT}`}
                      </Text>
                    </View>
                    <If when={Boolean(getGatewayPairPin())}>
                      <View class="mt-0.5 px-3 py-2 rounded-xl bg-secondary/70 border border-border/60 flex-col gap-0.5">
                        <View class="flex-row items-center justify-between gap-2">
                          <Text class="text-xs text-muted-foreground">
                            {L("settings.pairPinLabel")}
                            {getGatewayLanIp() ? ` · ${getGatewayLanIp()}` : ""}
                          </Text>
                          <Text
                            class="text-base font-bold text-foreground tracking-widest"
                            style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                          >
                            {(() => {
                              const p = getGatewayPairPin() ?? "";
                              return p.length === 6 ? `${p.slice(0, 3)} ${p.slice(3)}` : p;
                            })()}
                          </Text>
                        </View>
                        <Text class="text-xs text-muted-foreground/85">
                          {L("settings.pairPinHint")}
                        </Text>
                      </View>
                    </If>
                    <View class="flex-row items-center gap-2 pt-1 flex-wrap">
                      <View
                        role="button"
                        class="px-3 py-1.5 rounded-lg bg-secondary border border-border hover:bg-muted/80 active:scale-95 transition-all"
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
                  </View>
                </View>
              </If>

              {/* Connected Mobile Devices List (Desktop Many-to-Many Management) */}
              <If when={props.gatewayRunning()}>
                <View class="pt-3.5 border-t border-border/60 flex-col gap-2">
                  <View class="flex-row items-center justify-between gap-2">
                    <Text class="text-xs font-medium text-muted-foreground">
                      {L("settings.connectedPhonesTitle", {
                        count: props.connectedMobilePeers?.().length ?? 0,
                      })}
                    </Text>
                  </View>
                  <If
                    when={(props.connectedMobilePeers?.().length ?? 0) > 0}
                    else={
                      <Text class="text-xs text-muted-foreground/80">
                        {L("settings.connectedPhonesEmpty")}
                      </Text>
                    }
                  >
                    <View class="flex-col gap-1.5">
                      <Each of={props.connectedMobilePeers?.() ?? []} key={(p) => p.id}>
                        {(peer) => (
                          <View class="px-3 py-2 rounded-xl bg-secondary/50 border border-border/60 flex-row items-center justify-between gap-2">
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
                                  {peer().transport === "relay" ? "5G Relay" : "Wi-Fi"} · {peer().ip}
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

              {/* Progressive-Disclosure 5G Self-Hosted Relay Configuration */}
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
                              auth: relayInfo().hasSecret ? " · Keychain Auth" : "",
                            })
                          : L("settings.relayLanOnlyStatus")}
                      </Text>
                    </View>
                    <View
                      role="button"
                      class="px-2.5 py-1 rounded-md bg-card border border-border hover:bg-muted/80 active:scale-95"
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
                    <View class="p-2.5 rounded-lg bg-secondary/60 border border-border/60 flex-col gap-2">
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
                              class="px-2.5 py-1 rounded-md bg-card border border-border hover:bg-muted/80 active:scale-95"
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
                              {props.gatewayRunning()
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
                      return `${props.remoteConnected?.() ? "● Connected" : "○ Waiting"} · ${active?.name ?? "Desktop"}${info ? ` (${info.isRelay ? "5G" : "LAN"})` : ""}`;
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
                            class="flex-1 min-w-0 flex-row items-center gap-2"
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
                                {info().isRelay ? "5G Relay" : "LAN"} · {info().host}
                              </Text>
                            </View>
                          </View>
                          <View class="flex-row items-center gap-1.5">
                            <If
                              when={isActive()}
                              else={
                                <View
                                  role="button"
                                  class="px-2 py-1 rounded-md bg-card border border-border active:scale-95"
                                  onPress={() => props.onSelectRemoteDevice?.(dev().id)}
                                >
                                  <Text class="text-xs font-medium text-foreground">
                                    {L("remote.switchDevice")}
                                  </Text>
                                </View>
                              }
                            >
                              <View class="px-2 py-0.5 rounded-full bg-emerald-500/15">
                                <Text class="text-xs font-medium text-emerald-600 dark:text-emerald-400">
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

              {/* Direct UU-style Remote Screen & Control entry when connected */}
              <If when={Boolean(props.remoteConnected?.()) && Boolean(props.onOpenRemoteScreen)}>
                <View
                  role="button"
                  class="w-full h-11 px-4 rounded-full bg-accent items-center justify-center active:opacity-85 transition-all"
                  onPress={props.onOpenRemoteScreen}
                >
                  <Text class="text-sm font-semibold text-white">
                    {L("mobileOnboard.openRemoteScreenBtn")}
                  </Text>
                </View>
              </If>

              {/* Concise Plain-Language Camera QR + Clipboard Guide on Mobile */}
              <If when={(props.remoteDevices?.().length ?? 0) === 0}>
                <Text class="text-xs text-muted-foreground leading-5">
                  {L("mobileOnboard.cameraQrHint")}
                </Text>
              </If>

              {/* 1-Tap Clipboard Pair */}
              <View
                role="button"
                class={`w-full h-11 px-4 rounded-full items-center justify-center active:opacity-85 transition-all ${
                  (props.remoteDevices?.().length ?? 0) > 0
                    ? "bg-secondary border border-border"
                    : "bg-accent"
                }`}
                onPress={pasteAndPairFromClipboard}
              >
                <Text
                  class={`text-sm font-semibold ${
                    (props.remoteDevices?.().length ?? 0) > 0 ? "text-foreground" : "text-white"
                  }`}
                >
                  {(props.remoteDevices?.().length ?? 0) > 0
                    ? L("remote.addAnotherDesktop")
                    : L("settings.mobilePastePair")}
                </Text>
              </View>

              {/* Progressive Disclosure for Manual Pairing Link */}
              <If
                when={showManualPair()}
                else={
                  <View
                    role="button"
                    class="py-1 items-center justify-center active:opacity-70"
                    onPress={() => showManualPair.set(true)}
                  >
                    <Text class="text-xs text-muted-foreground">
                      {L("mobileOnboard.manualPairLink")}
                    </Text>
                  </View>
                }
              >
                <View class="flex-row items-center gap-2 pt-1">
                  <Input
                    class="flex-1 h-10 px-3 rounded-xl bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground"
                    placeholder="stoa://pair?url=..."
                    value={pairInput()}
                    onChange={(e) => pairInput.set(e.value)}
                    onSubmit={() => {
                      const v = pairInput().trim();
                      if (!v) return;
                      props.onPairDesktop?.(v);
                      pairInput.set("");
                    }}
                  />
                  <View
                    role="button"
                    class="h-10 px-3.5 rounded-xl bg-secondary border border-border items-center justify-center active:scale-95"
                    onPress={() => {
                      const v = pairInput().trim();
                      if (!v) return;
                      props.onPairDesktop?.(v);
                      pairInput.set("");
                    }}
                  >
                    <Text class="text-xs font-medium text-foreground">
                      {L("settings.mobilePairBtn")}
                    </Text>
                  </View>
                </View>
              </If>
            </View>
          </If>
        </View>
      </View>

      {/* Card 2 (Desktop only): Progressive-Disclosure Developer Local API */}
      <If when={props.desktop}>
        <View class="flex-col gap-1.5">
          <SectionLabel title={L("settings.sectionDevApi")} />
          <View class="rounded-2xl bg-card border border-border/80 overflow-hidden">
            <View
              role="button"
              class="px-5 py-3.5 flex-row items-center justify-between gap-3 hover:bg-muted/40 transition-colors"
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
                <If when={!props.gatewayRunning()}>
                  <View class="px-5 py-3 border-b border-border/50 flex-row items-center justify-between gap-3 bg-secondary/40">
                    <Text class="text-xs text-muted-foreground flex-1">
                      {L("settings.devApiStartHint")}
                    </Text>
                    <View
                      role="button"
                      class="px-3 py-1.5 rounded-lg bg-primary active:scale-95 shrink-0"
                      onPress={props.onToggleGateway}
                    >
                      <Text class="text-xs font-medium text-primary-foreground">
                        {props.t().start}
                      </Text>
                    </View>
                  </View>
                </If>
                <View class="px-5 py-3 border-b border-border/50 flex-row items-center justify-between gap-3">
                  <View class="flex-1 min-w-0">
                    <Text class="text-xs font-medium text-foreground">Claude Code CLI</Text>
                    <Text
                      class="text-xs text-muted-foreground mt-0.5"
                      style={{
                        ...(getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}),
                        numberOfLines: 1,
                      }}
                    >
                      ANTHROPIC_BASE_URL=http://127.0.0.1:{DEFAULT_GATEWAY_PORT} ANTHROPIC_AUTH_TOKEN=••• claude
                    </Text>
                  </View>
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-lg bg-secondary border border-border hover:bg-muted/80 active:scale-95 shrink-0"
                    onPress={() => {
                      const tok = getGatewayAuthToken() ?? "";
                      if (!tok) {
                        props.onNotice(L("settings.devApiStartHint"));
                        return;
                      }
                      const cmd = `ANTHROPIC_BASE_URL=http://127.0.0.1:${DEFAULT_GATEWAY_PORT} ANTHROPIC_AUTH_TOKEN=${tok} claude`;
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

                <View class="px-5 py-3 border-b border-border/50 flex-row items-center justify-between gap-3">
                  <View class="flex-1 min-w-0">
                    <Text class="text-xs font-medium text-foreground">Cursor / OpenAI SDK (Auto-Router)</Text>
                    <Text
                      class="text-xs text-muted-foreground mt-0.5"
                      style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                    >
                      http://127.0.0.1:{DEFAULT_GATEWAY_PORT}/v1 · model: stoa/auto
                    </Text>
                  </View>
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-lg bg-secondary border border-border hover:bg-muted/80 active:scale-95 shrink-0"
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

                <View class="px-5 py-3 flex-row items-center justify-between gap-3">
                  <View class="flex-1 min-w-0">
                    <Text class="text-xs font-medium text-foreground">API Token</Text>
                    <Text
                      class="text-xs text-muted-foreground mt-0.5"
                      style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                    >
                      {getGatewayAuthToken()
                        ? `${getGatewayAuthToken()!.slice(0, 8)}••••••••`
                        : "Auto"}
                    </Text>
                  </View>
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-lg bg-secondary border border-border hover:bg-muted/80 active:scale-95 shrink-0"
                    onPress={() => {
                      const tok = getGatewayAuthToken() ?? "";
                      if (!tok) return;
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
