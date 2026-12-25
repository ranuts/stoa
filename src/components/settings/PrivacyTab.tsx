import { Clipboard, Image, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  DEFAULT_GATEWAY_PORT,
  getGatewayAuthToken,
  getGatewayLanIp,
  getMobilePairingLink,
} from "../../gateway";
import { tr, type I18nKey } from "../../i18n";
import { renderQrSvgDataUrl } from "../../qr";
import { formatDisplayRemoteHost } from "../../remote-client";
import { getMonoFontFamily } from "../../theme";
import { PermissionsCard } from "./PermissionsCard";
import {
  ConfirmActionButton,
  SectionLabel,
  SegmentedRow,
  SettingsPageHeader,
  SwitchRow,
  type SettingsModalProps,
} from "./shared";

export function PrivacyTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const pairInput = signal("");
  const relayExpanded = signal(false);
  const relayDraft = signal("");
  const showQr = signal(false);

  const pairingQrDataUrl = () => {
    if (!showQr() || !props.gatewayRunning()) return "";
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
      <SettingsPageHeader
        title={L("settings.tabPrivacy")}
        subtitle={L("settings.privacySubtitle")}
      />

      {/* Section 1: Agent Execution Safety & Local Tools */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.sectionSafety")} />
        <View class="rounded-xl bg-card border border-border/80">
          <SegmentedRow
            label={L("settings.defaultPermLabel")}
            desc={L("settings.defaultPermDesc")}
            value={props.permissionMode}
            options={[
              { id: "ask", label: L("composer.permAsk") },
              { id: "readonly", label: L("composer.permReadonly") },
              { id: "auto", label: L("composer.permAuto") },
            ]}
            onChange={props.onSetPermissionMode}
          />
          <SwitchRow
            label={L("advanced.localTools")}
            desc={L("settings.localToolsDesc")}
            checked={props.toolsEnabled()}
            last
            onToggle={props.onToggleTools}
          />
        </View>
      </View>

      {/* Section 2: macOS System Permissions */}
      <If when={props.desktop && props.isMac}>
        <PermissionsCard locale={props.locale} />
      </If>

      {/* Section 3: Local AI Gateway & Mobile Companion Bridge */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.sectionGateway")} />
        <View class="rounded-xl bg-card border border-border/80">
          <If when={props.desktop}>
            <View class="px-4 py-3.5 flex-col gap-2.5">
              <View class="flex-row items-center justify-between gap-3">
                <View class="flex-1 min-w-0">
                  <Text class="text-[13px] font-medium text-foreground">
                    {L("connectors.gatewayTitle")}
                  </Text>
                  <Text class="text-[11.5px] text-muted-foreground mt-0.5">
                    {L("settings.gatewayAnthropicDesc")}
                  </Text>
                </View>
                <View
                  role="button"
                  class={`px-3 py-1.5 rounded-[8px] active:scale-95 transition-all ${
                    props.gatewayRunning()
                      ? "bg-muted border border-border"
                      : "bg-primary hover:opacity-90"
                  }`}
                  onPress={props.onToggleGateway}
                >
                  <Text
                    class={`text-[11.5px] font-medium ${
                      props.gatewayRunning() ? "text-foreground" : "text-primary-foreground"
                    }`}
                  >
                    {props.gatewayRunning() ? props.t().stop : props.t().start}
                  </Text>
                </View>
              </View>

              <If when={props.gatewayRunning()}>
                <View class="px-3 py-2.5 rounded-[10px] bg-secondary/70 border border-border/60 flex-col gap-2.5">
                  <View class="flex-row items-center justify-between gap-2 flex-wrap">
                    <View class="flex-col gap-0.5 flex-1 min-w-[200px]">
                      <Text class="text-[11.5px] font-medium text-foreground">
                        {relayInfo().host
                          ? `5G Relay: ${relayInfo().host}${relayInfo().hasSecret ? " · Auth" : ""}`
                          : getGatewayLanIp()
                            ? `LAN: http://${getGatewayLanIp()}:${DEFAULT_GATEWAY_PORT}`
                            : `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`}
                      </Text>
                      <Text class="text-[10.5px] text-muted-foreground">
                        Bearer / x-api-key:{" "}
                        {getGatewayAuthToken()
                          ? `${getGatewayAuthToken()!.slice(0, 8)}••••`
                          : "Auto"}
                      </Text>
                    </View>
                    <View class="flex-row flex-wrap items-center gap-1.5">
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-[7px] bg-primary hover:opacity-90 active:scale-95"
                        onPress={() => {
                          const tok = getGatewayAuthToken() ?? "";
                          const cmd = `ANTHROPIC_BASE_URL=http://127.0.0.1:${DEFAULT_GATEWAY_PORT} ANTHROPIC_AUTH_TOKEN=${tok} claude`;
                          void Clipboard.writeText(cmd).then(() => {
                            props.onNotice(L("settings.copiedClaudeCodeCmd"));
                          });
                        }}
                      >
                        <Text class="text-[11px] font-medium text-primary-foreground">
                          {L("settings.copyClaudeCodeCmd")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-[7px] bg-card border border-border hover:bg-muted/80 active:scale-95"
                        onPress={() => {
                          const url = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/v1`;
                          void Clipboard.writeText(url).then(() => {
                            props.onNotice(L("connectors.copiedGatewayUrl", { url }));
                          });
                        }}
                      >
                        <Text class="text-[11px] font-medium text-foreground">
                          {L("settings.copyOpenAiUrl")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-[7px] bg-card border border-border hover:bg-muted/80 active:scale-95"
                        onPress={() => {
                          const tok = getGatewayAuthToken() ?? "";
                          if (!tok) return;
                          void Clipboard.writeText(tok).then(() => {
                            props.onNotice(L("common.copied"));
                          });
                        }}
                      >
                        <Text class="text-[11px] font-medium text-foreground">
                          {L("settings.copyGatewayToken")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-[7px] bg-card border border-border hover:bg-muted/80 active:scale-95"
                        onPress={copyDesktopPairingLink}
                      >
                        <Text class="text-[11px] font-medium text-foreground">
                          {L("settings.copyPairLink")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class={`px-2.5 py-1 rounded-[7px] border active:scale-95 ${
                          showQr()
                            ? "bg-primary border-primary"
                            : "bg-card border-border hover:bg-muted/80"
                        }`}
                        onPress={() => showQr.update((v) => !v)}
                      >
                        <Text
                          class={`text-[11px] font-medium ${
                            showQr() ? "text-primary-foreground" : "text-foreground"
                          }`}
                        >
                          {props.locale() === "zh" ? "扫码配对" : "QR Code"}
                        </Text>
                      </View>
                    </View>
                  </View>

                  <If when={showQr() && Boolean(pairingQrDataUrl())}>
                    <View class="p-3 rounded-[10px] bg-background border border-border/70 flex-row items-center gap-3.5">
                      <View class="p-1.5 rounded-lg bg-white border border-border/60 shrink-0">
                        <Image src={pairingQrDataUrl()} class="w-36 h-36" />
                      </View>
                      <View class="flex-1 min-w-0 flex-col gap-1">
                        <Text class="text-[12.5px] font-medium text-foreground">
                          {props.locale() === "zh"
                            ? "手机扫码一键配对"
                            : "Scan with Phone Camera to Pair"}
                        </Text>
                        <Text class="text-[11px] text-muted-foreground leading-4">
                          {props.locale() === "zh"
                            ? "用 iPhone / 安卓相机扫描此二维码，会自动拉起 Stoa 移动端并加密保存凭证。"
                            : "Point your iPhone or Android camera here to open Stoa Mobile and pair automatically."}
                        </Text>
                      </View>
                    </View>
                  </If>
                  <View class="px-2.5 py-1.5 rounded-[7px] bg-background/80 border border-border/60">
                    <Text
                      class="text-[10.5px] text-muted-foreground"
                      style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
                    >
                      ANTHROPIC_BASE_URL=http://127.0.0.1:{DEFAULT_GATEWAY_PORT} ANTHROPIC_AUTH_TOKEN=•••• claude
                    </Text>
                  </View>
                </View>
              </If>

              {/* Progressive-Disclosure 5G Self-Hosted Relay Configuration */}
              <If when={Boolean(props.onSaveCustomRelayUrl)}>
                <View class="pt-2.5 border-t border-border/60 flex-col gap-2">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-1 min-w-0">
                      <Text class="text-[12.5px] font-medium text-foreground">
                        {L("settings.relayTitle")}
                      </Text>
                      <Text class="text-[11px] text-muted-foreground mt-0.5">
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
                      class="px-2.5 py-1 rounded-[7px] bg-card border border-border hover:bg-muted/80 active:scale-95"
                      onPress={() => {
                        if (relayExpanded()) {
                          relayExpanded.set(false);
                        } else {
                          openRelayEditor();
                        }
                      }}
                    >
                      <Text class="text-[11px] font-medium text-foreground">
                        {relayExpanded()
                          ? L("common.cancel")
                          : relayInfo().host
                            ? L("settings.relayEdit")
                            : L("settings.relayConfigure")}
                      </Text>
                    </View>
                  </View>

                  <If when={relayExpanded()}>
                    <View class="p-2.5 rounded-[9px] bg-secondary/60 border border-border/60 flex-col gap-2">
                      <Input
                        class="w-full px-3 py-1.5 rounded-[8px] bg-background border border-input text-[12px] text-foreground"
                        placeholder="https://your-relay.workers.dev?key=..."
                        value={relayDraft()}
                        onChange={(e) => relayDraft.set(e.value)}
                        onSubmit={() => {
                          props.onSaveCustomRelayUrl?.(relayDraft().trim());
                          relayExpanded.set(false);
                        }}
                      />
                      <View class="flex-row items-center justify-between gap-2 flex-wrap">
                        <Text class="text-[10.5px] text-muted-foreground flex-1 min-w-[180px]">
                          {L("settings.relayHint")}
                        </Text>
                        <View class="flex-row items-center gap-1.5">
                          <If when={Boolean(relayInfo().host)}>
                            <View
                              role="button"
                              class="px-2.5 py-1 rounded-[7px] bg-card border border-border hover:bg-muted/80 active:scale-95"
                              onPress={() => {
                                props.onSaveCustomRelayUrl?.("");
                                relayDraft.set("");
                                relayExpanded.set(false);
                              }}
                            >
                              <Text class="text-[11px] font-medium text-muted-foreground">
                                {L("settings.relayClear")}
                              </Text>
                            </View>
                          </If>
                          <View
                            role="button"
                            class="px-3 py-1 rounded-[7px] bg-primary hover:opacity-90 active:scale-95"
                            onPress={() => {
                              props.onSaveCustomRelayUrl?.(relayDraft().trim());
                              relayExpanded.set(false);
                            }}
                          >
                            <Text class="text-[11px] font-medium text-primary-foreground">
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
                  <Text class="text-[13px] font-medium text-foreground">
                    {L("settings.mobileBridgeTitle")}
                  </Text>
                  <Text class="text-[11.5px] text-muted-foreground mt-0.5">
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
                          class={`px-3 py-2 rounded-[9px] border flex-row items-center justify-between gap-2 ${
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
                              <Text class="text-[12px] font-medium text-foreground" style={{ numberOfLines: 1 }}>
                                {dev().name}
                              </Text>
                              <Text class="text-[10.5px] text-muted-foreground" style={{ numberOfLines: 1 }}>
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
                                  class="px-2 py-1 rounded-[6px] bg-card border border-border active:scale-95"
                                  onPress={() => props.onSelectRemoteDevice?.(dev().id)}
                                >
                                  <Text class="text-[10.5px] font-medium text-foreground">
                                    {props.locale() === "zh" ? "切换" : "Use"}
                                  </Text>
                                </View>
                              }
                            >
                              <View class="px-2 py-0.5 rounded-full bg-emerald-500/15">
                                <Text class="text-[10px] font-medium text-emerald-600">
                                  {props.locale() === "zh" ? "当前" : "Active"}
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

              {/* 1-Tap Clipboard Pair (adds another desktop or updates existing) */}
              <View
                role="button"
                class="w-full py-2.5 px-3 rounded-[9px] bg-primary items-center justify-center active:scale-[0.99] transition-all"
                onPress={pasteAndPairFromClipboard}
              >
                <Text class="text-[12.5px] font-medium text-primary-foreground">
                  {(props.remoteDevices?.().length ?? 0) > 0
                    ? props.locale() === "zh"
                      ? "从剪贴板添加另一台电脑"
                      : "Add Another Desktop from Clipboard"
                    : L("settings.mobilePastePair")}
                </Text>
              </View>

              <View class="flex-row items-center gap-2">
                <Input
                  class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-input text-[12px] text-foreground"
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
                  class="px-3 py-1.5 rounded-[8px] bg-card border border-border active:scale-95"
                  onPress={() => {
                    const v = pairInput().trim();
                    if (!v) return;
                    props.onPairDesktop?.(v);
                    pairInput.set("");
                  }}
                >
                  <Text class="text-[11.5px] font-medium text-foreground">
                    {L("settings.mobilePairBtn")}
                  </Text>
                </View>
              </View>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}
