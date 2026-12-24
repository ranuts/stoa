import { Clipboard, colorScheme, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { CLOUD_PROVIDERS, fetchProviderModels, type CloudProviderPreset } from "../../cloud-presets";
import { evaluateModelFit, wiredLimitCommand } from "../../fit";
import { MODELS, type ModelSpec } from "../../models";
import { FormRow, type SettingsModalProps } from "./shared";

const PRIMARY_MODELS = MODELS.slice(0, 3);
const EXTRA_MODELS = MODELS.slice(3);

export function ModelsTab(props: SettingsModalProps) {
  const showMoreModels = signal<boolean>(false);
  const fetchingProviderId = signal<string | null>(null);
  const zh = () => props.locale() === "zh";

  const handleFetchModels = async (prov: CloudProviderPreset) => {
    const key = (props.cloudProviderKeys()[prov.id] ?? "").trim();
    if (!key) {
      props.onNotice(zh() ? `请先填入 ${prov.label} API Key` : `Enter ${prov.label} API Key first`);
      return;
    }
    fetchingProviderId.set(prov.id);
    try {
      const res = await fetchProviderModels(prov.baseUrl, key);
      if (res.ok && res.models.length > 0) {
        props.onSetProviderModels(prov.id, res.models);
        props.onNotice(
          zh()
            ? `${prov.label} 验证成功，已拉取 ${res.models.length} 个模型`
            : `${prov.label} verified (${res.models.length} models)`,
        );
      } else {
        props.onNotice(
          zh()
            ? `${prov.label} 验证失败（${res.error ?? "请检查 Key"}），仍可使用内置模型列表`
            : `${prov.label} fetch failed (${res.error ?? "check key"})`,
        );
      }
    } finally {
      fetchingProviderId.set(null);
    }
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
            · {m().description}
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
                  value={`${props.externalGgufs().length} found`}
                  last={!props.isMac || props.hardware().totalRamGb > 24}
                  onPress={props.onScanExternalGgufs}
                />
              </If>
              <If when={props.isMac && props.hardware().totalRamGb <= 24}>
                <FormRow
                  label="macOS GPU Wired Limit"
                  value="Copy cmd ↗"
                  last
                  onPress={() => {
                    void Clipboard.writeText(wiredLimitCommand(props.hardware())).then(() =>
                      props.onNotice("Copied macOS wired_limit_mb command"),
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

      {/* SUB-TAB 2: CLOUD PROVIDERS (Configure Key first, then select model) */}
      <If when={props.modelsSubTab() === "cloud"}>
        <View class="flex-col gap-3">
          <Text class="text-[12px] text-muted-foreground">
            {zh()
              ? "先为服务商配置 API Key（系统 Keychain 加密保存），配置后即可在输入框模型列表中直接选用该服务商下的模型。"
              : "Add an API key per provider (stored in OS Keychain). Configured providers automatically appear in the composer model switcher."}
          </Text>

          <Each of={CLOUD_PROVIDERS}>
            {(prov) => {
              const savedKey = () => props.cloudProviderKeys()[prov().id] ?? "";
              const hasKey = () => savedKey().trim().length > 0;
              const availModels = () => {
                const fetched = props.cloudProviderModels()[prov().id];
                return fetched && fetched.length > 0 ? fetched : prov().models;
              };
              const isFetching = () => fetchingProviderId() === prov().id;

              return (
                <View class="rounded-[14px] bg-card border border-border p-3.5 flex-col gap-2.5">
                  <View class="flex-row items-center justify-between gap-2">
                    <View class="flex-row items-center gap-2">
                      <Text class="text-[13.5px] font-medium text-foreground">{prov().label}</Text>
                      <View
                        class={`px-1.5 py-0.5 rounded-[6px] ${
                          hasKey() ? "bg-primary/10" : "bg-muted"
                        }`}
                      >
                        <Text
                          class={`text-[10.5px] font-medium ${
                            hasKey() ? "text-accent" : "text-muted-foreground"
                          }`}
                        >
                          {hasKey()
                            ? zh()
                              ? "已配置"
                              : "Configured"
                            : zh()
                              ? "未配置 Key"
                              : "No Key"}
                        </Text>
                      </View>
                    </View>
                    <Text class="text-[11px] text-muted-foreground">{prov().baseUrl}</Text>
                  </View>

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
                      class="px-2.5 py-1.5 rounded-[8px] bg-secondary border border-border hover:bg-muted/80 active:scale-[0.97]"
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

                  {/* Selectable models (enabled once API Key is configured) */}
                  <If when={hasKey()}>
                    <View class="flex-row flex-wrap gap-1.5 pt-0.5">
                      <Each of={availModels().slice(0, 6)}>
                        {(modelId) => {
                          const isCurrent = () =>
                            props.routeTarget() === "cloud" &&
                            props.cloudConfig().model === modelId();
                          return (
                            <View
                              role="button"
                              class={`px-2.5 py-1 rounded-[8px] border transition-colors ${
                                isCurrent()
                                  ? "bg-primary border-primary"
                                  : "bg-secondary border-border hover:bg-muted/80"
                              }`}
                              onPress={() =>
                                props.onActivateCloudModel(prov().id, prov().baseUrl, modelId())
                              }
                            >
                              <Text
                                class={`text-[11.5px] font-medium ${
                                  isCurrent() ? "text-primary-foreground" : "text-foreground"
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
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
