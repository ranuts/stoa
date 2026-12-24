import { Clipboard, colorScheme, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  CLOUD_PROVIDERS,
  detectCloudProvider,
  fetchProviderModels,
  type CloudProviderPreset,
} from "../../cloud-presets";
import { evaluateModelFit, wiredLimitCommand } from "../../fit";
import { MODELS, type ModelSpec } from "../../models";
import { FormRow, type SettingsModalProps } from "./shared";

const PRIMARY_MODELS = MODELS.slice(0, 3);
const EXTRA_MODELS = MODELS.slice(3);

export function ModelsTab(props: SettingsModalProps) {
  const showMoreModels = signal<boolean>(false);
  const expandedProviderId = signal<string | null>(null);
  const fetchingProviderId = signal<string | null>(null);
  const customModelDraft = signal<string>("");
  const zh = () => props.locale() === "zh";

  const effectiveBaseUrl = (prov: CloudProviderPreset) =>
    props.cloudProviderUrls()[prov.id]?.trim() || prov.baseUrl;

  const handleFetchModels = async (prov: CloudProviderPreset) => {
    const key = (props.cloudProviderKeys()[prov.id] ?? "").trim();
    const url = effectiveBaseUrl(prov);
    const label = zh() && prov.labelZh ? prov.labelZh : prov.label;
    if (!key && !prov.isCustom) {
      props.onNotice(zh() ? `请先填入 ${label} API Key` : `Enter ${label} API Key first`);
      return;
    }
    fetchingProviderId.set(prov.id);
    try {
      const res = await fetchProviderModels(url, key);
      if (res.ok && res.models.length > 0) {
        props.onSetProviderModels(prov.id, res.models);
        props.onNotice(
          zh()
            ? `${label} 验证成功，已拉取 ${res.models.length} 个模型`
            : `${label} verified (${res.models.length} models)`,
        );
      } else {
        props.onNotice(
          zh()
            ? `${label} 拉取失败（${res.error ?? "请检查地址与 Key"}），可手动添加模型 ID`
            : `${label} fetch failed (${res.error ?? "check URL & key"}) — you can add model IDs manually`,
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
              {zh() ? "本地模型" : "Local Models"}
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
              {zh() ? "云端服务商" : "Cloud Providers"}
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
                desc={
                  zh()
                    ? "选择磁盘上任意 .gguf 权重文件直接运行"
                    : "Pick any local .gguf weight file from disk"
                }
                value={zh() ? "选择文件…" : "Browse…"}
                last
                onPress={props.onImportLocalGguf}
              />
            </If>
          </View>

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
                  value={
                    zh()
                      ? `已发现 ${props.externalGgufs().length} 个`
                      : `${props.externalGgufs().length} found`
                  }
                  last={!props.isMac || props.hardware().totalRamGb > 24}
                  onPress={props.onScanExternalGgufs}
                />
              </If>
              <If when={props.isMac && props.hardware().totalRamGb <= 24}>
                <FormRow
                  label={zh() ? "macOS 显存上限解锁" : "macOS GPU Wired Limit"}
                  value={zh() ? "复制命令 ↗" : "Copy cmd ↗"}
                  last
                  onPress={() => {
                    void Clipboard.writeText(wiredLimitCommand(props.hardware())).then(() =>
                      props.onNotice(
                        zh()
                          ? "已复制 macOS wired_limit_mb 命令"
                          : "Copied macOS wired_limit_mb command",
                      ),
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
          <Text class="text-[12px] text-muted-foreground">
            {zh()
              ? "点击任一服务商展开配置 API Key（系统 Keychain 加密）与接口地址；支持自定义 OpenAI 兼容网关及手动添加模型。"
              : "Click a provider to configure its API key (OS Keychain) and Base URL. Supports Custom OpenAI-compatible gateways and manual model IDs."}
          </Text>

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
                              ? zh()
                                ? `已配置 · ${availModels().length}`
                                : `Ready · ${availModels().length}`
                              : zh()
                                ? "未配置"
                                : "Setup"}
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
                            API Key {zh() ? "（系统 Keychain 加密）" : "(OS Keychain)"}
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
                                {isFetching()
                                  ? zh()
                                    ? "拉取中…"
                                    : "Fetching…"
                                  : zh()
                                    ? "验证并拉取"
                                    : "Fetch"}
                              </Text>
                            </View>
                          </View>
                        </View>

                        {/* Editable Base URL (supports proxies, relays, OpenRouter, One-API) */}
                        <View class="flex-col gap-1">
                          <View class="flex-row items-center justify-between">
                            <Text class="text-[11px] font-medium text-muted-foreground">
                              {zh() ? "API 接口地址 (Base URL)" : "API Base URL"}
                            </Text>
                            <If when={Boolean(props.cloudProviderUrls()[prov().id]?.trim())}>
                              <View
                                role="button"
                                onPress={() => props.onSaveProviderUrl(prov().id, "")}
                              >
                                <Text class="text-[10.5px] text-accent">
                                  {zh() ? "恢复默认" : "Reset"}
                                </Text>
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
                            {zh()
                              ? "模型列表（点击即可切换使用）"
                              : "Models (click to activate)"}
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
                              placeholder={
                                zh()
                                  ? "手动添加模型 ID（如 deepseek-v3 / gpt-4.1）…"
                                  : "Add model ID manually (e.g. gpt-4.1)…"
                              }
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
                                {zh() ? "+ 添加" : "+ Add"}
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
