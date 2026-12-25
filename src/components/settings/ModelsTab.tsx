import { Clipboard, colorScheme, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  CLOUD_PROVIDERS,
  detectCloudProvider,
  fetchProviderModels,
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
import { FormRow, type SettingsModalProps } from "./shared";

const PRIMARY_MODELS = MODELS.slice(0, 3);
const EXTRA_MODELS = MODELS.slice(3);

export function ModelsTab(props: SettingsModalProps) {
  const showMoreModels = signal<boolean>(false);
  const expandedProviderId = signal<string | null>(null);
  const fetchingProviderId = signal<string | null>(null);
  const customModelDraft = signal<string>("");
  const hfQuery = signal<string>("");
  const hfSearching = signal<boolean>(false);
  const hfRepos = signal<HfRepoSummary[]>([]);
  const hfExpandedRepo = signal<string | null>(null);
  const hfFiles = signal<HfGgufFile[]>([]);
  const hfLoadingFiles = signal<boolean>(false);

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
        props.onNotice(zh() ? "未找到匹配的 GGUF 仓库" : "No matching GGUF repos found");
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
    <View class="flex-col gap-3.5">
      {/* Header + 2-Way Segmented Switch: Local Models | Cloud Providers */}
      <View class="flex-row items-center justify-between gap-2">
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

        <If when={props.modelsSubTab() === "local"}>
          <View class="flex-row items-center gap-2">
            <If when={props.engineRssMb() !== null}>
              <Text class="text-[11px] font-medium text-accent">
                RSS {((props.engineRssMb() ?? 0) / 1024).toFixed(1)} GB
              </Text>
            </If>
            <Text class="text-[11px] text-muted-foreground">
              {props.hardware().usableBudgetGb} / {props.hardware().totalRamGb} GB
            </Text>
          </View>
        </If>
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
            <Each of={PRIMARY_MODELS}>{renderModelRow}</Each>
            <Each of={props.customModels()}>{renderModelRow}</Each>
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
              <Text class="text-[12px] font-medium text-foreground">
                {zh() ? "搜索 HuggingFace GGUF 模型" : "Search HuggingFace GGUF Hub"}
              </Text>
              <View class="flex-row gap-2">
                <Input
                  class="flex-1 px-2.5 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
                  placeholder={zh() ? "如 Qwen3 / Llama-3.3 / DeepSeek-R1" : "e.g. Qwen3 / Llama-3.3 / DeepSeek-R1"}
                  value={hfQuery()}
                  onChange={(e) => hfQuery.set(e.value)}
                  onSubmit={() => void handleSearchHf()}
                />
                <View
                  role="button"
                  class="px-3 py-1.5 rounded-lg bg-primary justify-center"
                  onPress={() => void handleSearchHf()}
                >
                  <Text class="text-[11.5px] font-medium text-primary-foreground">
                    {hfSearching() ? "…" : zh() ? "搜索" : "Search"}
                  </Text>
                </View>
              </View>
              <If when={hfRepos().length > 0}>
                <View class="flex-col border-t border-border/70 pt-1">
                  <Each of={hfRepos()}>
                    {(repo) => {
                      const open = () => hfExpandedRepo() === repo().id;
                      return (
                        <View class="py-1.5 border-b border-border/50 flex-col gap-1">
                          <View
                            role="button"
                            class="flex-row items-center justify-between gap-2"
                            onPress={() => void handleToggleHfRepo(repo().id)}
                          >
                            <Text class="text-[12px] font-medium text-foreground flex-1" style={{ numberOfLines: 1 }}>
                              {repo().id}
                            </Text>
                            <Text class="text-[10.5px] text-muted-foreground">
                              ↓ {repo().downloads.toLocaleString()} {open() ? "▲" : "▼"}
                            </Text>
                          </View>
                          <If when={open()}>
                            <View class="pl-2 pt-1 flex-col gap-1">
                              <If when={hfLoadingFiles()}>
                                <Text class="text-[11px] text-muted-foreground">
                                  {zh() ? "读取量化列表中…" : "Loading quantizations…"}
                                </Text>
                              </If>
                              <Each of={hfFiles()}>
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
                                        <Text class="text-[11px] text-foreground" style={{ numberOfLines: 1 }}>
                                          {file().quant} · {file().sizeGb} GB ({fit().label})
                                        </Text>
                                        <Text class="text-[10px] text-muted-foreground" style={{ numberOfLines: 1 }}>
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
                                        <Text class="text-[10.5px] font-medium text-foreground">
                                          {zh() ? "添加下载" : "Add & DL"}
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
              <Each of={EXTRA_MODELS}>{renderModelRow}</Each>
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

      {/* SUB-TAB 2: CLOUD PROVIDERS (Clean Collapsible List + Custom OpenAI-Compatible) */}
      <If when={props.modelsSubTab() === "cloud"}>
        <View class="flex-col gap-3">
          <Text class="text-[12px] text-muted-foreground">{L("models.cloudIntro")}</Text>

          <View class="rounded-xl bg-card border border-border overflow-hidden">
            <Each of={CLOUD_PROVIDERS}>
              {(prov, idx) => {
                const savedKey = () => props.cloudProviderKeys()[prov().id] ?? "";
                const hasKey = () => savedKey().trim().length > 0;
                const availModels = () => {
                  const fetched = props.cloudProviderModels()[prov().id];
                  return fetched && fetched.length > 0 ? fetched : prov().models;
                };
                const isConfigured = () =>
                  hasKey() ||
                  (Boolean(prov().isCustom) &&
                    Boolean(props.cloudProviderUrls()[prov().id]?.trim()) &&
                    availModels().length > 0);
                const isExpanded = () => expandedProviderId() === prov().id;
                const isFetching = () => fetchingProviderId() === prov().id;
                const displayName = () =>
                  zh() && prov().labelZh ? prov().labelZh! : prov().label;
                const subtitle = () => {
                  const customUrl = props.cloudProviderUrls()[prov().id]?.trim();
                  if (customUrl) return customUrl;
                  if (prov().isCustom) {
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
                        {/* API Key + Fetch */}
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

                        {/* Model Pills + Manual Model ID Input */}
                        <View class="flex-col gap-1.5">
                          <Text class="text-[11px] font-medium text-muted-foreground">
                            {L("models.modelsListLabel")}
                          </Text>
                          <If when={availModels().length > 0}>
                            <View class="flex-row flex-wrap gap-1.5">
                              <Each of={availModels().slice(0, 10)}>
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
