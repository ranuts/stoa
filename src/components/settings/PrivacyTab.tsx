import { Clipboard, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { DEFAULT_GATEWAY_PORT, getGatewayAuthToken, getGatewayLanIp } from "../../gateway";
import { tr, type I18nKey } from "../../i18n";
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

  const copyDesktopPairingLink = () => {
    const token = getGatewayAuthToken();
    const host = getGatewayLanIp() || "127.0.0.1";
    if (!props.gatewayRunning() || !token) {
      props.onNotice(
        props.locale() === "zh"
          ? "请先启动本地 AI 网关后再复制配对链接"
          : "Start Local AI Gateway first to generate a pairing link",
      );
      return;
    }
    const url = `http://${host}:${DEFAULT_GATEWAY_PORT}`;
    const link = `stoa://pair?url=${encodeURIComponent(url)}&token=${encodeURIComponent(token)}`;
    void Clipboard.writeText(link).then(() => {
      props.onNotice(
        props.locale() === "zh"
          ? "已复制手机端配对链接"
          : "Copied Mobile Companion pairing link",
      );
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
                <View class="px-3 py-2 rounded-[10px] bg-secondary/70 border border-border/60 flex-row items-center justify-between gap-2 flex-wrap">
                  <View class="flex-col gap-0.5 flex-1 min-w-[200px]">
                    <Text class="text-[11px] font-medium text-foreground">
                      {getGatewayLanIp() ? `LAN: http://${getGatewayLanIp()}:11435` : "http://127.0.0.1:11435"}
                    </Text>
                    <Text class="text-[10.5px] text-muted-foreground">
                      Bearer Token: {getGatewayAuthToken() ? `${getGatewayAuthToken()!.slice(0, 8)}••••` : "Auto"}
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
                </View>
              </If>
            </View>
          </If>

          <If when={!props.desktop && Boolean(props.onPairDesktop)}>
            <View class="px-4 py-3.5 flex-col gap-2.5">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-1 min-w-0">
                  <Text class="text-[13px] font-medium text-foreground">
                    {L("settings.mobileBridgeTitle")}
                  </Text>
                  <Text class="text-[11.5px] text-muted-foreground mt-0.5">
                    {props.remoteDesktop?.()
                      ? `${props.remoteConnected?.() ? "● Connected" : "○ Offline"} · ${props.remoteDesktop()!.url}`
                      : L("settings.mobileBridgeDesc")}
                  </Text>
                </View>
                <If when={Boolean(props.remoteDesktop?.()) && Boolean(props.onUnpairDesktop)}>
                  <ConfirmActionButton
                    label={L("common.delete")}
                    confirmLabel={L("common.deleteShort")}
                    onConfirm={() => props.onUnpairDesktop?.()}
                  />
                </If>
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
                  class="px-3 py-1.5 rounded-[8px] bg-primary active:scale-95"
                  onPress={() => {
                    const v = pairInput().trim();
                    if (!v) return;
                    props.onPairDesktop?.(v);
                    pairInput.set("");
                  }}
                >
                  <Text class="text-[11.5px] font-medium text-primary-foreground">Pair</Text>
                </View>
              </View>
            </View>
          </If>
        </View>
      </View>
    </View>
  );
}
