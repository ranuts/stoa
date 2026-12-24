import { Clipboard, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { DiscoveredGguf, LocalModelPaths, SpecMode } from "../engine";
import { evaluateModelFit, wiredLimitCommand, type ContextMode, type HardwareProfile } from "../fit";
import { DEFAULT_GATEWAY_URL } from "../gateway";
import type { UiStrings } from "../i18n";
import type { McpServerConnection } from "../mcp";
import { MODELS, type ModelSpec } from "../models";
import type { ThemePreference } from "../theme";
import type { CloudConfig, EngineBackend, RouteTarget } from "../types";

export type DrawerTab = "models" | "engine";

export interface EngineDrawerProps {
  t: () => UiStrings;
  desktop: boolean;
  isMac: boolean;
  shortcutLabel: string;
  activeTab: () => DrawerTab;
  onSelectTab: (tab: DrawerTab) => void;
  themePref: () => ThemePreference;
  onCycleTheme: () => void;
  onToggleLocale: () => void;
  onExportMarkdown: () => void;
  onOpenQuickAsk: () => void;
  routeTarget: () => RouteTarget;
  onSetRouteTarget: (target: RouteTarget) => void;
  hardware: () => HardwareProfile;
  cachedModels: () => Record<string, LocalModelPaths>;
  externalGgufs: () => DiscoveredGguf[];
  onScanExternalGgufs: () => void;
  runningModelId: () => string | null;
  busyModelId: () => string | null;
  engineLog: () => string;
  onStartModel: (model: ModelSpec) => void;
  onStopEngine: () => void;
  onDownloadModel: (model: ModelSpec) => void;
  engineBackend: () => EngineBackend;
  onToggleBackend: () => void;
  contextMode: () => ContextMode;
  onCycleContextMode: () => void;
  specMode: () => SpecMode;
  onCycleSpecMode: () => void;
  ecoMode: () => boolean;
  onToggleEcoMode: () => void;
  idleUnloadMins: () => number;
  onCycleIdleUnload: () => void;
  cpuMoeOffload: () => boolean;
  onToggleCpuMoe: () => void;
  autoRoute: () => boolean;
  onToggleAutoRoute: () => void;
  localRag: () => boolean;
  onToggleLocalRag: () => void;
  toolsEnabled: () => boolean;
  onToggleTools: () => void;
  strictJson: () => boolean;
  onToggleStrictJson: () => void;
  cachePrompt: () => boolean;
  onToggleCachePrompt: () => void;
  onSaveKvSlot: () => void;
  onRestoreKvSlot: () => void;
  mcpUrl: () => string;
  onMcpUrlChange: (v: string) => void;
  mcpConn: () => McpServerConnection | null;
  onConnectMcp: () => void;
  gatewayRunning: () => boolean;
  onToggleGateway: () => void;
  baseUrl: () => string;
  onBaseUrlChange: (v: string) => void;
  cloudConfig: () => CloudConfig;
  onCloudConfigChange: (patch: Partial<CloudConfig>) => void;
  onCheckUpdates: () => void;
  onClose: () => void;
  onNotice: (msg: string) => void;
}

function TogglePill(p: { label: string; active: boolean; onPress: () => void }) {
  return (
    <View
      role="button"
      class={`px-2.5 py-1 rounded-lg border ${
        p.active ? "bg-primary border-primary" : "bg-card border-border"
      }`}
      onPress={p.onPress}
    >
      <Text
        class={`text-[11px] font-medium ${
          p.active ? "text-primary-foreground" : "text-muted-foreground"
        }`}
      >
        {p.label}
      </Text>
    </View>
  );
}

const CTX_LABELS: Record<ContextMode, string> = {
  "16k": "16K",
  "32k-q8": "32K Q8",
  "32k-q8q4": "32K Q8/Q4",
  "64k-q4": "64K Q4",
};

const SPEC_LABELS: Record<SpecMode, string> = {
  ngram: "Spec: N-gram",
  draft: "Spec: Draft",
  mtp: "Spec: MTP",
};

const PRIMARY_MODELS = MODELS.slice(0, 3);
const EXTRA_MODELS = MODELS.slice(3);

export function EngineDrawer(props: EngineDrawerProps) {
  const showMoreModels = signal<boolean>(false);

  const renderModelRow = (m: () => ModelSpec) => {
    const fit = () =>
      evaluateModelFit(m().rssGb, props.contextMode(), props.hardware().usableBudgetGb);
    const cached = () => Boolean(props.cachedModels()[m().id]);
    const active = () => props.routeTarget() === "local" && props.runningModelId() === m().id;
    const busy = () => props.busyModelId() === m().id;

    return (
      <View
        class={`px-3 py-2.5 mb-2 rounded-xl border ${
          active() ? "bg-card border-primary" : "bg-card border-border"
        }`}
      >
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-1 min-w-0">
            <Text class="text-[12.5px] font-semibold text-foreground" style={{ numberOfLines: 1 }}>
              {m().name}
            </Text>
            <Text class="text-[10.5px] text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
              {m().quant} · {m().sizeLabel} ·{" "}
              {active()
                ? props.t().running
                : cached()
                  ? props.t().cachedLocally
                  : props.t().notCached}
            </Text>
          </View>
          <If when={props.desktop}>
            <View class="flex-row items-center gap-1.5">
              <Text
                class="text-[10px] font-medium"
                style={{
                  color:
                    fit().status === "fits"
                      ? "#28a948"
                      : fit().status === "tight"
                        ? "#d97706"
                        : "#d70f2f",
                }}
              >
                {fit().status === "fits" ? "●" : fit().status === "tight" ? "◐" : "○"}
              </Text>
              <View
                role="button"
                class={`px-2.5 py-1 rounded-lg ${active() ? "bg-destructive" : "bg-primary"}`}
                onPress={() => {
                  props.onSetRouteTarget("local");
                  if (active()) props.onStopEngine();
                  else props.onStartModel(m());
                }}
              >
                <Text class="text-[10.5px] font-medium text-primary-foreground">
                  {busy() ? props.t().starting : active() ? props.t().stop : props.t().start}
                </Text>
              </View>
            </View>
          </If>
        </View>
      </View>
    );
  };

  return (
    <View class="w-[316px] bg-secondary border-l border-border flex-col">
      {/* Header + Clean 2-Tab Switcher */}
      <View class="px-4 pt-11 pb-2.5 border-b border-border flex-col gap-2.5">
        <View class="flex-row items-center justify-between">
          <Text class="text-[13px] font-semibold text-foreground">
            {props.activeTab() === "models"
              ? props.t().localModelsTitle
              : props.t().settingsLabel}
          </Text>
          <View role="button" class="px-2 py-0.5 rounded-md bg-muted" onPress={props.onClose}>
            <Text class="text-[11px] text-muted-foreground">{props.t().done}</Text>
          </View>
        </View>

        <View class="p-0.5 rounded-lg bg-muted flex-row">
          <View
            role="button"
            class={`flex-1 py-1 rounded-md items-center ${
              props.activeTab() === "models" ? "bg-card" : ""
            }`}
            onPress={() => props.onSelectTab("models")}
          >
            <Text
              class={`text-[11px] font-medium ${
                props.activeTab() === "models" ? "text-foreground" : "text-muted-foreground"
              }`}
            >
              {props.t().modelsTab}
            </Text>
          </View>
          <View
            role="button"
            class={`flex-1 py-1 rounded-md items-center ${
              props.activeTab() === "engine" ? "bg-card" : ""
            }`}
            onPress={() => props.onSelectTab("engine")}
          >
            <Text
              class={`text-[11px] font-medium ${
                props.activeTab() === "engine" ? "text-foreground" : "text-muted-foreground"
              }`}
            >
              {props.t().engineTab}
            </Text>
          </View>
        </View>
      </View>

      <Scroll class="flex-1 px-4 py-3">
        <If
          when={props.activeTab() === "models"}
          else={
            <View class="flex-col">
              {/* General: Language, Theme, Export, Quick Ask */}
              <Text class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
                {props.t().generalSection}
              </Text>
              <View class="flex-row flex-wrap gap-1.5 mb-4">
                <TogglePill
                  label={props.t().langPill}
                  active={false}
                  onPress={props.onToggleLocale}
                />
                <TogglePill
                  label={props.t().themeLabel(props.themePref())}
                  active={false}
                  onPress={props.onCycleTheme}
                />
                <TogglePill
                  label={props.t().exportMd}
                  active={false}
                  onPress={props.onExportMarkdown}
                />
                <If when={props.desktop}>
                  <TogglePill
                    label={`Quick Ask ${props.shortcutLabel}`}
                    active={false}
                    onPress={props.onOpenQuickAsk}
                  />
                </If>
              </View>

              <Text class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
                {props.t().inferenceRuntime}
              </Text>
              <View class="flex-row flex-wrap gap-1.5 mb-4">
                <If when={props.isMac}>
                  <TogglePill
                    label={`Engine: ${props.engineBackend()}`}
                    active={props.engineBackend() === "mlx"}
                    onPress={props.onToggleBackend}
                  />
                </If>
                <TogglePill
                  label={CTX_LABELS[props.contextMode()]}
                  active={props.contextMode() !== "16k"}
                  onPress={props.onCycleContextMode}
                />
                <TogglePill
                  label={SPEC_LABELS[props.specMode()]}
                  active={true}
                  onPress={props.onCycleSpecMode}
                />
                <TogglePill
                  label={`Eco: ${props.ecoMode() ? "ON" : "OFF"}`}
                  active={props.ecoMode()}
                  onPress={props.onToggleEcoMode}
                />
                <TogglePill
                  label={`Idle: ${props.idleUnloadMins() === 0 ? "OFF" : `${props.idleUnloadMins()}m`}`}
                  active={props.idleUnloadMins() > 0}
                  onPress={props.onCycleIdleUnload}
                />
                <TogglePill
                  label={`--cpu-moe: ${props.cpuMoeOffload() ? "ON" : "OFF"}`}
                  active={props.cpuMoeOffload()}
                  onPress={props.onToggleCpuMoe}
                />
              </View>

              <Text class="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground mb-2">
                {props.t().routingRagHarness}
              </Text>
              <View class="flex-row flex-wrap gap-1.5 mb-3">
                <TogglePill
                  label={`Auto-Route: ${props.autoRoute() ? "ON" : "OFF"}`}
                  active={props.autoRoute()}
                  onPress={props.onToggleAutoRoute}
                />
                <TogglePill
                  label={`Local RAG: ${props.localRag() ? "ON" : "OFF"}`}
                  active={props.localRag()}
                  onPress={props.onToggleLocalRag}
                />
                <TogglePill
                  label={`KV Cache: ${props.cachePrompt() ? "ON" : "OFF"}`}
                  active={props.cachePrompt()}
                  onPress={props.onToggleCachePrompt}
                />
                <TogglePill
                  label={`Tools: ${props.toolsEnabled() ? "ON" : "OFF"}`}
                  active={props.toolsEnabled()}
                  onPress={props.onToggleTools}
                />
                <TogglePill
                  label={`JSON: ${props.strictJson() ? "GBNF" : "OFF"}`}
                  active={props.strictJson()}
                  onPress={props.onToggleStrictJson}
                />
              </View>

              <View class="flex-row gap-2 mb-4">
                <View
                  role="button"
                  class="flex-1 py-1.5 rounded-lg bg-card border border-border items-center"
                  onPress={props.onSaveKvSlot}
                >
                  <Text class="text-[11px] font-medium text-foreground">{props.t().saveKv}</Text>
                </View>
                <View
                  role="button"
                  class="flex-1 py-1.5 rounded-lg bg-card border border-border items-center"
                  onPress={props.onRestoreKvSlot}
                >
                  <Text class="text-[11px] font-medium text-foreground">{props.t().loadKv}</Text>
                </View>
              </View>

              {/* Local AI Gateway */}
              <If when={props.desktop}>
                <View class="mb-4 p-3 rounded-xl bg-card border border-border">
                  <View class="flex-row items-center justify-between mb-1.5">
                    <Text class="text-[11.5px] font-semibold text-foreground">
                      {props.t().gatewayTitle}
                    </Text>
                    <TogglePill
                      label={props.gatewayRunning() ? props.t().running : props.t().start}
                      active={props.gatewayRunning()}
                      onPress={props.onToggleGateway}
                    />
                  </View>
                  <Text class="text-[10.5px] text-muted-foreground mb-2">
                    {props.t().gatewayDesc}
                  </Text>
                  <View
                    role="button"
                    class="px-2.5 py-1.5 rounded-lg bg-muted"
                    onPress={() => {
                      void Clipboard.writeText(DEFAULT_GATEWAY_URL).then(() =>
                        props.onNotice(`Copied ${DEFAULT_GATEWAY_URL}`),
                      );
                    }}
                  >
                    <Text class="text-[10.5px] text-foreground">{DEFAULT_GATEWAY_URL} · Copy</Text>
                  </View>
                </View>
              </If>

              {/* Streamable HTTP MCP Host */}
              <View class="mb-4 p-3 rounded-xl bg-card border border-border">
                <Text class="text-[11.5px] font-semibold text-foreground mb-2">
                  {props.t().mcpTitle}
                </Text>
                <View class="flex-row gap-1.5">
                  <Input
                    class="flex-1 px-2.5 py-1.5 rounded-lg bg-background border border-border text-[11px] text-foreground"
                    placeholder="http://127.0.0.1:3001/mcp"
                    value={props.mcpUrl()}
                    onChange={(e) => props.onMcpUrlChange(e.value)}
                  />
                  <View
                    role="button"
                    class="px-2.5 py-1.5 rounded-lg bg-primary justify-center"
                    onPress={props.onConnectMcp}
                  >
                    <Text class="text-[11px] font-medium text-primary-foreground">
                      {props.t().connect}
                    </Text>
                  </View>
                </View>
                <If when={Boolean(props.mcpConn())}>
                  <Text class="text-[10.5px] text-muted-foreground mt-1.5">
                    Connected: {props.mcpConn()?.serverName} ({props.mcpConn()?.tools.length} tools)
                  </Text>
                </If>
              </View>

              {/* Local & Cloud Endpoints */}
              <View class="mb-4 p-3 rounded-xl bg-card border border-border">
                <Text class="text-[11.5px] font-semibold text-foreground mb-2">
                  {props.t().endpointsTitle}
                </Text>
                <Text class="text-[10px] text-muted-foreground mb-1">{props.t().localServerUrl}</Text>
                <Input
                  class="w-full px-2.5 py-1.5 mb-2 rounded-lg bg-background border border-border text-[11px] text-foreground"
                  value={props.baseUrl()}
                  onChange={(e) => props.onBaseUrlChange(e.value)}
                />
                <Text class="text-[10px] text-muted-foreground mb-1">{props.t().cloudBaseUrl}</Text>
                <Input
                  class="w-full px-2.5 py-1.5 mb-2 rounded-lg bg-background border border-border text-[11px] text-foreground"
                  value={props.cloudConfig().baseUrl}
                  onChange={(e) => props.onCloudConfigChange({ baseUrl: e.value })}
                />
                <Text class="text-[10px] text-muted-foreground mb-1">{props.t().cloudModel}</Text>
                <Input
                  class="w-full px-2.5 py-1.5 mb-2 rounded-lg bg-background border border-border text-[11px] text-foreground"
                  value={props.cloudConfig().model}
                  onChange={(e) => props.onCloudConfigChange({ model: e.value })}
                />
                <Text class="text-[10px] text-muted-foreground mb-1">{props.t().cloudApiKey}</Text>
                <Input
                  class="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-[11px] text-foreground"
                  placeholder="sk-..."
                  masked
                  value={props.cloudConfig().apiKey}
                  onChange={(e) => props.onCloudConfigChange({ apiKey: e.value })}
                />
              </View>

              <View
                role="button"
                class="py-2 rounded-lg bg-card border border-border items-center"
                onPress={props.onCheckUpdates}
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {props.t().checkUpdates}
                </Text>
              </View>
            </View>
          }
        >
          {/* Clean 3-Model Primary Picker + Cloud + Collapsible 32GB+ */}
          <View class="flex-col">
            <Each of={PRIMARY_MODELS}>{renderModelRow}</Each>

            {/* Cloud Provider Option */}
            <View
              role="button"
              class={`px-3 py-2.5 mb-3 rounded-xl border flex-row items-center justify-between ${
                props.routeTarget() === "cloud" ? "bg-card border-primary" : "bg-card border-border"
              }`}
              onPress={() => props.onSetRouteTarget("cloud")}
            >
              <View class="flex-1 min-w-0">
                <Text class="text-[12.5px] font-semibold text-foreground">
                  {props.t().cloud} · {props.cloudConfig().model}
                </Text>
                <Text class="text-[10.5px] text-muted-foreground mt-0.5">
                  OpenAI-compatible fallback
                </Text>
              </View>
              <Text class="text-[11px] text-muted-foreground">
                {props.routeTarget() === "cloud" ? "✓" : "Use"}
              </Text>
            </View>

            {/* Collapsible More Models (32 GB+) */}
            <View
              role="button"
              class="px-2 py-2 flex-row items-center justify-between"
              onPress={() => showMoreModels.update((v) => !v)}
            >
              <Text class="text-[11px] font-medium text-muted-foreground">
                {props.t().moreModels}
              </Text>
              <Text class="text-[10px] text-muted-foreground">
                {showMoreModels() ? "▲" : "▼"}
              </Text>
            </View>

            <If when={showMoreModels()}>
              <View class="mt-1">
                <Each of={EXTRA_MODELS}>{renderModelRow}</Each>
                <If when={props.desktop}>
                  <View
                    role="button"
                    class="mt-1 px-3 py-2 rounded-lg bg-muted items-center"
                    onPress={props.onScanExternalGgufs}
                  >
                    <Text class="text-[11px] text-foreground">
                      {props.t().scanGgufs} ({props.externalGgufs().length})
                    </Text>
                  </View>
                </If>
                <If when={props.isMac && props.hardware().totalRamGb <= 24}>
                  <View
                    role="button"
                    class="mt-2 px-3 py-2 rounded-lg bg-card border border-border items-center"
                    onPress={() => {
                      void Clipboard.writeText(wiredLimitCommand(props.hardware())).then(() =>
                        props.onNotice("Copied macOS wired_limit_mb command"),
                      );
                    }}
                  >
                    <Text class="text-[10.5px] text-muted-foreground">
                      {props.t().copyWiredLimit}
                    </Text>
                  </View>
                </If>
              </View>
            </If>

            <If when={Boolean(props.engineLog())}>
              <View class="mt-2 px-3 py-2 rounded-lg bg-muted">
                <Text class="text-[10.5px] text-muted-foreground" style={{ numberOfLines: 2 }}>
                  {props.engineLog()}
                </Text>
              </View>
            </If>
          </View>
        </If>
      </Scroll>
    </View>
  );
}
