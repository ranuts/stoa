import { Clipboard, effect, Image, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { revealPath } from "nsh/desktop";
import {
  DEFAULT_GATEWAY_PORT,
  getGatewayAuthToken,
  getGatewayLanIp,
  getMobilePairingLink,
} from "../../gateway";
import { tr, type I18nKey } from "../../i18n";
import { appNotifications, clearAllNotifications } from "../../notifications";
import { renderQrSvgDataUrl } from "../../qr";
import { formatDisplayRemoteHost } from "../../remote-client";
import {
  clearAllStoredCredentials,
  clearPartialDownloads,
  clearRuntimeBinaries,
  clearRuntimeCaches,
  deleteLocalModelFile,
  formatBytes,
  inspectStorageUsage,
  inspectStoredCredentials,
  summarizeExternalModelCaches,
  type ExternalCacheGroup,
  type StorageUsageReport,
  type StoredCredentialEntry,
} from "../../storage-maintenance";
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
  const storageUsage = signal<StorageUsageReport | null>(null);
  const externalCaches = signal<ExternalCacheGroup[]>([]);
  const storedCreds = signal<StoredCredentialEntry[]>([]);
  const modelsListOpen = signal(false);
  const storageBusy = signal(false);

  const refreshStorageUsage = () => {
    storageBusy.set(true);
    const jobs: [
      Promise<StorageUsageReport | null>,
      Promise<ExternalCacheGroup[]>,
      Promise<StoredCredentialEntry[]>,
    ] = [
      props.desktop ? inspectStorageUsage() : Promise.resolve(null),
      props.desktop ? summarizeExternalModelCaches(props.externalGgufs()) : Promise.resolve([]),
      inspectStoredCredentials(),
    ];
    void Promise.all(jobs)
      .then(([report, ext, creds]) => {
        if (report) storageUsage.set(report);
        externalCaches.set(ext);
        storedCreds.set(creds);
      })
      .finally(() => {
        storageBusy.set(false);
      });
  };

  effect(() => {
    refreshStorageUsage();
  });

  const handleClearRuntimeCaches = () => {
    if (storageBusy()) return;
    storageBusy.set(true);
    void clearRuntimeCaches()
      .then((res) => {
        props.onNotice(
          res.removedFiles > 0
            ? L("storage.clearedCacheNotice", {
                size: formatBytes(res.freedBytes),
                count: res.removedFiles,
              })
            : L("storage.nothingToClear"),
        );
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

  const handleClearPartialDownloads = () => {
    if (storageBusy()) return;
    storageBusy.set(true);
    void clearPartialDownloads()
      .then((res) => {
        props.onNotice(
          res.removedFiles > 0
            ? L("storage.clearedPartialsNotice", {
                size: formatBytes(res.freedBytes),
                count: res.removedFiles,
              })
            : L("storage.nothingToClear"),
        );
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

  const handleDeleteLocalModel = (filePath: string, name: string) => {
    if (storageBusy()) return;
    if (props.runningModelId()) {
      props.onStopEngine();
    }
    storageBusy.set(true);
    void deleteLocalModelFile(filePath)
      .then((res) => {
        if (res.ok) {
          props.onNotice(
            L("storage.deletedModelNotice", { name, size: formatBytes(res.freedBytes) }),
          );
          props.onScanExternalGgufs();
        } else if (res.error) {
          props.onNotice(res.error);
        }
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

  const handleClearRuntimeBinaries = () => {
    if (storageBusy()) return;
    if (props.runningModelId()) {
      props.onStopEngine();
    }
    storageBusy.set(true);
    void clearRuntimeBinaries()
      .then((res) => {
        props.onNotice(
          res.removedFiles > 0
            ? L("storage.clearedRuntimeNotice", {
                size: formatBytes(res.freedBytes),
                count: res.removedFiles,
              })
            : L("storage.nothingToClear"),
        );
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

  const handleClearAllCredentials = () => {
    if (storageBusy()) return;
    storageBusy.set(true);
    void clearAllStoredCredentials()
      .then((count) => {
        props.onCredentialsCleared?.();
        props.onNotice(L("storage.clearedCredsNotice", { count }));
      })
      .finally(() => {
        storageBusy.set(false);
        refreshStorageUsage();
      });
  };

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
                  <Text class="text-sm font-medium text-foreground">
                    {L("connectors.gatewayTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground mt-0.5">
                    {L("settings.gatewayAnthropicDesc")}
                  </Text>
                </View>
                <View
                  role="button"
                  class={`px-3 py-1.5 rounded-lg active:scale-95 transition-all ${
                    props.gatewayRunning()
                      ? "bg-muted border border-border"
                      : "bg-primary hover:opacity-90"
                  }`}
                  onPress={props.onToggleGateway}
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

              <If when={props.gatewayRunning()}>
                <View class="px-3 py-2.5 rounded-xl bg-secondary/70 border border-border/60 flex-col gap-2.5">
                  <View class="flex-row items-center justify-between gap-2 flex-wrap">
                    <View class="flex-col gap-0.5 flex-1 min-w-48">
                      <Text class="text-xs font-medium text-foreground">
                        {relayInfo().host
                          ? `5G Relay: ${relayInfo().host}${relayInfo().hasSecret ? " · Auth" : ""}`
                          : getGatewayLanIp()
                            ? `LAN: http://${getGatewayLanIp()}:${DEFAULT_GATEWAY_PORT}`
                            : `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}`}
                      </Text>
                      <Text class="text-xs text-muted-foreground">
                        Bearer / x-api-key:{" "}
                        {getGatewayAuthToken()
                          ? `${getGatewayAuthToken()!.slice(0, 8)}••••`
                          : "Auto"}
                      </Text>
                    </View>
                    <View class="flex-row flex-wrap items-center gap-1.5">
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-md bg-primary hover:opacity-90 active:scale-95"
                        onPress={() => {
                          const tok = getGatewayAuthToken() ?? "";
                          const cmd = `ANTHROPIC_BASE_URL=http://127.0.0.1:${DEFAULT_GATEWAY_PORT} ANTHROPIC_AUTH_TOKEN=${tok} claude`;
                          void Clipboard.writeText(cmd).then(() => {
                            props.onNotice(L("settings.copiedClaudeCodeCmd"));
                          });
                        }}
                      >
                        <Text class="text-xs font-medium text-primary-foreground">
                          {L("settings.copyClaudeCodeCmd")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-md bg-card border border-border hover:bg-muted/80 active:scale-95"
                        onPress={() => {
                          const url = `http://127.0.0.1:${DEFAULT_GATEWAY_PORT}/v1`;
                          void Clipboard.writeText(url).then(() => {
                            props.onNotice(L("connectors.copiedGatewayUrl", { url }));
                          });
                        }}
                      >
                        <Text class="text-xs font-medium text-foreground">
                          {L("settings.copyOpenAiUrl")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-md bg-card border border-border hover:bg-muted/80 active:scale-95"
                        onPress={() => {
                          const tok = getGatewayAuthToken() ?? "";
                          if (!tok) return;
                          void Clipboard.writeText(tok).then(() => {
                            props.onNotice(L("common.copied"));
                          });
                        }}
                      >
                        <Text class="text-xs font-medium text-foreground">
                          {L("settings.copyGatewayToken")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-md bg-card border border-border hover:bg-muted/80 active:scale-95"
                        onPress={copyDesktopPairingLink}
                      >
                        <Text class="text-xs font-medium text-foreground">
                          {L("settings.copyPairLink")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class={`px-2.5 py-1 rounded-md border active:scale-95 ${
                          showQr()
                            ? "bg-primary border-primary"
                            : "bg-card border-border hover:bg-muted/80"
                        }`}
                        onPress={() => showQr.update((v) => !v)}
                      >
                        <Text
                          class={`text-xs font-medium ${
                            showQr() ? "text-primary-foreground" : "text-foreground"
                          }`}
                        >
                          {L("remote.qrBtn")}
                        </Text>
                      </View>
                    </View>
                  </View>

                  <If when={showQr() && Boolean(pairingQrDataUrl())}>
                    <View class="p-3 rounded-xl bg-background border border-border/70 flex-row items-center gap-3.5">
                      <View class="p-1.5 rounded-lg bg-white border border-border/60 shrink-0">
                        <Image src={pairingQrDataUrl()} class="w-36 h-36" />
                      </View>
                      <View class="flex-1 min-w-0 flex-col gap-1">
                        <Text class="text-sm font-medium text-foreground">
                          {L("remote.qrTitle")}
                        </Text>
                        <Text class="text-xs text-muted-foreground leading-4">
                          {L("remote.qrDesc")}
                        </Text>
                      </View>
                    </View>
                  </If>
                  <View class="px-2.5 py-1.5 rounded-md bg-background/80 border border-border/60">
                    <Text
                      class="text-xs text-muted-foreground"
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
                        class="w-full px-3 py-1.5 rounded-lg bg-background border border-input text-xs text-foreground"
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
                                <Text class="text-xs font-medium text-emerald-600">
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

              {/* 1-Tap Clipboard Pair (adds another desktop or updates existing) */}
              <View
                role="button"
                class="w-full py-2.5 px-3 rounded-lg bg-primary items-center justify-center active:scale-95 transition-all"
                onPress={pasteAndPairFromClipboard}
              >
                <Text class="text-sm font-medium text-primary-foreground">
                  {(props.remoteDevices?.().length ?? 0) > 0
                    ? L("remote.addAnotherDesktop")
                    : L("settings.mobilePastePair")}
                </Text>
              </View>

              <View class="flex-row items-center gap-2">
                <Input
                  class="flex-1 px-3 py-1.5 rounded-lg bg-background border border-input text-xs text-foreground"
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
                  class="px-3 py-1.5 rounded-lg bg-card border border-border active:scale-95"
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
            </View>
          </If>
        </View>
      </View>

      {/* Section 4: Local Storage & Cache Management */}
      <View class="flex-col gap-1.5">
        <View class="flex-row items-center justify-between">
          <SectionLabel title={L("storage.sectionTitle")} />
          <If when={props.desktop && Boolean(storageUsage())}>
            <Text class="text-xs text-muted-foreground" style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}>
              {L("storage.totalLabel", { size: formatBytes(storageUsage()?.totalBytes ?? 0) })}
            </Text>
          </If>
        </View>
        <View class="rounded-xl bg-card border border-border/80">
          <If when={props.desktop}>
            <View class="px-4 py-3.5 flex-col gap-3">
              <Text class="text-xs text-muted-foreground leading-4">
                {L("storage.desktopDesc")}
              </Text>

              <View class="rounded-xl bg-secondary/60 border border-border/60 px-3 py-2 flex-col gap-1.5">
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-foreground">{L("storage.kvSlots")}</Text>
                  <Text class="text-xs text-muted-foreground" style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}>
                    {formatBytes(storageUsage()?.kvSlotsBytes ?? 0)} · {storageUsage()?.kvSlotsCount ?? 0}
                  </Text>
                </View>
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-foreground">{L("storage.tempCache")}</Text>
                  <Text class="text-xs text-muted-foreground" style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}>
                    {formatBytes(storageUsage()?.tempCacheBytes ?? 0)} · {storageUsage()?.tempCacheCount ?? 0}
                  </Text>
                </View>
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-foreground">{L("storage.partialDownloads")}</Text>
                  <Text class="text-xs text-muted-foreground" style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}>
                    {formatBytes(storageUsage()?.partialDownloadsBytes ?? 0)} · {storageUsage()?.partialDownloadsCount ?? 0}
                  </Text>
                </View>
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-foreground">{L("storage.runtimeBinaries")}</Text>
                  <Text class="text-xs text-muted-foreground" style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}>
                    {formatBytes(storageUsage()?.runtimeBytes ?? 0)} · {storageUsage()?.runtimeCount ?? 0}
                  </Text>
                </View>
                <View class="h-px bg-border/60 my-0.5" />
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-muted-foreground">{L("storage.threadsData")}</Text>
                  <Text class="text-xs text-muted-foreground" style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}>
                    {formatBytes(storageUsage()?.threadsBytes ?? 0)} · {storageUsage()?.threadsCount ?? 0}
                  </Text>
                </View>
                <View class="flex-row items-center justify-between gap-2">
                  <Text class="text-xs text-muted-foreground">{L("storage.modelsData")}</Text>
                  <View class="flex-row items-center gap-2">
                    <Text class="text-xs text-muted-foreground" style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}>
                      {formatBytes(storageUsage()?.modelsBytes ?? 0)} · {storageUsage()?.modelsCount ?? 0}
                    </Text>
                    <If when={(storageUsage()?.modelFiles.length ?? 0) > 0}>
                      <View
                        role="button"
                        class="px-1.5 py-0.5 rounded bg-card border border-border/80 hover:bg-muted active:scale-95"
                        onPress={() => modelsListOpen.update((v) => !v)}
                      >
                        <Text class="text-xs font-medium text-foreground">
                          {modelsListOpen() ? L("storage.hideModelsBtn") : L("storage.manageModelsBtn")}
                        </Text>
                      </View>
                    </If>
                  </View>
                </View>
              </View>

              {/* Expandable Per-Model Delete List (GGUF + Whisper) */}
              <If when={modelsListOpen() && (storageUsage()?.modelFiles.length ?? 0) > 0}>
                <View class="rounded-lg bg-secondary/40 border border-border/60 p-2 flex-col gap-1.5">
                  <Each of={storageUsage()?.modelFiles ?? []} key={(m) => m.path}>
                    {(m) => (
                      <View class="flex-row items-center justify-between gap-2 px-2 py-1.5 rounded-md bg-card/70 border border-border/40">
                        <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
                          <View class="px-1.5 py-0.5 rounded bg-secondary">
                            <Text class="text-xs font-medium text-muted-foreground">
                              {m().kind === "whisper" ? "Whisper" : "GGUF"}
                            </Text>
                          </View>
                          <Text class="text-xs text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
                            {m().name}
                          </Text>
                        </View>
                        <View class="flex-row items-center gap-2 shrink-0">
                          <Text class="text-xs text-muted-foreground" style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}>
                            {formatBytes(m().size)}
                          </Text>
                          <ConfirmActionButton
                            label={L("common.delete")}
                            confirmLabel={L("common.deleteShort")}
                            onConfirm={() => handleDeleteLocalModel(m().path, m().name)}
                          />
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </If>

              <View class="flex-row flex-wrap items-center gap-1.5">
                <View
                  role="button"
                  class="px-2.5 py-1.5 rounded-lg bg-primary hover:opacity-90 active:scale-95 transition-all"
                  onPress={handleClearRuntimeCaches}
                >
                  <Text class="text-xs font-medium text-primary-foreground">
                    {storageBusy() ? L("storage.working") : L("storage.clearCachesBtn")}
                  </Text>
                </View>
                <If when={(storageUsage()?.partialDownloadsCount ?? 0) > 0}>
                  <ConfirmActionButton
                    label={L("storage.clearPartialsBtn")}
                    confirmLabel={L("common.deleteShort")}
                    onConfirm={handleClearPartialDownloads}
                  />
                </If>
                <If when={(storageUsage()?.runtimeCount ?? 0) > 0}>
                  <ConfirmActionButton
                    label={L("storage.clearRuntimeBtn")}
                    confirmLabel={L("common.deleteShort")}
                    onConfirm={handleClearRuntimeBinaries}
                  />
                </If>
                <If when={Boolean(props.onExportThreadsBackup)}>
                  <View
                    role="button"
                    class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 hover:bg-muted active:scale-95 transition-all"
                    onPress={props.onExportThreadsBackup}
                  >
                    <Text class="text-xs font-medium text-foreground">
                      {L("storage.backupThreadsBtn")}
                    </Text>
                  </View>
                </If>
                <If when={Boolean(props.onPruneOldThreads)}>
                  <ConfirmActionButton
                    label={L("storage.pruneOldThreadsBtn")}
                    confirmLabel={L("common.deleteShort")}
                    onConfirm={() => props.onPruneOldThreads?.()}
                  />
                </If>
                <View
                  role="button"
                  class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 hover:bg-muted active:scale-95 transition-all"
                  onPress={refreshStorageUsage}
                >
                  <Text class="text-xs font-medium text-foreground">
                    {L("storage.refreshBtn")}
                  </Text>
                </View>
                <If when={Boolean(storageUsage()?.dataDir)}>
                  <View
                    role="button"
                    class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 hover:bg-muted active:scale-95 transition-all"
                    onPress={() => {
                      const dir = storageUsage()?.dataDir;
                      if (dir) void revealPath(dir).catch(() => undefined);
                    }}
                  >
                    <Text class="text-xs font-medium text-muted-foreground">
                      {L("storage.openFolderBtn")}
                    </Text>
                  </View>
                </If>
              </View>

              {/* Read-Only External Shared Model Caches */}
              <If when={externalCaches().length > 0}>
                <View class="pt-2 border-t border-border/60 flex-col gap-1">
                  <Text class="text-xs font-medium text-muted-foreground">
                    {L("storage.externalCachesTitle")}
                  </Text>
                  <Each of={externalCaches()} key={(g) => g.source}>
                    {(g) => (
                      <View class="flex-row items-center justify-between gap-2">
                        <Text class="text-xs text-foreground/85">{g().source}</Text>
                        <Text class="text-xs text-muted-foreground" style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}>
                          {formatBytes(g().bytes)} · {g().count}
                        </Text>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
            </View>
          </If>

          <If when={!props.desktop}>
            <View class="px-4 py-3.5 flex-col gap-2.5">
              <View class="flex-row items-center justify-between gap-3">
                <View class="flex-1 min-w-0">
                  <Text class="text-sm font-medium text-foreground">
                    {L("storage.mobileCacheTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground mt-0.5">
                    {L("storage.mobileCacheDesc", { count: appNotifications().length })}
                  </Text>
                </View>
                <ConfirmActionButton
                  label={L("storage.clearCachesBtn")}
                  confirmLabel={L("common.deleteShort")}
                  onConfirm={() => {
                    clearAllNotifications();
                    props.onNotice(L("storage.mobileClearedNotice"));
                  }}
                />
              </View>
              <If when={Boolean(props.onExportThreadsBackup)}>
                <View class="flex-row flex-wrap items-center gap-1.5">
                  <View
                    role="button"
                    class="px-2.5 py-1.5 rounded-lg bg-secondary border border-border/80 active:scale-95"
                    onPress={props.onExportThreadsBackup}
                  >
                    <Text class="text-xs font-medium text-foreground">
                      {L("storage.backupThreadsBtn")}
                    </Text>
                  </View>
                  <If when={Boolean(props.onPruneOldThreads)}>
                    <ConfirmActionButton
                      label={L("storage.pruneOldThreadsBtn")}
                      confirmLabel={L("common.deleteShort")}
                      onConfirm={() => props.onPruneOldThreads?.()}
                    />
                  </If>
                </View>
              </If>
            </View>
          </If>

          {/* Stored Credentials Inventory & Sign-Out All (all platforms) */}
          <View class="px-4 py-3 border-t border-border/60 flex-col gap-2">
            <View class="flex-row items-center justify-between gap-2">
              <View class="flex-1 min-w-0">
                <Text class="text-xs font-medium text-foreground">
                  {L("storage.credentialsTitle")}
                </Text>
                <Text class="text-xs text-muted-foreground mt-0.5">
                  {storedCreds().length > 0
                    ? L("storage.credentialsCount", { count: storedCreds().length })
                    : L("storage.credentialsEmpty")}
                </Text>
              </View>
              <If when={storedCreds().length > 0}>
                <ConfirmActionButton
                  label={L("storage.clearCredsBtn")}
                  confirmLabel={L("common.deleteShort")}
                  onConfirm={handleClearAllCredentials}
                />
              </If>
            </View>
            <If when={storedCreds().length > 0}>
              <View class="flex-row flex-wrap gap-1.5">
                <Each of={storedCreds()} key={(c) => c.id}>
                  {(c) => (
                    <View class="px-2 py-0.5 rounded-full bg-secondary border border-border/60">
                      <Text class="text-xs text-foreground/85">{c().label}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}
