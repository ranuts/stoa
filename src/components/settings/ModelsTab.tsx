import { Clipboard, colorScheme, computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  CLI_AGENT_DEFINITIONS,
  detectInstalledCliAgents,
  type DetectedCliAgent,
} from "../../cli-backend";
import {
  CLOUD_PROVIDERS,
  detectCloudProvider,
  fetchProviderModels,
  isCloudConfigReady,
  type CloudProviderPreset,
} from "../../cloud-presets";
import { evaluateModelFit, wiredLimitCommand } from "../../fit";
import {
  buildModelSpecFromHfFile,
  listRepoGgufFiles,
  searchHuggingFaceGgufRepos,
  type HfGgufFile,
  type HfRepoSummary,
} from "../../hf-search";
import { tr, type I18nKey } from "../../i18n";
import { MODELS, type ModelSpec } from "../../models";
import { connectOpenRouterOAuthPkce } from "../../openrouter-oauth";
import {
  buildCompliantFailoverCandidates,
  detectLocalGateways,
  getDailyUsageSummary,
  getProviderFailoverOrder,
  getProviderHealth,
  setProviderFailoverOrder,
  type DetectedLocalGateway,
} from "../../provider-pool";
import { FormRow, SettingsPageHeader, SwitchRow, type SettingsModalProps } from "./shared";

const PRIMARY_MODELS = MODELS.slice(0, 3);
const EXTRA_MODELS = MODELS.slice(3);

