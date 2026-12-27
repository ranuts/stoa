import { Clipboard, colorScheme, computed, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Icon } from "../Icon";
import { CLI_AGENT_DEFINITIONS, detectInstalledCliAgents } from "../../cli-backend";
import {
  CLOUD_PROVIDERS,
  detectCloudProvider,
  fetchProviderModels,
  isCloudConfigReady,
  type CloudProviderPreset,
} from "../../cloud-presets";
import { evaluateModelFit, wiredLimitCommand } from "../../fit";
import { tr, type I18nKey } from "../../i18n";
import { MODELS, type ModelSpec } from "../../models";
import { isWebPlatform, openDownloadPage } from "../../platform";
import { connectOpenRouterOAuthPkce } from "../../openrouter-oauth";
import {
  buildCompliantFailoverCandidates,
  detectLocalGateways,
  getDailyUsageSummary,
  getProviderFailoverOrder,
  getProviderHealth,
  providerHealthVersion,
  setProviderFailoverOrder,
  type DetectedLocalGateway,
} from "../../provider-pool";
import { CliBackendsCard } from "./CliBackendsCard";
import { FailoverChainCard } from "./FailoverChainCard";
import { HfHubSearchCard } from "./HfHubSearchCard";
import { FormRow, SettingsPageHeader, SwitchRow, type SettingsModalProps } from "./shared";

const PRIMARY_MODELS = MODELS.slice(0, 3);
const EXTRA_MODELS = MODELS.slice(3);