export function ModelsTab(props: SettingsModalProps) {
  const showMoreModels = signal<boolean>(false);
  const expandedProviderId = signal<string | null>(null);
  const fetchingProviderId = signal<string | null>(null);
  const oauthConnecting = signal<boolean>(false);
  const scanningLocalGw = signal<boolean>(false);
  const detectedGateways = signal<DetectedLocalGateway[]>([]);
  const scanningClis = signal<boolean>(false);
  const detectedClis = signal<DetectedCliAgent[]>([]);
  let cliAutoScanned = false;
  const failoverOrderNonce = signal<number>(0);
  const customModelDraft = signal<string>("");
  const hfQuery = signal<string>("");
  const hfSearching = signal<boolean>(false);
  const hfRepos = signal<HfRepoSummary[]>([]);
  const hfExpandedRepo = signal<string | null>(null);
  const hfFiles = signal<HfGgufFile[]>([]);
  const hfLoadingFiles = signal<boolean>(false);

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
    props.providerFailoverOrder?.();
    return buildCompliantFailoverCandidates({
      primaryBaseUrl: props.cloudConfig().baseUrl,
      primaryModel: props.cloudConfig().model,
      providerKeys: props.cloudProviderKeys(),
      providerUrls: props.cloudProviderUrls(),
      providerModels: props.cloudProviderModels(),
    });
  });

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

  const handleDetectClis = async (silent = false) => {
    if (scanningClis()) return;
    scanningClis.set(true);
    try {
      const found = await detectInstalledCliAgents();
      detectedClis.set(found);
      if (!silent) {
        const installedCount = found.filter((c) => c.installed).length;
        props.onNotice(
          installedCount > 0
            ? L("models.cliScanFound", { count: installedCount })
            : L("models.cliScanNone"),
        );
      }
    } finally {
      scanningClis.set(false);
    }
  };

  effect(() => {
    if (props.desktop && props.modelsSubTab() === "cloud" && !cliAutoScanned) {
      cliAutoScanned = true;
      void handleDetectClis(true);
    }
  });

  const handleConnectCliAgent = (cli: DetectedCliAgent) => {
    const def = CLI_AGENT_DEFINITIONS[cli.id];
    props.onSaveProviderUrl(def.providerId, def.baseUrl);
    props.onSaveProviderKey(def.providerId, "cli-session");
    props.onSetProviderModels(def.providerId, def.models);
    props.onActivateCloudModel(def.providerId, def.baseUrl, def.defaultModel);
    props.onNotice(
      L("models.cliConnected", { name: zh() ? cli.labelZh : cli.label }),
    );
  };

  const handleSearchHf = async () => {
    const q = hfQuery().trim();
    if (!q) return;
    hfSearching.set(true);
    hfExpandedRepo.set(null);
    hfFiles.set([]);
    try {
      const repos = await searchHuggingFaceGgufRepos(q, 6);
      hfRepos.set(repos);
      if (repos.length === 0) {
        props.onNotice(L("hf.noRepos"));
      }
    } catch (err) {
      props.onNotice(`HF: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      hfSearching.set(false);
    }
  };

  const handleToggleHfRepo = async (repoId: string) => {
    if (hfExpandedRepo() === repoId) {
      hfExpandedRepo.set(null);
      hfFiles.set([]);
      return;
    }
    hfExpandedRepo.set(repoId);
    hfLoadingFiles.set(true);
    try {
      const files = await listRepoGgufFiles(repoId);
      hfFiles.set(files.slice(0, 10));
    } catch (err) {
      props.onNotice(`HF: ${err instanceof Error ? err.message : String(err)}`);
      hfFiles.set([]);
    } finally {
      hfLoadingFiles.set(false);
    }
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
      <View class="px-4 py-3 border-b border-border flex-row items-center justify-between gap-3">
        <View class="flex-1 min-w-0">
          <View class="flex-row items-center gap-2">
            <Text class="text-[13px] font-medium text-foreground">{m().name}</Text>
            <Text
              class="text-[10.5px]"
              style={{
                color:
                  fit().status === "fits"
                    ? colorScheme() === "dark"
                      ? "#4ade80"
                      : "#15803d"
                    : fit().status === "tight"
                      ? colorScheme() === "dark"
                        ? "#fbbf24"
                        : "#b45309"
                      : colorScheme() === "dark"
                        ? "#ff676d"
                        : "#d70f2f",
              }}
            >
              {m().quant} · {m().sizeLabel}
            </Text>
          </View>
          <Text class="text-[11px] text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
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
            <If when={!cached() && !m().isCustom && !active()}>
              <View
                role="button"
                class="px-2.5 py-1.5 rounded-lg bg-muted hover:bg-muted/80"
                onPress={() => props.onDownloadModel(m())}
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {props.t().resumeDl}
                </Text>
              </View>
            </If>
            <View
              role="button"
              class={`px-3 py-1.5 rounded-lg ${active() ? "bg-destructive" : "bg-primary"}`}
              onPress={() => {
                props.onSetRouteTarget("local");
                if (active()) props.onStopEngine();
                else props.onStartModel(m());
              }}
            >
              <Text class="text-[11px] font-medium text-primary-foreground">
                {busy() ? props.t().starting : active() ? props.t().stop : props.t().start}
              </Text>
            </View>
          </View>
        </If>
      </View>
    );
  };

  return (
    <View class="flex-col gap-4">
      <SettingsPageHeader
        title={L("settings.tabModels")}
        subtitle={L("settings.modelsSubtitle")}
      />

      {/* Unified Active Route & Auto-Route Card */}
      <View class="rounded-xl bg-card border border-border/80">
        <View class="px-4 py-3 border-b border-border/70 flex-row items-center justify-between gap-3">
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
              <Text class="text-[13px] font-medium text-foreground" style={{ numberOfLines: 1 }}>
                {props.routeTarget() === "cloud"
                  ? `Cloud · ${props.cloudConfig().model || "Not selected"}`
                  : props.runningModelId()
                    ? `Local · ${props.runningModelId()}`
                    : "Local · Standby"}
              </Text>
              <Text class="text-[11px] text-muted-foreground mt-0.5">
                {props.engineRssMb() !== null
                  ? `RSS ${((props.engineRssMb() ?? 0) / 1024).toFixed(1)} GB · `
                  : ""}
                {props.hardware().usableBudgetGb} / {props.hardware().totalRamGb} GB RAM
                {configuredProviderCount() >= 2
                  ? ` · Failover (${configuredProviderCount()})`
                  : ""}
              </Text>
              {(() => {
                const u = getDailyUsageSummary();
                if (u.localRequests + u.cloudRequests === 0) return null;
                return (
                  <Text class="text-[11px] text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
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
          <View class="p-0.5 rounded-[10px] bg-muted flex-row">
            <View
              role="button"
              class={`px-3 py-1 rounded-[8px] transition-colors ${
                props.modelsSubTab() === "local" ? "bg-card shadow-xs" : ""
              }`}
              onPress={() => props.onSelectModelsSubTab("local")}
            >
              <Text class="text-[12px] font-medium text-foreground">
                {L("models.localSubTab")}
              </Text>
            </View>
            <View
              role="button"
              class={`px-3 py-1 rounded-[8px] transition-colors ${
                props.modelsSubTab() === "cloud" ? "bg-card shadow-xs" : ""
              }`}
              onPress={() => props.onSelectModelsSubTab("cloud")}
            >
              <Text class="text-[12px] font-medium text-foreground">
                {L("models.cloudSubTab")}
              </Text>
            </View>
          </View>
        </View>
        <SwitchRow
          label={L("advanced.autoRoute")}
          desc={L("settings.autoRouteDesc")}
          checked={props.autoRoute()}
          last
          onToggle={props.onToggleAutoRoute}
        />
      </View>

      {/* SUB-TAB 1: LOCAL MODELS */}
      <If when={props.modelsSubTab() === "local"}>
        <View class="flex-col gap-3">
          <If when={Boolean(props.downloadProgress())}>
            <View class="rounded-xl bg-card border border-border p-3 flex-col gap-2">
              <View class="flex-row items-center justify-between">
                <Text class="text-[12px] font-medium text-foreground">
                  {props.downloadProgress()?.modelId} · {props.downloadProgress()?.percent ?? 0}%
                </Text>
                <View
                  role="button"
                  class="px-2 py-0.5 rounded-md bg-muted"
                  onPress={props.onCancelDownload}
                >
                  <Text class="text-[11px] text-foreground">{props.t().cancelDownload}</Text>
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

          <View class="rounded-xl bg-card border border-border">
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
            <View class="rounded-xl bg-card border border-border p-3 flex-col gap-2">
              <Text class="text-xs font-medium text-foreground">
                {L("hf.title")}
              </Text>
              <View class="flex-row gap-2">
                <Input
                  class="flex-1 px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground"
                  placeholder={L("hf.placeholder")}
                  value={hfQuery()}
                  onChange={(e) => hfQuery.set(e.value)}
                  onSubmit={() => void handleSearchHf()}
                />
                <View
                  role="button"
                  class="px-3 py-1.5 rounded-lg bg-primary justify-center"
                  onPress={() => void handleSearchHf()}
                >
                  <Text class="text-xs font-medium text-primary-foreground">
                    {hfSearching() ? "…" : L("hf.searchBtn")}
                  </Text>
                </View>
              </View>
              <If when={hfRepos().length > 0}>
                <View class="flex-col border-t border-border/70 pt-1">
                  <Each of={hfRepos()} key={(r) => r.id}>
                    {(repo) => {
                      const open = () => hfExpandedRepo() === repo().id;
                      return (
                        <View class="py-1.5 border-b border-border/50 flex-col gap-1">
                          <View
                            role="button"
                            class="flex-row items-center justify-between gap-2"
                            onPress={() => void handleToggleHfRepo(repo().id)}
                          >
                            <Text class="text-xs font-medium text-foreground flex-1" style={{ numberOfLines: 1 }}>
                              {repo().id}
                            </Text>
                            <Text class="text-xs text-muted-foreground">
                              ↓ {repo().downloads.toLocaleString()} {open() ? "▲" : "▼"}
                            </Text>
                          </View>
                          <If when={open()}>
                            <View class="pl-2 pt-1 flex-col gap-1">
                              <If when={hfLoadingFiles()}>
                                <Text class="text-xs text-muted-foreground">
                                  {L("hf.loadingQuants")}
                                </Text>
                              </If>
                              <Each of={hfFiles()} key={(f) => f.fileName}>
                                {(file) => {
                                  const fit = () =>
                                    evaluateModelFit(
                                      file().sizeGb,
                                      props.contextMode(),
                                      props.hardware().usableBudgetGb,
                                    );
                                  return (
                                    <View class="flex-row items-center justify-between gap-2 py-1">
                                      <View class="flex-1 min-w-0">
                                        <Text class="text-xs text-foreground" style={{ numberOfLines: 1 }}>
                                          {file().quant} · {file().sizeGb} GB ({fit().label})
                                        </Text>
                                        <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                                          {file().fileName}
                                        </Text>
                                      </View>
                                      <View
                                        role="button"
                                        class="px-2.5 py-1 rounded-md bg-muted hover:bg-muted/80"
                                        onPress={() => {
                                          const spec = buildModelSpecFromHfFile(file());
                                          if (props.onAddHfModel) props.onAddHfModel(spec);
                                          else props.onDownloadModel(spec);
                                        }}
                                      >
                                        <Text class="text-xs font-medium text-foreground">
                                          {L("hf.addDownload")}
                                        </Text>
                                      </View>
                                    </View>
                                  );
                                }}
                              </Each>
                            </View>
                          </If>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </View>
          </If>

          <View
            role="button"
            class="px-2 py-1 flex-row items-center justify-between"
            onPress={() => showMoreModels.update((v) => !v)}
          >
            <Text class="text-[11.5px] font-medium text-muted-foreground">
              {props.t().moreModels}
            </Text>
            <Text class="text-[10px] text-muted-foreground">{showMoreModels() ? "▲" : "▼"}</Text>
          </View>

          <If when={showMoreModels()}>
            <View class="rounded-xl bg-card border border-border">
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
              <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 2 }}>
                {props.engineLog()}
              </Text>
            </View>
          </If>
        </View>
      </If>

      {/* SUB-TAB 2: CLOUD PROVIDERS (Official CLI Backends, OpenRouter OAuth, Official APIs, Coding Plans & Local Gateway) */}
      <If when={props.modelsSubTab() === "cloud"}>
        <View class="flex-col gap-3">
          <Text class="text-[12px] text-muted-foreground">{L("models.cloudIntro")}</Text>

          {/* Official Subscription CLI Backends (Route B: spawns native `claude` / `codex` / `gemini` binaries) */}
          <If when={props.desktop}>
            <View class="rounded-xl bg-card border border-border/80 p-3.5 flex-col gap-2.5">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-1 min-w-0">
                  <Text class="text-[12.5px] font-semibold text-foreground">
                    {L("models.cliBackendsTitle")}
                  </Text>
                  <Text class="text-[11px] text-muted-foreground mt-0.5">
                    {L("models.cliBackendsDesc")}
                  </Text>
                </View>
                <View
                  role="button"
                  class="px-3 py-1.5 rounded-[8px] bg-primary hover:opacity-90 active:scale-[0.97] transition-all"
                  onPress={() => void handleDetectClis()}
                >
                  <Text class="text-[11px] font-medium text-primary-foreground">
                    {scanningClis() ? L("models.scanningBtn") : L("models.cliScanBtn")}
                  </Text>
                </View>
              </View>
              <If when={detectedClis().length > 0}>
                <View class="flex-col gap-1.5 pt-1 border-t border-border/60">
                  <Each of={detectedClis()} key={(c) => c.id}>
                    {(cli) => {
                      const isActiveCli = () =>
                        props.routeTarget() === "cloud" &&
                        props.cloudConfig().baseUrl === CLI_AGENT_DEFINITIONS[cli().id].baseUrl;
                      return (
                        <View class="px-2.5 py-2 rounded-[8px] bg-secondary/70 border border-border/60 flex-row items-center justify-between gap-2">
                          <View class="flex-row items-center gap-2 flex-1 min-w-0">
                            <View
                              class="w-2 h-2 rounded-full"
                              style={{
                                backgroundColor: cli().installed ? "#28a948" : "#9a9aa4",
                              }}
                            />
                            <View class="flex-1 min-w-0">
                              <Text
                                class="text-[12px] font-medium text-foreground"
                                style={{ numberOfLines: 1 }}
                              >
                                {zh() ? cli().labelZh : cli().label}
                              </Text>
                              <Text
                                class="text-[10.5px] text-muted-foreground"
                                style={{ numberOfLines: 1 }}
                              >
                                {cli().installed
                                  ? `${cli().version || cli().binaryPath} · ${cli().loginCmd}`
                                  : cli().installCmd}
                              </Text>
                            </View>
                          </View>
                          <View class="flex-row items-center gap-1.5">
                            <View
                              role="button"
                              class="px-2 py-1 rounded-[6px] bg-card border border-border hover:bg-muted/80 active:scale-95"
                              onPress={() => {
                                const cmd = cli().installed ? cli().loginCmd : cli().installCmd;
                                void Clipboard.writeText(cmd).then(() =>
                                  props.onNotice(L("connectors.copiedGatewayUrl", { url: cmd })),
                                );
                              }}
                            >
                              <Text class="text-[10.5px] text-muted-foreground">
                                {cli().installed
                                  ? L("models.cliCopyLogin")
                                  : L("models.cliCopyInstall")}
                              </Text>
                            </View>
                            <If when={cli().installed}>
                              <View
                                role="button"
                                class={`px-2.5 py-1 rounded-[6px] active:scale-95 ${
                                  isActiveCli() ? "bg-emerald-600" : "bg-primary"
                                }`}
                                onPress={() => handleConnectCliAgent(cli())}
                              >
                                <Text class="text-[10.5px] font-medium text-primary-foreground">
                                  {isActiveCli() ? L("common.connected") : L("common.connect")}
                                </Text>
                              </View>
                            </If>
                          </View>
                        </View>
                      );
                    }}
                  </Each>
                </View>
              </If>
            </View>
          </If>

          {/* Visual Failover Chain Card (shows exact Primary -> Backup 1 -> Backup 2 order) */}
          <If when={configuredProviderCount() >= 1}>
            <View class="rounded-xl bg-card border border-border/80 p-3.5 flex-col gap-2.5">
              <View class="flex-row items-center justify-between gap-2">
                <Text class="text-[12px] font-medium text-foreground">
                  {configuredProviderCount() >= 2
                    ? L("models.failoverPoolActive", { count: configuredProviderCount() })
                    : L("models.failoverSingleHint")}
                </Text>
                <Text class="text-[10.5px] text-muted-foreground">429 / 5xx Auto-Failover</Text>
              </View>
              <View class="flex-col gap-1.5">
                <View class="px-2.5 py-1.5 rounded-[8px] bg-accent/10 border border-accent/25 flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <Text class="text-[10.5px] font-semibold text-accent">{L("models.primaryBadge")}</Text>
                    <Text class="text-[12px] font-medium text-foreground" style={{ numberOfLines: 1 }}>
                      {detectCloudProvider(props.cloudConfig().baseUrl, props.cloudProviderUrls())?.label ?? "Cloud"}
                      {props.cloudConfig().model ? ` · ${props.cloudConfig().model}` : ""}
                    </Text>
                  </View>
                </View>
                <Each of={failoverChain()} key={(c) => c.providerId}>
                  {(cand, cIdx) => (
                    <View class="px-2.5 py-1.5 rounded-[8px] bg-secondary/70 border border-border/60 flex-row items-center justify-between gap-2">
                      <View class="flex-row items-center gap-2 flex-1 min-w-0">
                        <Text class="text-[10.5px] font-medium text-muted-foreground">
                          #{cIdx() + 1}
                        </Text>
                        <Text class="text-[12px] text-foreground" style={{ numberOfLines: 1 }}>
                          {cand().label} · {cand().model}
                        </Text>
                      </View>
                      <View class="flex-row items-center gap-1">
                        <If when={cIdx() > 0}>
                          <View
                            role="button"
                            accessibilityLabel="Move failover up"
                            class="px-1.5 py-0.5 rounded bg-card border border-border hover:bg-muted/80"
                            onPress={() => moveFailoverProvider(cand().providerId, -1)}
                          >
                            <Text class="text-[10px] text-muted-foreground">↑</Text>
                          </View>
                        </If>
                        <If when={cIdx() < failoverChain().length - 1}>
                          <View
                            role="button"
                            accessibilityLabel="Move failover down"
                            class="px-1.5 py-0.5 rounded bg-card border border-border hover:bg-muted/80"
                            onPress={() => moveFailoverProvider(cand().providerId, 1)}
                          >
                            <Text class="text-[10px] text-muted-foreground">↓</Text>
                          </View>
                        </If>
                      </View>
                    </View>
                  )}
                </Each>
              </View>
            </View>
          </If>

          <View class="rounded-xl bg-card border border-border overflow-hidden">
            <Each of={CLOUD_PROVIDERS} key={(p) => p.id}>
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
                    class={idx() < CLOUD_PROVIDERS.length - 1 ? "border-b border-border" : ""}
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
                          <Text class="text-[13px] font-medium text-foreground">
                            {displayName()}
                          </Text>
                          <Text
                            class="text-[11px] text-muted-foreground mt-0.5"
                            style={{ numberOfLines: 1 }}
                          >
                            {subtitle()}
                          </Text>
                        </View>
                      </View>
                      <View class="flex-row items-center gap-2">
                        <If when={cooldownSec() > 0}>
                          <View class="px-1.5 py-0.5 rounded bg-amber-500/15">
                            <Text class="text-[10px] font-medium text-amber-600">
                              {L("models.cooldownLabel", { sec: cooldownSec() })}
                            </Text>
                          </View>
                        </If>
                        <If when={cooldownSec() === 0 && health().requestsToday > 0}>
                          <Text class="text-[10.5px] text-muted-foreground">
                            {health().requestsToday} req ·{" "}
                            {health().outputTokensToday >= 1000
                              ? `${(health().outputTokensToday / 1000).toFixed(1)}k`
                              : health().outputTokensToday}{" "}
                            tok
                          </Text>
                        </If>
                        <View
                          class={`px-2 py-0.5 rounded-[6px] ${
                            isConfigured() ? "bg-primary/10" : "bg-muted"
                          }`}
                        >
                          <Text
                            class={`text-[11px] font-medium ${
                              isConfigured() ? "text-accent" : "text-muted-foreground"
                            }`}
                          >
                            {isConfigured()
                              ? L("models.providerReady", { count: availModels().length })
                              : L("models.providerSetup")}
                          </Text>
                        </View>
                        <Text class="text-[10px] text-muted-foreground">
                          {isExpanded() ? "▲" : "▼"}
                        </Text>
                      </View>
                    </View>

                    {/* Expanded Inline Configuration Drawer */}
                    <If when={isExpanded()}>
                      <View class="px-4 py-3.5 bg-secondary/35 border-t border-border flex-col gap-3">
                        <If when={Boolean(prov().supportsOAuth) && props.desktop}>
                          <View class="flex-row items-center justify-between gap-2 px-3 py-2 rounded-[10px] bg-card border border-border">
                            <Text class="text-[11.5px] text-muted-foreground flex-1">
                              {L("models.openrouterOAuthHint")}
                            </Text>
                            <View
                              role="button"
                              class="px-3 py-1.5 rounded-[8px] bg-primary hover:opacity-90 active:scale-[0.97] transition-all"
                              onPress={() => void handleOpenRouterOAuth(prov())}
                            >
                              <Text class="text-[11.5px] font-medium text-primary-foreground">
                                {oauthConnecting()
                                  ? L("models.oauthConnecting")
                                  : L("models.openrouterOAuthBtn")}
                              </Text>
                            </View>
                          </View>
                        </If>
                        <If when={prov().id === "local-gateway" && props.desktop}>
                          <View class="flex-col gap-2 px-3 py-2.5 rounded-[10px] bg-card border border-border">
                            <View class="flex-row items-center justify-between gap-2">
                              <Text class="text-[11.5px] text-muted-foreground flex-1">
                                {L("models.scanLocalGwHint")}
                              </Text>
                              <View
                                role="button"
                                class="px-3 py-1 rounded-[8px] bg-primary hover:opacity-90 active:scale-[0.97] transition-all"
                                onPress={() => void handleScanLocalGateways()}
                              >
                                <Text class="text-[11px] font-medium text-primary-foreground">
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
                                    <View class="flex-row items-center justify-between gap-2 px-2.5 py-1.5 rounded-[8px] bg-secondary/70">
                                      <View class="flex-row items-center gap-2 flex-1 min-w-0">
                                        <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                                        <Text class="text-[11.5px] font-medium text-foreground">
                                          {gw().name}
                                        </Text>
                                        <Text class="text-[11px] text-muted-foreground">
                                          :{gw().port} · {gw().models.length} models
                                        </Text>
                                      </View>
                                      <View
                                        role="button"
                                        class="px-2.5 py-0.5 rounded-[6px] bg-primary active:scale-95"
                                        onPress={() => handleConnectDetectedGateway(gw())}
                                      >
                                        <Text class="text-[10.5px] font-medium text-primary-foreground">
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
                        {/* Official CLI Session Banner (no API key or Base URL needed) */}
                        <If when={prov().category === "cli-agent"}>
                          <View class="flex-row items-center justify-between gap-2 px-3 py-2 rounded-[10px] bg-card border border-border">
                            <Text class="text-[11.5px] text-muted-foreground flex-1">
                              {L("models.cliSessionHint")}
                            </Text>
                            <View
                              role="button"
                              class="px-2.5 py-1 rounded-[8px] bg-secondary border border-border hover:bg-muted/80 active:scale-95"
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
                              <Text class="text-[11px] font-medium text-foreground">
                                {L("models.cliCopyLogin")}
                              </Text>
                            </View>
                          </View>
                        </If>
                        {/* API Key + Fetch (non-CLI HTTP providers) */}
                        <If when={prov().category !== "cli-agent"}>
                        <View class="flex-col gap-1">
                          <Text class="text-[11px] font-medium text-muted-foreground">
                            {L("models.apiKeyLabel")}
                          </Text>
                          <View class="flex-row items-center gap-2">
                            <Input
                              class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-input text-[12px] text-foreground"
                              placeholder={prov().keyPlaceholder}
                              masked
                              value={savedKey()}
                              onChange={(e) => props.onSaveProviderKey(prov().id, e.value)}
                            />
                            <View
                              role="button"
                              class="px-3 py-1.5 rounded-[8px] bg-card border border-border hover:bg-muted/80 active:scale-[0.97]"
                              onPress={() => void handleFetchModels(prov())}
                            >
                              <Text class="text-[11.5px] font-medium text-foreground">
                                {isFetching() ? L("models.fetchingBtn") : L("models.fetchBtn")}
                              </Text>
                            </View>
                          </View>
                        </View>

                        {/* Editable Base URL (supports proxies, relays, OpenRouter, One-API) */}
                        <View class="flex-col gap-1">
                          <View class="flex-row items-center justify-between">
                            <Text class="text-[11px] font-medium text-muted-foreground">
                              {L("models.baseUrlLabel")}
                            </Text>
                            <If when={Boolean(props.cloudProviderUrls()[prov().id]?.trim())}>
                              <View
                                role="button"
                                onPress={() => props.onSaveProviderUrl(prov().id, "")}
                              >
                                <Text class="text-[10.5px] text-accent">{L("common.reset")}</Text>
                              </View>
                            </If>
                          </View>
                          <Input
                            class="w-full px-3 py-1.5 rounded-[8px] bg-background border border-input text-[12px] text-foreground"
                            placeholder={prov().baseUrl}
                            value={props.cloudProviderUrls()[prov().id] ?? prov().baseUrl}
                            onChange={(e) => props.onSaveProviderUrl(prov().id, e.value)}
                          />
                        </View>
                        </If>

                        {/* Model Pills + Manual Model ID Input */}
                        <View class="flex-col gap-1.5">
                          <Text class="text-[11px] font-medium text-muted-foreground">
                            {L("models.modelsListLabel")}
                          </Text>
                          <If when={availModels().length > 0}>
                            <View class="flex-row flex-wrap gap-1.5">
                              <Each of={availModels().slice(0, 10)} key={(id) => id}>
                                {(modelId) => {
                                  const isCurrent = () =>
                                    props.routeTarget() === "cloud" &&
                                    detectCloudProvider(
                                      props.cloudConfig().baseUrl,
                                      props.cloudProviderUrls(),
                                    )?.id === prov().id &&
                                    props.cloudConfig().model === modelId();
                                  return (
                                    <View
                                      role="button"
                                      class={`px-2.5 py-1 rounded-[8px] border transition-colors ${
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
                                        class={`text-[11.5px] font-medium ${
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
                            </View>
                          </If>

                          {/* Manual Model ID Adder */}
                          <View class="flex-row items-center gap-2 pt-0.5">
                            <Input
                              class="flex-1 px-2.5 py-1 rounded-[8px] bg-background border border-input text-[11.5px] text-foreground"
                              placeholder={L("models.manualModelPlaceholder")}
                              value={customModelDraft()}
                              onChange={(e) => customModelDraft.set(e.value)}
                              onSubmit={() => handleAddManualModel(prov())}
                            />
                            <View
                              role="button"
                              class="px-2.5 py-1 rounded-[8px] bg-card border border-border hover:bg-muted/80"
                              onPress={() => handleAddManualModel(prov())}
                            >
                              <Text class="text-[11px] font-medium text-foreground">
                                {L("common.addPlus")}
                              </Text>
                            </View>
                          </View>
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