export function ModelsTab(props: SettingsModalProps) {
  const isWeb = isWebPlatform();
  const cloudOnly = isWeb || !props.desktop;
  const visibleCloudProviders = computed(() =>
    // Subscriptions have a card of their own above this list
    CLOUD_PROVIDERS.filter((p) => p.category !== "cli-agent" && !(cloudOnly && p.allowEmptyKey)),
  );
  const showMoreModels = signal<boolean>(false);
  const expandedProviderId = signal<string | null>(null);
  const fetchingProviderId = signal<string | null>(null);
  const activeCloudProviderId = computed(
    () => detectCloudProvider(props.cloudConfig().baseUrl, props.cloudProviderUrls())?.id ?? null,
  );
  const oauthConnecting = signal<boolean>(false);
  const scanningLocalGw = signal<boolean>(false);
  const detectedGateways = signal<DetectedLocalGateway[]>([]);
  const failoverOrderNonce = signal<number>(0);
  const customModelDraft = signal<string>("");

  const handleOpenRouterOAuth = async (prov: CloudProviderPreset) => {
    if (oauthConnecting()) return;
    oauthConnecting.set(true);
    try {
      const { apiKey } = await connectOpenRouterOAuthPkce((msg) => props.onNotice(msg));
      props.onSaveProviderKey(prov.id, apiKey);
      props.onNotice(L("models.openrouterConnected"));
      const res = await fetchProviderModels(effectiveBaseUrl(prov), apiKey);
      if (res.ok && res.models.length > 0) {
        props.onSetProviderModels(prov.id, res.models);
      }
    } catch (err) {
      props.onNotice(err instanceof Error ? err.message : String(err));
    } finally {
      oauthConnecting.set(false);
    }
  };

  const configuredProviderCount = computed(() =>
    CLOUD_PROVIDERS.filter((p) => {
      const k = (props.cloudProviderKeys()[p.id] ?? "").trim();
      const u = (props.cloudProviderUrls()[p.id] ?? "").trim();
      if (k) return true;
      return Boolean(p.allowEmptyKey && u);
    }).length,
  );

  const failoverChain = computed(() => {
    failoverOrderNonce();
    providerHealthVersion();
    props.providerFailoverOrder?.();
    return buildCompliantFailoverCandidates({
      primaryBaseUrl: props.cloudConfig().baseUrl,
      primaryModel: props.cloudConfig().model,
      providerKeys: props.cloudProviderKeys(),
      providerUrls: props.cloudProviderUrls(),
      providerModels: props.cloudProviderModels(),
      includeCoolingDown: true,
    });
  });
  const showAllProviderModels = signal<Record<string, boolean>>({});

  const moveFailoverProvider = (providerId: string, dir: -1 | 1) => {
    const currentIds = failoverChain().map((c) => c.providerId);
    const existing = props.providerFailoverOrder?.() ?? getProviderFailoverOrder();
    const base = Array.from(new Set([...existing, ...currentIds]));
    const idx = base.indexOf(providerId);
    const nextIdx = idx + dir;
    if (idx < 0 || nextIdx < 0 || nextIdx >= base.length) return;
    const copy = [...base];
    [copy[idx], copy[nextIdx]] = [copy[nextIdx], copy[idx]];
    setProviderFailoverOrder(copy);
    props.onSetProviderFailoverOrder?.(copy);
    failoverOrderNonce.update((n) => n + 1);
  };

  const handleScanLocalGateways = async () => {
    if (scanningLocalGw()) return;
    scanningLocalGw.set(true);
    try {
      const found = await detectLocalGateways();
      detectedGateways.set(found);
      if (found.length === 0) {
        props.onNotice(L("models.scanLocalGwNone"));
      } else {
        props.onNotice(L("models.scanLocalGwFound", { count: found.length }));
      }
    } finally {
      scanningLocalGw.set(false);
    }
  };

  const handleConnectDetectedGateway = (gw: DetectedLocalGateway) => {
    props.onSaveProviderUrl("local-gateway", gw.baseUrl);
    if (gw.models.length > 0) {
      props.onSetProviderModels("local-gateway", gw.models);
      props.onActivateCloudModel("local-gateway", gw.baseUrl, gw.models[0]);
    }
    props.onNotice(L("models.localGwConnected", { name: gw.name }));
  };

  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const zh = () => props.locale() === "zh";

  const effectiveBaseUrl = (prov: CloudProviderPreset) =>
    props.cloudProviderUrls()[prov.id]?.trim() || prov.baseUrl;

  const handleFetchModels = async (prov: CloudProviderPreset) => {
    const key = (props.cloudProviderKeys()[prov.id] ?? "").trim();
    const url = effectiveBaseUrl(prov);
    const label = zh() && prov.labelZh ? prov.labelZh : prov.label;
    if (!key && !prov.isCustom) {
      props.onNotice(L("models.enterKeyFirst", { provider: label }));
      return;
    }
    fetchingProviderId.set(prov.id);
    try {
      const res = await fetchProviderModels(url, key);
      if (res.ok && res.models.length > 0) {
        props.onSetProviderModels(prov.id, res.models);
        props.onNotice(L("models.fetchSuccess", { provider: label, count: res.models.length }));
      } else {
        props.onNotice(
          L("models.fetchFailed", { provider: label, error: res.error ?? "HTTP error" }),
        );
      }
    } finally {
      fetchingProviderId.set(null);
    }
  };

  const handleAddManualModel = (prov: CloudProviderPreset) => {
    const id = customModelDraft().trim();
    if (!id) return;
    const existing = props.cloudProviderModels()[prov.id] ?? prov.models;
    const next = existing.includes(id) ? existing : [id, ...existing];
    props.onSetProviderModels(prov.id, next);
    customModelDraft.set("");
  };

  const renderModelRow = (m: () => ModelSpec) => {
    const fit = () =>
      evaluateModelFit(m().rssGb, props.contextMode(), props.hardware().usableBudgetGb);
    const cached = () => Boolean(props.cachedModels()[m().id]);
    const active = () => props.routeTarget() === "local" && props.runningModelId() === m().id;
    const busy = () => props.busyModelId() === m().id;

    return (
      <View class="px-4 py-3 border-b border-border/60 flex-row items-center justify-between gap-3">
        <View class="flex-1 min-w-0">
          <View class="flex-row items-center gap-2">
            <Text class="text-sm font-medium text-foreground">{m().name}</Text>
            <Text
              class={`text-xs ${
                fit().status === "fits"
                  ? "text-muted-foreground"
                  : fit().status === "tight"
                    ? "text-amber-600 dark:text-amber-400"
                    : "text-destructive"
              }`}
            >
              {m().quant} · {m().sizeLabel}
            </Text>
          </View>
          <Text class="text-xs text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
            {active()
              ? props.t().running
              : cached()
                ? props.t().cachedLocally
                : props.t().notCached}{" "}
            · {zh() && m().descZh ? m().descZh : m().description}
          </Text>
        </View>
        <If when={props.desktop}>
          <View class="flex-row items-center gap-1.5">
            <If
              when={
                !cached() && !m().isCustom && !active() && props.engineBackend() !== "mlx"
              }
            >
              <View
                role="button"
                class="px-3 py-1.5 rounded-lg bg-background border border-border/80 hover:bg-muted active:scale-95 transition-all"
                onPress={() => props.onDownloadModel(m())}
              >
                <Text class="text-xs font-medium text-foreground">
                  {L("models.downloadSize", { size: m().sizeLabel })}
                </Text>
              </View>
            </If>
            <If when={cached() || m().isCustom || active() || props.engineBackend() === "mlx"}>
            <View
              role="button"
              class={`px-3 py-1.5 rounded-lg transition-all ${
                active() ? "bg-background border border-border/80 hover:bg-muted" : "bg-primary"
              } ${busy() ? "opacity-60" : "active:scale-95"}`}
              onPress={() => {
                if (busy()) return;
                props.onSetRouteTarget("local");
                if (active()) props.onStopEngine();
                else props.onStartModel(m());
              }}
            >
              <Text
                class={`text-xs font-medium ${
                  active() ? "text-foreground" : "text-primary-foreground"
                }`}
              >
                {busy() ? props.t().starting : active() ? props.t().stop : props.t().start}
              </Text>
            </View>
            </If>
          </View>
        </If>
      </View>
    );
  };

  return (
    <View class="flex-col gap-4">
      <SettingsPageHeader
        title={L("settings.tabModels")}
      />

      {/* Unified Active Route & Auto-Route Card */}
      <If when={!cloudOnly || props.routeTarget() === "cloud"}>
      <View class="rounded-2xl bg-secondary">
        <View
          class={`px-4 py-3 flex-row items-center justify-between gap-3 ${
            cloudOnly ? "" : "border-b border-border/60"
          }`}
        >
          <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
            <View
              class={`w-2 h-2 rounded-full ${
                props.routeTarget() === "cloud"
                  ? isCloudConfigReady(props.cloudConfig(), props.cloudProviderUrls())
                    ? "bg-emerald-500"
                    : "bg-amber-500"
                  : props.runningModelId()
                    ? "bg-emerald-500"
                    : "bg-muted-foreground/50"
              }`}
            />
            <View class="flex-1 min-w-0">
              <Text class="text-sm font-medium text-foreground" style={{ numberOfLines: 1 }}>
                {props.routeTarget() === "cloud"
                  ? props.cloudConfig().model || L("models.notSelected")
                  : props.runningModelId()
                    ? (props.runningModelId() ?? "")
                    : L("models.localStandby")}
              </Text>
              <Text class="text-xs text-muted-foreground mt-0.5">
                {!cloudOnly && props.engineRssMb() !== null
                  ? `RSS ${((props.engineRssMb() ?? 0) / 1024).toFixed(1)} GB · `
                  : ""}
                {!cloudOnly
                  ? `${props.hardware().usableBudgetGb} / ${props.hardware().totalRamGb} GB RAM`
                  : L("models.cloudSubTab")}
                {configuredProviderCount() >= 2
                  ? ` · Failover (${configuredProviderCount()})`
                  : ""}
              </Text>
              {(() => {
                const u = getDailyUsageSummary();
                if (u.localRequests + u.cloudRequests === 0) return null;
                return (
                  <Text class="text-xs text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
                    {L("models.dailyUsageLine", {
                      localTok: u.localOutputTokens.toLocaleString(),
                      saved: u.estimatedLocalSavedUsd.toFixed(2),
                      cloudTok: u.cloudOutputTokens.toLocaleString(),
                      cost: u.estimatedCloudUsd.toFixed(2),
                    })}
                  </Text>
                );
              })()}
            </View>
          </View>
          <If when={!cloudOnly}>
          <View class="p-0.5 rounded-lg bg-foreground/5 flex-row">
            <View
              role="button"
              class={`px-3 py-1 rounded-md transition-colors ${
                props.modelsSubTab() === "local" ? "bg-background shadow-xs" : ""
              }`}
              onPress={() => props.onSelectModelsSubTab("local")}
            >
              <Text class="text-xs font-medium text-foreground">
                {L("models.localSubTab")}
              </Text>
            </View>
            <View
              role="button"
              class={`px-3 py-1 rounded-md transition-colors ${
                props.modelsSubTab() === "cloud" ? "bg-background shadow-xs" : ""
              }`}
              onPress={() => props.onSelectModelsSubTab("cloud")}
            >
              <Text class="text-xs font-medium text-foreground">
                {L("models.cloudSubTab")}
              </Text>
            </View>
          </View>
          </If>
        </View>
        <If when={!cloudOnly}>
          <SwitchRow
            label={L("advanced.autoRoute")}
            desc={L("settings.autoRouteDesc")}
            checked={props.autoRoute()}
            last
            onToggle={props.onToggleAutoRoute}
          />
        </If>
      </View>
      </If>

      {/* SUB-TAB 1: LOCAL MODELS */}
      <If when={!cloudOnly && props.modelsSubTab() === "local"}>
        <View class="flex-col gap-3">
          <If when={Boolean(props.downloadProgress())}>
            <View class="rounded-2xl bg-secondary p-3 flex-col gap-2">
              <View class="flex-row items-center justify-between">
                <Text class="text-xs font-medium text-foreground">
                  {props.downloadProgress()?.modelId} · {props.downloadProgress()?.percent ?? 0}%
                </Text>
                <View
                  role="button"
                  class="px-2 py-0.5 rounded-md bg-muted"
                  onPress={props.onCancelDownload}
                >
                  <Text class="text-xs text-foreground">{props.t().cancelDownload}</Text>
                </View>
              </View>
              <View class="h-1.5 w-full rounded-full bg-muted overflow-hidden">
                <View
                  class="h-full rounded-full bg-accent"
                  style={{ width: `${Math.max(4, props.downloadProgress()?.percent ?? 0)}%` }}
                />
              </View>
            </View>
          </If>

          <View class="rounded-2xl bg-secondary">
            <Each of={PRIMARY_MODELS} key={(m) => m.id}>{renderModelRow}</Each>
            <Each of={props.customModels()} key={(m) => m.id}>{renderModelRow}</Each>
            <If when={props.desktop}>
              <FormRow
                label={props.t().importGguf}
                desc={L("models.importGgufDesc")}
                value={L("common.browse")}
                last
                onPress={props.onImportLocalGguf}
              />
            </If>
          </View>

          {/* HuggingFace GGUF Hub Search + Live Fit Picker */}
          <If when={props.desktop}>
            <HfHubSearchCard
              locale={props.locale}
              contextMode={props.contextMode}
              hardware={props.hardware}
              onAddHfModel={props.onAddHfModel}
              onDownloadModel={props.onDownloadModel}
              onNotice={props.onNotice}
            />
          </If>

          <View
            role="button"
            class="px-4 py-1 flex-row items-center gap-1.5"
            onPress={() => showMoreModels.update((v) => !v)}
          >
            <Text class="text-xs font-medium text-muted-foreground">
              {props.t().moreModels}
            </Text>
            <Icon name={showMoreModels() ? "chevron-down" : "chevron-right"} size={12} tone="muted" />
          </View>

          <If when={showMoreModels()}>
            <View class="rounded-2xl bg-secondary">
              <Each of={EXTRA_MODELS} key={(m) => m.id}>{renderModelRow}</Each>
              <If when={props.desktop}>
                <FormRow
                  label={props.t().scanGgufs}
                  value={L("models.foundCount", { count: props.externalGgufs().length })}
                  last={!props.isMac || props.hardware().totalRamGb > 24}
                  onPress={props.onScanExternalGgufs}
                />
              </If>
              <If when={props.isMac && props.hardware().totalRamGb <= 24}>
                <FormRow
                  label={L("models.wiredLimitLabel")}
                  value={L("models.copyCmd")}
                  last
                  onPress={() => {
                    void Clipboard.writeText(wiredLimitCommand(props.hardware())).then(() =>
                      props.onNotice(L("models.copiedWiredLimit")),
                    );
                  }}
                />
              </If>
            </View>
          </If>

          <If when={Boolean(props.engineLog())}>
            <View class="px-3 py-2 rounded-lg bg-muted">
              <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
                {props.engineLog()}
              </Text>
            </View>
          </If>
        </View>
      </If>

      {/* SUB-TAB 2: CLOUD PROVIDERS (Official CLI Backends, OpenRouter OAuth, Official APIs, Coding Plans & Local Gateway) */}
      <If when={cloudOnly || props.modelsSubTab() === "cloud"}>
        <View class="flex-col gap-3">
          <If when={isWeb}>
            <View class="rounded-2xl bg-secondary px-4 py-3 flex-row items-center justify-between gap-3">
              <View class="flex-1 min-w-0 flex-col gap-0.5">
                <Text class="text-sm font-medium text-foreground">
                  {L("web.modelsLocalBannerTitle")}
                </Text>
                <Text class="text-xs text-muted-foreground leading-4">
                  {L("web.modelsLocalBannerDesc")}
                </Text>
              </View>
              <View
                role="button"
                class="px-3 py-1.5 rounded-lg bg-primary active:scale-95 shrink-0 transition-all"
                onPress={openDownloadPage}
              >
                <Text class="text-xs font-medium text-primary-foreground">
                  {L("web.modelsDownloadCta")}
                </Text>
              </View>
            </View>
          </If>

          <Text class="text-xs text-muted-foreground">{L("models.cloudIntro")}</Text>

          {/* Official Subscription CLI Backends (Route B: spawns native `claude` / `codex` / `gemini` binaries) */}
          <If when={props.desktop}>
            <CliBackendsCard
              desktop={props.desktop}
              active={() => props.modelsSubTab() === "cloud"}
              locale={props.locale}
              routeTarget={props.routeTarget}
              cloudConfig={props.cloudConfig}
              onSaveProviderUrl={props.onSaveProviderUrl}
              onSaveProviderKey={props.onSaveProviderKey}
              onSetProviderModels={props.onSetProviderModels}
              onActivateCloudModel={props.onActivateCloudModel}
              onNotice={props.onNotice}
            />
          </If>

          {/* Visual Failover Chain Card (shows exact Primary -> Backup 1 -> Backup 2 order) */}
          <FailoverChainCard
            locale={props.locale}
            configuredProviderCount={configuredProviderCount}
            cloudConfig={props.cloudConfig}
            cloudProviderUrls={props.cloudProviderUrls}
            failoverChain={failoverChain}
            onMoveFailoverProvider={moveFailoverProvider}
          />

          <View class="rounded-2xl bg-secondary overflow-hidden">
            <Each of={visibleCloudProviders()} key={(p) => p.id}>
              {(prov, idx) => {
                const savedKey = () => props.cloudProviderKeys()[prov().id] ?? "";
                const hasKey = () => savedKey().trim().length > 0;
                const availModels = () => {
                  const fetched = props.cloudProviderModels()[prov().id];
                  return fetched && fetched.length > 0 ? fetched : prov().models;
                };
                const isConfigured = () =>
                  hasKey() ||
                  (Boolean(prov().allowEmptyKey) &&
                    Boolean(props.cloudProviderUrls()[prov().id]?.trim())) ||
                  (Boolean(prov().isCustom) &&
                    Boolean(props.cloudProviderUrls()[prov().id]?.trim()) &&
                    availModels().length > 0);
                const health = () => getProviderHealth(prov().id);
                const cooldownSec = () =>
                  Math.max(0, Math.ceil((health().cooldownUntil - Date.now()) / 1000));
                const isExpanded = () => expandedProviderId() === prov().id;
                const isFetching = () => fetchingProviderId() === prov().id;
                const displayName = () =>
                  zh() && prov().labelZh ? prov().labelZh! : prov().label;
                const subtitle = () => {
                  const customUrl = props.cloudProviderUrls()[prov().id]?.trim();
                  if (customUrl) return customUrl;
                  if (prov().subtitleZh || prov().subtitleEn) {
                    return zh() ? (prov().subtitleZh ?? "") : (prov().subtitleEn ?? "");
                  }
                  return prov().baseUrl;
                };

                return (
                  <View
                    class={idx() < visibleCloudProviders().length - 1 ? "border-b border-border/60" : ""}
                  >
                    {/* Compact Provider Summary Row */}
                    <View
                      role="button"
                      class={`px-4 py-3 flex-row items-center justify-between gap-3 transition-colors ${
                        isExpanded() ? "bg-secondary/60" : "hover:bg-muted/50"
                      }`}
                      onPress={() => {
                        expandedProviderId.set(isExpanded() ? null : prov().id);
                        customModelDraft.set("");
                      }}
                    >
                      <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                        <View
                          class="w-2 h-2 rounded-full"
                          style={{
                            backgroundColor: isConfigured() ? "#28a948" : "#9a9aa4",
                          }}
                        />
                        <View class="flex-1 min-w-0">
                          <Text class="text-sm font-medium text-foreground">
                            {displayName()}
                          </Text>
                          <Text
                            class="text-xs text-muted-foreground mt-0.5"
                            style={{ numberOfLines: 1 }}
                          >
                            {subtitle()}
                          </Text>
                        </View>
                      </View>
                      <View class="flex-row items-center gap-2">
                        <If when={cooldownSec() > 0}>
                          <View class="px-1.5 py-0.5 rounded bg-amber-500/15">
                            <Text class="text-xs font-medium text-amber-600 dark:text-amber-400">
                              {L("models.cooldownLabel", { sec: cooldownSec() })}
                            </Text>
                          </View>
                        </If>
                        <If when={cooldownSec() === 0 && health().requestsToday > 0}>
                          <Text class="text-xs text-muted-foreground">
                            {health().requestsToday} req ·{" "}
                            {health().outputTokensToday >= 1000
                              ? `${(health().outputTokensToday / 1000).toFixed(1)}k`
                              : health().outputTokensToday}{" "}
                            tok
                          </Text>
                        </If>
                        <View
                          class={`px-2 py-0.5 rounded-md ${
                            isConfigured() ? "bg-primary/10" : "bg-muted"
                          }`}
                        >
                          <Text
                            class={`text-xs font-medium ${
                              isConfigured() ? "text-accent" : "text-muted-foreground"
                            }`}
                          >
                            {isConfigured()
                              ? L("models.providerReady", { count: availModels().length })
                              : L("models.providerSetup")}
                          </Text>
                        </View>
                        <Icon
                          name={isExpanded() ? "chevron-down" : "chevron-right"}
                          size={13}
                          tone="muted"
                        />
                      </View>
                    </View>

                    {/* Expanded Inline Configuration Drawer */}
                    <If when={isExpanded()}>
                      <View class="px-4 py-3.5 bg-secondary/35 border-t border-border flex-col gap-3">
                        <If when={Boolean(prov().supportsOAuth) && props.desktop}>
                          <View class="flex-row items-center justify-between gap-2 px-3 py-2 rounded-xl bg-background">
                            <Text class="text-xs text-muted-foreground flex-1">
                              {L("models.openrouterOAuthHint")}
                            </Text>
                            <View
                              role="button"
                              class="px-3 py-1.5 rounded-lg bg-primary hover:opacity-90 active:scale-95 transition-all"
                              onPress={() => void handleOpenRouterOAuth(prov())}
                            >
                              <Text class="text-xs font-medium text-primary-foreground">
                                {oauthConnecting()
                                  ? L("models.oauthConnecting")
                                  : L("models.openrouterOAuthBtn")}
                              </Text>
                            </View>
                          </View>
                        </If>
                        <If when={prov().id === "local-gateway" && props.desktop}>
                          <View class="flex-col gap-2 px-3 py-2.5 rounded-xl bg-background">
                            <View class="flex-row items-center justify-between gap-2">
                              <Text class="text-xs text-muted-foreground flex-1">
                                {L("models.scanLocalGwHint")}
                              </Text>
                              <View
                                role="button"
                                class="px-3 py-1 rounded-lg bg-primary hover:opacity-90 active:scale-95 transition-all"
                                onPress={() => void handleScanLocalGateways()}
                              >
                                <Text class="text-xs font-medium text-primary-foreground">
                                  {scanningLocalGw()
                                    ? L("models.scanningBtn")
                                    : L("models.scanLocalGwBtn")}
                                </Text>
                              </View>
                            </View>
                            <If when={detectedGateways().length > 0}>
                              <View class="flex-col gap-1.5 pt-1 border-t border-border/60">
                                <Each of={detectedGateways()} key={(g) => String(g.port)}>
                                  {(gw) => (
                                    <View class="flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-secondary/70">
                                      <View class="flex-row items-center gap-2 flex-1 min-w-0">
                                        <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                        <Text class="text-xs font-medium text-foreground">
                                          {gw().name}
                                        </Text>
                                        <Text class="text-xs text-muted-foreground">
                                          :{gw().port} · {gw().models.length} models
                                        </Text>
                                      </View>
                                      <View
                                        role="button"
                                        class="px-2.5 py-0.5 rounded-md bg-primary active:scale-95"
                                        onPress={() => handleConnectDetectedGateway(gw())}
                                      >
                                        <Text class="text-xs font-medium text-primary-foreground">
                                          {L("common.connect")}
                                        </Text>
                                      </View>
                                    </View>
                                  )}
                                </Each>
                              </View>
                            </If>
                          </View>
                        </If>
                        {/* Official CLI Session Banner (auto-sync status & models, zero manual typing) */}
                        <If when={prov().category === "cli-agent"}>
                          <View class="flex-row items-center justify-between gap-2 px-3 py-2 rounded-xl bg-background">
                            <Text class="text-xs text-muted-foreground flex-1">
                              {L("models.cliSessionHint")}
                            </Text>
                            <View class="flex-row items-center gap-1.5">
                              <View
                                role="button"
                                class="px-2.5 py-1 rounded-lg bg-primary active:scale-95"
                                onPress={() => {
                                  const agentId =
                                    prov().id === "claude-cli"
                                      ? "claude"
                                      : prov().id === "codex-cli"
                                        ? "codex"
                                        : "gemini";
                                  void detectInstalledCliAgents().then((list) => {
                                    const match = list.find((c) => c.id === agentId);
                                    if (!match || !match.installed) {
                                      props.onNotice(L("models.cliStatusNotInstalled"));
                                      return;
                                    }
                                    if (match.discoveredModels.length > 0) {
                                      props.onSetProviderModels(prov().id, match.discoveredModels);
                                    }
                                    props.onNotice(
                                      match.authStatus === "ready"
                                        ? L("models.cliSyncReady", {
                                            account: match.accountLabel || match.version || agentId,
                                            count: match.discoveredModels.length,
                                          })
                                        : L("models.cliSyncNeedsLogin", { cmd: match.loginCmd }),
                                    );
                                  });
                                }}
                              >
                                <Text class="text-xs font-medium text-primary-foreground">
                                  {L("models.cliSyncBtn")}
                                </Text>
                              </View>
                              <View
                                role="button"
                                class="px-2.5 py-1 rounded-lg bg-background border border-border/80 hover:bg-muted/80 active:scale-95"
                                onPress={() => {
                                  const agentId =
                                    prov().id === "claude-cli"
                                      ? "claude"
                                      : prov().id === "codex-cli"
                                        ? "codex"
                                        : "gemini";
                                  const cmd = CLI_AGENT_DEFINITIONS[agentId].loginCmd;
                                  void Clipboard.writeText(cmd).then(() =>
                                    props.onNotice(L("connectors.copiedGatewayUrl", { url: cmd })),
                                  );
                                }}
                              >
                                <Text class="text-xs font-medium text-foreground">
                                  {L("models.cliCopyLogin")}
                                </Text>
                              </View>
                            </View>
                          </View>
                        </If>
                        {/* API Key + Fetch (non-CLI HTTP providers) */}
                        <If when={prov().category !== "cli-agent"}>
                        <View class="flex-col gap-1">
                          <Text class="text-xs font-medium text-muted-foreground">
                            {L("models.apiKeyLabel")}
                          </Text>
                          <View class="flex-row items-center gap-2">
                            <Input
                              class="flex-1 px-3 py-1.5 rounded-lg bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground"
                              placeholder={prov().keyPlaceholder}
                              masked
                              value={savedKey()}
                              onChange={(e) => props.onSaveProviderKey(prov().id, e.value)}
                            />
                            <View
                              role="button"
                              class="px-3 py-1.5 rounded-lg bg-background border border-border/80 hover:bg-muted/80 active:scale-95"
                              onPress={() => void handleFetchModels(prov())}
                            >
                              <Text class="text-xs font-medium text-foreground">
                                {isFetching() ? L("models.fetchingBtn") : L("models.fetchBtn")}
                              </Text>
                            </View>
                          </View>
                        </View>

                        {/* Editable Base URL (supports proxies, relays, OpenRouter, One-API) */}
                        <View class="flex-col gap-1">
                          <View class="flex-row items-center justify-between">
                            <Text class="text-xs font-medium text-muted-foreground">
                              {L("models.baseUrlLabel")}
                            </Text>
                            <If when={Boolean(props.cloudProviderUrls()[prov().id]?.trim())}>
                              <View
                                role="button"
                                onPress={() => props.onSaveProviderUrl(prov().id, "")}
                              >
                                <Text class="text-xs text-accent">{L("common.reset")}</Text>
                              </View>
                            </If>
                          </View>
                          <Input
                            class="w-full px-3 py-1.5 rounded-lg bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground"
                            placeholder={prov().baseUrl}
                            value={props.cloudProviderUrls()[prov().id] ?? prov().baseUrl}
                            onChange={(e) => props.onSaveProviderUrl(prov().id, e.value)}
                          />
                        </View>
                        </If>

                        {/* Model Pills + Manual Model ID Input */}
                        <View class="flex-col gap-1.5">
                          <Text class="text-xs font-medium text-muted-foreground">
                            {L("models.modelsListLabel")}
                          </Text>
                          <If when={availModels().length > 0}>
                            <View class="flex-row flex-wrap gap-1.5">
                              <Each
                                of={
                                  showAllProviderModels()[prov().id]
                                    ? availModels()
                                    : availModels().slice(0, 12)
                                }
                                key={(id) => id}
                              >
                                {(modelId) => {
                                  const isCurrent = computed(
                                    () =>
                                      props.routeTarget() === "cloud" &&
                                      activeCloudProviderId() === prov().id &&
                                      props.cloudConfig().model === modelId(),
                                  );
                                  return (
                                    <View
                                      role="button"
                                      class={`px-2.5 py-1 rounded-lg border transition-colors ${
                                        isCurrent()
                                          ? "bg-primary border-primary"
                                          : "bg-card border-border hover:bg-muted/80"
                                      }`}
                                      onPress={() =>
                                        props.onActivateCloudModel(
                                          prov().id,
                                          effectiveBaseUrl(prov()),
                                          modelId(),
                                        )
                                      }
                                    >
                                      <Text
                                        class={`text-xs font-medium ${
                                          isCurrent()
                                            ? "text-primary-foreground"
                                            : "text-foreground"
                                        }`}
                                      >
                                        {modelId()}
                                      </Text>
                                    </View>
                                  );
                                }}
                              </Each>
                              <If when={availModels().length > 12}>
                                <View
                                  role="button"
                                  class="px-2.5 py-1 rounded-lg bg-background border border-border/80 hover:bg-muted/80"
                                  onPress={() =>
                                    showAllProviderModels.update((prev) => ({
                                      ...prev,
                                      [prov().id]: !prev[prov().id],
                                    }))
                                  }
                                >
                                  <Text class="text-xs font-medium text-muted-foreground">
                                    {showAllProviderModels()[prov().id]
                                      ? L("models.showFewerModels")
                                      : L("models.showAllModels", { count: availModels().length })}
                                  </Text>
                                </View>
                              </If>
                            </View>
                          </If>

                          {/* Manual Model ID Adder (hidden for CLI agents since models auto-sync from local CLI) */}
                          <If when={prov().category !== "cli-agent"}>
                            <View class="flex-row items-center gap-2 pt-0.5">
                              <Input
                                class="flex-1 px-2.5 py-1 rounded-lg bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground"
                                placeholder={L("models.manualModelPlaceholder")}
                                value={customModelDraft()}
                                onChange={(e) => customModelDraft.set(e.value)}
                                onSubmit={() => handleAddManualModel(prov())}
                              />
                              <View
                                role="button"
                                class="px-2.5 py-1 rounded-lg bg-background border border-border/80 hover:bg-muted/80"
                                onPress={() => handleAddManualModel(prov())}
                              >
                                <Text class="text-xs font-medium text-foreground">
                                  {L("common.addPlus")}
                                </Text>
                              </View>
                            </View>
                          </If>
                        </View>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </If>
    </View>
  );
}
