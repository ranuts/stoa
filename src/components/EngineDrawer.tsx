import { Clipboard, Scroll, signal, Text, View } from "nsh";
import { Input, Switch } from "nsh/base";
import type { CustomSkill } from "../commands";
import type { DiscoveredGguf, DownloadProgress, LocalModelPaths, SpecMode } from "../engine";
import { evaluateModelFit, wiredLimitCommand, type ContextMode, type HardwareProfile } from "../fit";
import { DEFAULT_GATEWAY_URL } from "../gateway";
import type { Locale, UiStrings } from "../i18n";
import type { McpServerConnection } from "../mcp";
import type { StdioMcpConnection } from "../mcp-stdio";
import { MODELS, type ModelSpec } from "../models";
import { PRESETS } from "../presets";
import type { ThemePreference } from "../theme";
import type { CloudConfig, EngineBackend, MemoryItem, RouteTarget } from "../types";
import { Icon, type IconName } from "./Icon";

export type SettingsTab = "general" | "memory" | "models" | "integrations" | "advanced";

export interface SettingsModalProps {
  t: () => UiStrings;
  locale: () => Locale;
  desktop: boolean;
  isMac: boolean;
  shortcutLabel: string;
  activeTab: () => SettingsTab;
  onSelectTab: (tab: SettingsTab) => void;
  themePref: () => ThemePreference;
  onSetTheme: (pref: ThemePreference) => void;
  onSetLocale: (loc: Locale) => void;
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
  downloadProgress: () => DownloadProgress | null;
  onCancelDownload: () => void;
  customModels: () => ModelSpec[];
  onImportLocalGguf: () => void;
  engineRssMb: () => number | null;
  activePresetId: () => string;
  onSelectPreset: (presetId: string) => void;
  customSystemPrompt: () => string;
  onCustomSystemPromptChange: (v: string) => void;
  workspaceDir: () => string;
  onChooseWorkspaceDir: () => void;
  onClearWorkspaceDir: () => void;
  autoStartModel: () => boolean;
  onToggleAutoStartModel: () => void;
  backgroundMode: () => boolean;
  onToggleBackgroundMode: () => void;
  permissionMode: () => "ask" | "readonly" | "auto";
  onCyclePermissionMode: () => void;
  customSkills: () => CustomSkill[];
  onAddCustomSkill: (skill: CustomSkill) => void;
  onDeleteCustomSkill: (id: string) => void;
  memories: () => MemoryItem[];
  onAddMemory: (content: string) => void;
  onToggleMemory: (id: string) => void;
  onDeleteMemory: (id: string) => void;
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
  chromeMcpConn: () => StdioMcpConnection | null;
  onToggleChromeMcp: () => void;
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

const CTX_LABELS: Record<ContextMode, string> = {
  "16k": "16K",
  "32k-q8": "32K Q8",
  "32k-q8q4": "32K Q8/Q4",
  "64k-q4": "64K Q4",
};

const SPEC_LABELS: Record<SpecMode, string> = {
  ngram: "N-gram",
  draft: "Draft",
  mtp: "MTP",
};

const PRIMARY_MODELS = MODELS.slice(0, 3);
const EXTRA_MODELS = MODELS.slice(3);

function FormRow(p: {
  label: string;
  desc?: string;
  value: string;
  active?: boolean;
  last?: boolean;
  onPress: () => void;
}) {
  return (
    <View
      class={`px-4 py-3 flex-row items-center justify-between gap-3 ${
        p.last ? "" : "border-b border-border"
      }`}
    >
      <View class="flex-1 min-w-0">
        <Text class="text-[13px] font-medium text-foreground">{p.label}</Text>
        <If when={Boolean(p.desc)}>
          <Text class="text-[11px] text-muted-foreground mt-0.5">{p.desc ?? ""}</Text>
        </If>
      </View>
      <View
        role="button"
        class={`px-3 py-1 rounded-[8px] border transition-colors ${
          p.active
            ? "bg-primary border-primary hover:opacity-90"
            : "bg-muted border-border hover:bg-muted/80"
        }`}
        onPress={p.onPress}
      >
        <Text
          class={`text-[12px] font-medium ${
            p.active ? "text-primary-foreground" : "text-foreground"
          }`}
        >
          {p.value}
        </Text>
      </View>
    </View>
  );
}

function SwitchRow(p: {
  label: string;
  desc?: string;
  checked: boolean;
  last?: boolean;
  onToggle: () => void;
}) {
  return (
    <View
      class={`px-4 py-3 flex-row items-center justify-between gap-3 ${
        p.last ? "" : "border-b border-border"
      }`}
    >
      <View class="flex-1 min-w-0">
        <Text class="text-[13px] font-medium text-foreground">{p.label}</Text>
        <If when={Boolean(p.desc)}>
          <Text class="text-[11px] text-muted-foreground mt-0.5">{p.desc ?? ""}</Text>
        </If>
      </View>
      <Switch
        checked={p.checked}
        onChange={() => p.onToggle()}
        accessibilityLabel={p.label}
        trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
        thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
      />
    </View>
  );
}

export function EngineDrawer(props: SettingsModalProps) {
  const showMoreModels = signal<boolean>(false);
  const expandedConnector = signal<"chrome" | "gateway" | "mcp" | "cloud" | null>(null);
  const newSkillCmd = signal("");
  const newSkillPrompt = signal("");
  const newMemoryText = signal("");
  const zh = () => props.locale() === "zh";

  const navItems: Array<{ id: SettingsTab; icon: IconName; en: string; zh: string }> = [
    { id: "general", icon: "settings", en: "General", zh: "通用" },
    { id: "memory", icon: "sparkles", en: "Memory", zh: "长期记忆" },
    { id: "models", icon: "cpu", en: "Models", zh: "模型" },
    { id: "integrations", icon: "plug", en: "Integrations", zh: "连接与扩展" },
    { id: "advanced", icon: "sliders", en: "Advanced", zh: "高级调优" },
  ];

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
                    ? "#28a948"
                    : fit().status === "tight"
                      ? "#d97706"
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
    /* Centered macOS System Settings Sheet Overlay (click backdrop to dismiss) */
    <View class="absolute inset-0 items-center justify-center p-6">
      <View
        role="button"
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.28)" }}
        onPress={props.onClose}
      />
      <View class="w-[680px] max-w-full h-[500px] max-h-full rounded-[24px] bg-background shadow-2xl border border-border flex-row overflow-hidden">
        {/* Left Navigation Column (macOS System Settings style, Lucide icons) */}
        <View class="w-[176px] bg-secondary border-r border-border p-3 flex-col justify-between">
          <View class="flex-col gap-1">
            <Text class="px-2.5 pt-1.5 pb-2.5 text-[14px] font-medium text-foreground">
              {props.t().settingsLabel}
            </Text>
            <Each of={navItems}>
              {(item) => {
                const selected = () => props.activeTab() === item().id;
                return (
                  <View
                    role="button"
                    class={`px-2.5 py-2 rounded-[10px] flex-row items-center gap-2.5 transition-all duration-150 active:scale-[0.98] ${
                      selected() ? "bg-muted" : "hover:bg-muted/60"
                    }`}
                    onPress={() => props.onSelectTab(item().id)}
                  >
                    <Icon
                      name={item().icon}
                      size={14}
                      tone={selected() ? "foreground" : "muted"}
                    />
                    <Text
                      class={`text-[13px] ${
                        selected() ? "font-medium text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      {zh() ? item().zh : item().en}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>

          <View
            role="button"
            class="px-3 py-1.5 rounded-[8px] bg-muted items-center"
            onPress={props.onClose}
          >
            <Text class="text-[12px] font-medium text-foreground">{props.t().done}</Text>
          </View>
        </View>

        {/* Right Grouped Form Content */}
        <Scroll class="flex-1 p-5 bg-background">
          {/* TAB 1: GENERAL */}
          <If when={props.activeTab() === "general"}>
            <View class="flex-col gap-4">
              <Text class="text-[15px] font-semibold text-foreground">
                {zh() ? "通用" : "General"}
              </Text>

              <View class="rounded-xl bg-card border border-border">
                {/* Language Row */}
                <View class="px-4 py-3 border-b border-border flex-row items-center justify-between">
                  <Text class="text-[12.5px] font-medium text-foreground">
                    {zh() ? "界面语言" : "Language"}
                  </Text>
                  <View class="p-0.5 rounded-lg bg-muted flex-row">
                    <View
                      role="button"
                      class={`px-2.5 py-1 rounded-md ${props.locale() === "en" ? "bg-card" : ""}`}
                      onPress={() => props.onSetLocale("en")}
                    >
                      <Text class="text-[11px] font-medium text-foreground">English</Text>
                    </View>
                    <View
                      role="button"
                      class={`px-2.5 py-1 rounded-md ${props.locale() === "zh" ? "bg-card" : ""}`}
                      onPress={() => props.onSetLocale("zh")}
                    >
                      <Text class="text-[11px] font-medium text-foreground">简体中文</Text>
                    </View>
                  </View>
                </View>

                {/* Appearance Row */}
                <View class="px-4 py-3 border-b border-border flex-row items-center justify-between">
                  <Text class="text-[12.5px] font-medium text-foreground">
                    {zh() ? "外观主题" : "Appearance"}
                  </Text>
                  <View class="p-0.5 rounded-lg bg-muted flex-row">
                    <View
                      role="button"
                      class={`px-2.5 py-1 rounded-md ${
                        props.themePref() === "system" ? "bg-card" : ""
                      }`}
                      onPress={() => props.onSetTheme("system")}
                    >
                      <Text class="text-[11px] font-medium text-foreground">
                        {zh() ? "自动" : "Auto"}
                      </Text>
                    </View>
                    <View
                      role="button"
                      class={`px-2.5 py-1 rounded-md ${
                        props.themePref() === "light" ? "bg-card" : ""
                      }`}
                      onPress={() => props.onSetTheme("light")}
                    >
                      <Text class="text-[11px] font-medium text-foreground">
                        {zh() ? "浅色" : "Light"}
                      </Text>
                    </View>
                    <View
                      role="button"
                      class={`px-2.5 py-1 rounded-md ${
                        props.themePref() === "dark" ? "bg-card" : ""
                      }`}
                      onPress={() => props.onSetTheme("dark")}
                    >
                      <Text class="text-[11px] font-medium text-foreground">
                        {zh() ? "深色" : "Dark"}
                      </Text>
                    </View>
                  </View>
                </View>

                <SwitchRow
                  label={props.t().autoStartLabel}
                  desc={props.t().autoStartDesc}
                  checked={props.autoStartModel()}
                  onToggle={props.onToggleAutoStartModel}
                />

                <If when={props.desktop}>
                  <SwitchRow
                    label={props.t().backgroundModeLabel}
                    desc={props.t().backgroundModeDesc}
                    checked={props.backgroundMode()}
                    onToggle={props.onToggleBackgroundMode}
                  />
                </If>

                <FormRow
                  label={zh() ? "空闲自动卸载释放内存" : "Idle Auto-Unload"}
                  desc={zh() ? "空闲超时后自动保存 KV 到 SSD 并停服" : "Save KV to SSD & free RAM when idle"}
                  value={props.idleUnloadMins() === 0 ? "OFF" : `${props.idleUnloadMins()}m`}
                  active={props.idleUnloadMins() > 0}
                  onPress={props.onCycleIdleUnload}
                />

                <FormRow
                  label={zh() ? "导出当前对话" : "Export Thread"}
                  value={props.t().exportMd}
                  onPress={props.onExportMarkdown}
                />

                <FormRow
                  label={zh() ? "软件更新" : "Software Update"}
                  value={zh() ? "检查更新" : "Check…"}
                  last
                  onPress={props.onCheckUpdates}
                />
              </View>

              {/* Agent Preset & System Prompt */}
              <View class="rounded-xl bg-card border border-border p-4 flex-col gap-3">
                <Text class="text-[13px] font-medium text-foreground">
                  {props.t().agentPreset}
                </Text>
                <View class="flex-row flex-wrap gap-1.5">
                  <Each of={PRESETS}>
                    {(p) => {
                      const sel = () => props.activePresetId() === p().id;
                      return (
                        <View
                          role="button"
                          class={`px-2.5 py-1 rounded-[8px] border transition-colors ${
                            sel() ? "bg-primary border-primary" : "bg-muted border-border"
                          }`}
                          onPress={() => props.onSelectPreset(p().id)}
                        >
                          <Text
                            class={`text-[11.5px] font-medium ${
                              sel() ? "text-primary-foreground" : "text-foreground"
                            }`}
                          >
                            {p().label}
                          </Text>
                        </View>
                      );
                    }}
                  </Each>
                </View>
                <Text class="text-[11px] text-muted-foreground">
                  {props.t().customSystemPrompt}
                </Text>
                <Input
                  class="w-full min-h-[56px] px-3 py-2 rounded-lg bg-background border border-border text-[12px] text-foreground"
                  multiline
                  placeholder={PRESETS.find((p) => p.id === props.activePresetId())?.systemPrompt ?? ""}
                  value={props.customSystemPrompt()}
                  onChange={(e) => props.onCustomSystemPromptChange(e.value)}
                />
              </View>

              {/* Workspace Folder Binding (for Agent Tools) */}
              <If when={props.desktop}>
                <View class="rounded-xl bg-card border border-border px-4 py-3 flex-row items-center justify-between gap-3">
                  <View class="flex-1 min-w-0">
                    <Text class="text-[13px] font-medium text-foreground">
                      {props.t().workspaceFolder}
                    </Text>
                    <Text class="text-[11px] text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
                      {props.workspaceDir() || (zh() ? "未绑定（用于相对路径文件读写与终端工具）" : "None (used for workspace-relative tools & shell)")}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-1.5">
                    <If when={Boolean(props.workspaceDir())}>
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-[8px] bg-muted border border-border"
                        onPress={props.onClearWorkspaceDir}
                      >
                        <Text class="text-[11.5px] text-foreground">{props.t().clearFolder}</Text>
                      </View>
                    </If>
                    <View
                      role="button"
                      class="px-2.5 py-1 rounded-[8px] bg-primary"
                      onPress={props.onChooseWorkspaceDir}
                    >
                      <Text class="text-[11.5px] font-medium text-primary-foreground">
                        {props.t().chooseFolder}
                      </Text>
                    </View>
                  </View>
                </View>
              </If>

              {/* Custom / Skills Library */}
              <View class="rounded-xl bg-card border border-border p-4 flex-col gap-2.5">
                <Text class="text-[13px] font-medium text-foreground">
                  {props.t().customSkillsTitle}
                </Text>
                <View class="flex-col gap-1.5">
                  <Each of={props.customSkills()}>
                    {(sk) => (
                      <View class="px-2.5 py-1.5 rounded-[8px] bg-secondary border border-border flex-row items-center justify-between gap-2">
                        <View class="flex-1 min-w-0">
                          <Text class="text-[12px] font-medium text-foreground">
                            {sk().command} · {sk().label}
                          </Text>
                          <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                            {sk().prompt}
                          </Text>
                        </View>
                        <View
                          role="button"
                          class="px-1.5 py-0.5"
                          onPress={() => props.onDeleteCustomSkill(sk().id)}
                        >
                          <Text class="text-[12px] text-muted-foreground">×</Text>
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
                <View class="flex-row gap-1.5 pt-1">
                  <Input
                    class="w-[100px] px-2.5 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
                    placeholder="/polish"
                    value={newSkillCmd()}
                    onChange={(e) => newSkillCmd.set(e.value)}
                  />
                  <Input
                    class="flex-1 px-2.5 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
                    placeholder={zh() ? "输入复用的 Prompt 模板…" : "Reusable prompt template…"}
                    value={newSkillPrompt()}
                    onChange={(e) => newSkillPrompt.set(e.value)}
                  />
                  <View
                    role="button"
                    class="px-3 py-1.5 rounded-lg bg-primary justify-center"
                    onPress={() => {
                      const rawCmd = newSkillCmd().trim().replace(/\s+/g, "-").toLowerCase();
                      const prompt = newSkillPrompt().trim();
                      if (!rawCmd || !prompt) return;
                      const cmd = rawCmd.startsWith("/") ? rawCmd : `/${rawCmd}`;
                      props.onAddCustomSkill({
                        id: `skill-${Date.now().toString(36)}`,
                        command: cmd,
                        label: cmd.slice(1),
                        prompt: `${prompt}\n\n`,
                      });
                      newSkillCmd.set("");
                      newSkillPrompt.set("");
                    }}
                  >
                    <Text class="text-[11.5px] font-medium text-primary-foreground">
                      {props.t().addSkill}
                    </Text>
                  </View>
                </View>
              </View>
            </View>
          </If>

          {/* TAB: MEMORY (Apple System Settings style) */}
          <If when={props.activeTab() === "memory"}>
            <View class="flex-col gap-4">
              <View>
                <Text class="text-[15px] font-medium text-foreground">
                  {zh() ? "长期记忆" : "Memory"}
                </Text>
                <Text class="text-[12px] text-muted-foreground mt-1">
                  {zh()
                    ? "已开启的记忆会自动融入每段对话，无需重复交代你的背景与偏好。"
                    : "Enabled memories automatically carry across conversations without repeating context."}
                </Text>
              </View>

              <View class="rounded-xl bg-card border border-border p-3 flex-row items-center gap-2">
                <Input
                  class="flex-1 text-[12.5px] text-foreground bg-transparent border-0"
                  placeholder={
                    zh()
                      ? "添加一条记忆，如：回答优先给极简 TypeScript 代码…"
                      : "Add a memory, e.g. Prefer concise TypeScript solutions…"
                  }
                  value={newMemoryText()}
                  onChange={(e) => newMemoryText.set(e.value)}
                  onSubmit={() => {
                    const v = newMemoryText().trim();
                    if (!v) return;
                    props.onAddMemory(v);
                    newMemoryText.set("");
                  }}
                />
                <View
                  role="button"
                  class="px-3 py-1.5 rounded-[8px] bg-primary active:scale-[0.96] transition-all duration-150"
                  onPress={() => {
                    const v = newMemoryText().trim();
                    if (!v) return;
                    props.onAddMemory(v);
                    newMemoryText.set("");
                  }}
                >
                  <Text class="text-[11.5px] font-medium text-primary-foreground">
                    {zh() ? "添加" : "Add"}
                  </Text>
                </View>
              </View>

              <If
                when={props.memories().length > 0}
                else={
                  <View class="rounded-xl bg-secondary/60 border border-border p-5 flex-col items-center gap-2.5">
                    <Icon name="sparkles" size={18} tone="muted" />
                    <Text class="text-[12.5px] text-muted-foreground text-center">
                      {zh()
                        ? "还没有保存的记忆 · 点下方示例快速添加"
                        : "No memories yet · Click a starter below"}
                    </Text>
                    <View class="flex-row flex-wrap justify-center gap-1.5 pt-1">
                      <Each
                        of={
                          zh()
                            ? [
                                "我是全栈工程师，优先给简洁可执行的代码",
                                "所有回复默认使用中文，技术术语保留英文",
                                "除非我要求，否则不要写长篇开场白和总结",
                              ]
                            : [
                                "I am a full-stack engineer; prefer concise code",
                                "Skip filler intros and conclusions",
                              ]
                        }
                      >
                        {(sample) => (
                          <View
                            role="button"
                            class="px-2.5 py-1 rounded-[8px] bg-card border border-border hover:bg-muted/80 active:scale-[0.97] transition-all duration-150"
                            onPress={() => props.onAddMemory(sample())}
                          >
                            <Text class="text-[11.5px] text-foreground">+ {sample()}</Text>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                }
              >
                <View class="rounded-xl bg-card border border-border overflow-hidden">
                  <Each of={props.memories()}>
                    {(mem, idx) => (
                      <View
                        class={`px-4 py-3 flex-row items-center justify-between gap-3 ${
                          idx() < props.memories().length - 1 ? "border-b border-border" : ""
                        }`}
                      >
                        <Text class="flex-1 text-[12.5px] text-foreground">{mem().content}</Text>
                        <View class="flex-row items-center gap-2">
                          <Switch
                            checked={mem().enabled}
                            onChange={() => props.onToggleMemory(mem().id)}
                            trackClass="w-8 h-4.5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                            thumbClass="w-3.5 h-3.5 rounded-full bg-background shadow-sm checked:translate-x-3.5 transition-transform"
                          />
                          <View
                            role="button"
                            class="px-1.5 py-0.5 opacity-60 hover:opacity-100"
                            onPress={() => props.onDeleteMemory(mem().id)}
                          >
                            <Text class="text-[13px] text-muted-foreground">×</Text>
                          </View>
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
            </View>
          </If>

          {/* TAB 2: MODELS */}
          <If when={props.activeTab() === "models"}>
            <View class="flex-col gap-3">
              <View class="flex-row items-center justify-between">
                <Text class="text-[15px] font-semibold text-foreground">
                  {props.t().localModelsTitle}
                </Text>
                <View class="flex-row items-center gap-2">
                  <If when={props.engineRssMb() !== null}>
                    <Text class="text-[11px] font-medium text-accent">
                      RSS {((props.engineRssMb() ?? 0) / 1024).toFixed(1)} GB
                    </Text>
                  </If>
                  <Text class="text-[11px] text-muted-foreground">
                    {props.hardware().usableBudgetGb} GB / {props.hardware().totalRamGb} GB RAM
                  </Text>
                </View>
              </View>

              {/* Active Download Progress Bar + Cancel */}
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
                    desc={zh() ? "选择磁盘上任意 .gguf 权重文件直接运行" : "Pick any local .gguf weight file from disk"}
                    value={zh() ? "选择文件…" : "Browse…"}
                    onPress={props.onImportLocalGguf}
                  />
                </If>
                <View
                  role="button"
                  class="px-4 py-3 flex-row items-center justify-between"
                  onPress={() => props.onSetRouteTarget("cloud")}
                >
                  <View>
                    <Text class="text-[13px] font-medium text-foreground">
                      {props.t().cloud} · {props.cloudConfig().model}
                    </Text>
                    <Text class="text-[11px] text-muted-foreground mt-0.5">
                      OpenAI-compatible API
                    </Text>
                  </View>
                  <Text class="text-[11.5px] font-medium text-foreground">
                    {props.routeTarget() === "cloud" ? "✓ Active" : "Use"}
                  </Text>
                </View>
              </View>

              <View
                role="button"
                class="px-2 py-1 flex-row items-center justify-between"
                onPress={() => showMoreModels.update((v) => !v)}
              >
                <Text class="text-[11.5px] font-medium text-muted-foreground">
                  {props.t().moreModels}
                </Text>
                <Text class="text-[10px] text-muted-foreground">
                  {showMoreModels() ? "▲" : "▼"}
                </Text>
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

          {/* TAB 3: INTEGRATIONS (Apple System Settings inset-grouped connectors with progressive disclosure) */}
          <If when={props.activeTab() === "integrations"}>
            <View class="flex-col gap-4">
              <View>
                <Text class="text-[15px] font-medium text-foreground">
                  {zh() ? "连接与扩展" : "Integrations"}
                </Text>
                <Text class="text-[12px] text-muted-foreground mt-0.5">
                  {zh()
                    ? "连接浏览器、MCP 工具、本地网关与云端模型服务。"
                    : "Connect your browser, MCP tools, local gateway, and cloud APIs."}
                </Text>
              </View>

              <View class="rounded-[14px] bg-card border border-border overflow-hidden">
                {/* 1. Local Chrome DevTools MCP */}
                <If when={props.desktop}>
                  <View class="border-b border-border">
                    <View class="px-4 py-3 flex-row items-center justify-between gap-3">
                      <View
                        role="button"
                        class="flex-row items-center gap-3 flex-1 min-w-0"
                        onPress={() =>
                          expandedConnector.set(expandedConnector() === "chrome" ? null : "chrome")
                        }
                      >
                        <View class="w-8 h-8 rounded-[8px] bg-secondary border border-border items-center justify-center">
                          <Icon
                            name="cpu"
                            size={15}
                            tone={props.chromeMcpConn() ? "accent" : "foreground"}
                          />
                        </View>
                        <View class="flex-1 min-w-0">
                          <Text class="text-[13px] font-medium text-foreground">
                            {zh() ? "Google Chrome" : "Google Chrome"}
                          </Text>
                          <Text class="text-[11.5px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                            {props.chromeMcpConn()
                              ? zh()
                                ? `已连接 · ${props.chromeMcpConn()?.tools.length ?? 0} 个浏览器工具`
                                : `Connected · ${props.chromeMcpConn()?.tools.length ?? 0} browser tools`
                              : zh()
                                ? "通过本地已打开的 Chrome 真实搜索与读网页"
                                : "Search and read pages via your open Chrome"}
                          </Text>
                        </View>
                      </View>
                      <Switch
                        checked={Boolean(props.chromeMcpConn())}
                        onChange={() => props.onToggleChromeMcp()}
                        accessibilityLabel="Google Chrome MCP"
                        trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                        thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
                      />
                    </View>
                    <If when={expandedConnector() === "chrome"}>
                      <View class="px-4 pb-3 pt-2 bg-secondary/50 border-t border-border flex-row items-center justify-between gap-2">
                        <Text class="text-[11px] text-muted-foreground flex-1">
                          {zh()
                            ? "需在 Chrome 地址栏打开远程调试开关"
                            : "Enable remote debugging in Chrome"}
                        </Text>
                        <View
                          role="button"
                          class="px-2.5 py-1 rounded-[8px] bg-card border border-border hover:bg-muted/80"
                          onPress={() => {
                            void Clipboard.writeText("chrome://inspect/#remote-debugging").then(() =>
                              props.onNotice(
                                zh()
                                  ? "已复制 chrome://inspect/#remote-debugging"
                                  : "Copied chrome://inspect/#remote-debugging",
                              ),
                            );
                          }}
                        >
                          <Text class="text-[11px] text-foreground">
                            {zh() ? "复制开启地址" : "Copy URL"}
                          </Text>
                        </View>
                      </View>
                    </If>
                  </View>

                  {/* 2. Local AI Gateway (:11435) */}
                  <View class="border-b border-border">
                    <View class="px-4 py-3 flex-row items-center justify-between gap-3">
                      <View
                        role="button"
                        class="flex-row items-center gap-3 flex-1 min-w-0"
                        onPress={() =>
                          expandedConnector.set(
                            expandedConnector() === "gateway" ? null : "gateway",
                          )
                        }
                      >
                        <View class="w-8 h-8 rounded-[8px] bg-secondary border border-border items-center justify-center">
                          <Icon
                            name="terminal"
                            size={15}
                            tone={props.gatewayRunning() ? "accent" : "foreground"}
                          />
                        </View>
                        <View class="flex-1 min-w-0">
                          <Text class="text-[13px] font-medium text-foreground">
                            {zh() ? "本地 OpenAI 网关" : "Local AI Gateway"}
                          </Text>
                          <Text class="text-[11.5px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                            {props.gatewayRunning()
                              ? `${DEFAULT_GATEWAY_URL}`
                              : zh()
                                ? "供 Cursor、VS Code、Zed 共享本地/云端路由"
                                : "Share local routing with Cursor, VS Code, or Zed"}
                          </Text>
                        </View>
                      </View>
                      <Switch
                        checked={props.gatewayRunning()}
                        onChange={() => props.onToggleGateway()}
                        accessibilityLabel="Local AI Gateway"
                        trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                        thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
                      />
                    </View>
                    <If when={expandedConnector() === "gateway"}>
                      <View class="px-4 pb-3 pt-2 bg-secondary/50 border-t border-border flex-row items-center justify-between gap-2">
                        <Text class="text-[11px] text-muted-foreground flex-1">
                          {DEFAULT_GATEWAY_URL}
                        </Text>
                        <View
                          role="button"
                          class="px-2.5 py-1 rounded-[8px] bg-card border border-border hover:bg-muted/80"
                          onPress={() => {
                            void Clipboard.writeText(DEFAULT_GATEWAY_URL).then(() =>
                              props.onNotice(`Copied ${DEFAULT_GATEWAY_URL}`),
                            );
                          }}
                        >
                          <Text class="text-[11px] text-foreground">{props.t().copy}</Text>
                        </View>
                      </View>
                    </If>
                  </View>
                </If>

                {/* 3. Custom MCP Server (Streamable HTTP) */}
                <View class="border-b border-border">
                  <View
                    role="button"
                    class="px-4 py-3 flex-row items-center justify-between gap-3 hover:bg-muted/40 transition-colors"
                    onPress={() =>
                      expandedConnector.set(expandedConnector() === "mcp" ? null : "mcp")
                    }
                  >
                    <View class="flex-row items-center gap-3 flex-1 min-w-0">
                      <View class="w-8 h-8 rounded-[8px] bg-secondary border border-border items-center justify-center">
                        <Icon
                          name="plug"
                          size={15}
                          tone={props.mcpConn() ? "accent" : "foreground"}
                        />
                      </View>
                      <View class="flex-1 min-w-0">
                        <Text class="text-[13px] font-medium text-foreground">
                          {zh() ? "MCP 服务器" : "MCP Server"}
                        </Text>
                        <Text class="text-[11.5px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                          {props.mcpConn()
                            ? `${props.mcpConn()?.serverName} · ${props.mcpConn()?.tools.length} tools`
                            : zh()
                              ? "连接任意 Streamable HTTP MCP 扩展"
                              : "Connect any Streamable HTTP MCP endpoint"}
                        </Text>
                      </View>
                    </View>
                    <Text class="text-[11.5px] text-muted-foreground">
                      {expandedConnector() === "mcp"
                        ? zh()
                          ? "收起"
                          : "Close"
                        : zh()
                          ? "配置"
                          : "Configure"}
                    </Text>
                  </View>
                  <If when={expandedConnector() === "mcp"}>
                    <View class="px-4 pb-3.5 pt-2.5 bg-secondary/50 border-t border-border flex-row gap-2">
                      <Input
                        class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-border text-[12px] text-foreground"
                        placeholder="http://127.0.0.1:3001/mcp"
                        value={props.mcpUrl()}
                        onChange={(e) => props.onMcpUrlChange(e.value)}
                      />
                      <View
                        role="button"
                        class="px-3 py-1.5 rounded-[8px] bg-primary justify-center active:scale-[0.96]"
                        onPress={props.onConnectMcp}
                      >
                        <Text class="text-[11.5px] font-medium text-primary-foreground">
                          {props.t().connect}
                        </Text>
                      </View>
                    </View>
                  </If>
                </View>

                {/* 4. Cloud API Provider (Keychain encrypted) */}
                <View>
                  <View
                    role="button"
                    class="px-4 py-3 flex-row items-center justify-between gap-3 hover:bg-muted/40 transition-colors"
                    onPress={() =>
                      expandedConnector.set(expandedConnector() === "cloud" ? null : "cloud")
                    }
                  >
                    <View class="flex-row items-center gap-3 flex-1 min-w-0">
                      <View class="w-8 h-8 rounded-[8px] bg-secondary border border-border items-center justify-center">
                        <Icon
                          name="sparkles"
                          size={15}
                          tone={props.cloudConfig().apiKey ? "accent" : "foreground"}
                        />
                      </View>
                      <View class="flex-1 min-w-0">
                        <Text class="text-[13px] font-medium text-foreground">
                          {zh() ? "云端模型 API" : "Cloud Model API"}
                        </Text>
                        <Text class="text-[11.5px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                          {props.cloudConfig().apiKey
                            ? `${props.cloudConfig().model} · Keychain`
                            : zh()
                              ? "可选 OpenAI 兼容接口（密钥存于系统 Keychain）"
                              : "Optional OpenAI-compatible API (stored in Keychain)"}
                        </Text>
                      </View>
                    </View>
                    <Text class="text-[11.5px] text-muted-foreground">
                      {expandedConnector() === "cloud"
                        ? zh()
                          ? "收起"
                          : "Close"
                        : zh()
                          ? "配置"
                          : "Configure"}
                    </Text>
                  </View>
                  <If when={expandedConnector() === "cloud"}>
                    <View class="px-4 pb-3.5 pt-2.5 bg-secondary/50 border-t border-border flex-col gap-2">
                      <View>
                        <Text class="text-[11px] text-muted-foreground mb-1">
                          {props.t().cloudBaseUrl}
                        </Text>
                        <Input
                          class="w-full px-3 py-1.5 rounded-[8px] bg-background border border-border text-[12px] text-foreground"
                          value={props.cloudConfig().baseUrl}
                          onChange={(e) => props.onCloudConfigChange({ baseUrl: e.value })}
                        />
                      </View>
                      <View>
                        <Text class="text-[11px] text-muted-foreground mb-1">
                          {props.t().cloudModel}
                        </Text>
                        <Input
                          class="w-full px-3 py-1.5 rounded-[8px] bg-background border border-border text-[12px] text-foreground"
                          value={props.cloudConfig().model}
                          onChange={(e) => props.onCloudConfigChange({ model: e.value })}
                        />
                      </View>
                      <View>
                        <Text class="text-[11px] text-muted-foreground mb-1">
                          {props.t().cloudApiKey}
                        </Text>
                        <Input
                          class="w-full px-3 py-1.5 rounded-[8px] bg-background border border-border text-[12px] text-foreground"
                          placeholder="sk-..."
                          masked
                          value={props.cloudConfig().apiKey}
                          onChange={(e) => props.onCloudConfigChange({ apiKey: e.value })}
                        />
                      </View>
                    </View>
                  </If>
                </View>
              </View>
            </View>
          </If>

          {/* TAB 4: ADVANCED */}
          <If when={props.activeTab() === "advanced"}>
            <View class="flex-col gap-4">
              <Text class="text-[15px] font-semibold text-foreground">
                {zh() ? "高级调优" : "Advanced"}
              </Text>

              <View class="rounded-xl bg-card border border-border">
                <If when={props.isMac}>
                  <FormRow
                    label={zh() ? "推理后端" : "Inference Backend"}
                    value={props.engineBackend()}
                    active={props.engineBackend() === "mlx"}
                    onPress={props.onToggleBackend}
                  />
                </If>
                <FormRow
                  label={zh() ? "上下文与 KV 量化" : "Context & KV Quant"}
                  desc={zh() ? "默认 32K Q8：上下文翻倍且几乎无损" : "Default 32K Q8: 2× context with near-zero loss"}
                  value={CTX_LABELS[props.contextMode()]}
                  active={props.contextMode() !== "16k"}
                  onPress={props.onCycleContextMode}
                />
                <FormRow
                  label={zh() ? "投机解码策略" : "Speculative Decode"}
                  desc={zh() ? "默认 N-gram：零额外显存，代码与改写提速 2–3×" : "Default N-gram: 0 extra RAM, 2–3× faster edits & code"}
                  value={SPEC_LABELS[props.specMode()]}
                  active
                  onPress={props.onCycleSpecMode}
                />
                <SwitchRow
                  label={zh() ? "MoE 专家 CPU 分流" : "MoE CPU Offload (--cpu-moe)"}
                  desc={zh() ? "仅在运行稀疏 MoE 模型时自动生效，防止爆显存" : "Auto-applies to Sparse MoE models only to prevent swap"}
                  checked={props.cpuMoeOffload()}
                  onToggle={props.onToggleCpuMoe}
                />
                <SwitchRow
                  label={zh() ? "智能路由 (Auto-Route)" : "Auto-Route"}
                  checked={props.autoRoute()}
                  onToggle={props.onToggleAutoRoute}
                />
                <SwitchRow
                  label={zh() ? "本地文件 RAG" : "Local RAG"}
                  checked={props.localRag()}
                  onToggle={props.onToggleLocalRag}
                />
                <SwitchRow
                  label={zh() ? "本地工具调用" : "Local Tools"}
                  checked={props.toolsEnabled()}
                  onToggle={props.onToggleTools}
                />
                <FormRow
                  label={zh() ? "工具执行权限策略" : "Tool Permission Policy"}
                  desc={
                    zh()
                      ? "询问：写文件/命令弹窗审批 · 只读：禁止写入 · 自动：工作区内免确认"
                      : "Ask: confirm writes/shell · Read-Only: block mutations · Auto: hands-free"
                  }
                  value={
                    props.permissionMode() === "ask"
                      ? zh()
                        ? "弹窗审批"
                        : "Ask"
                      : props.permissionMode() === "readonly"
                        ? zh()
                          ? "仅只读"
                          : "Read-Only"
                        : zh()
                          ? "自动放行"
                          : "Auto"
                  }
                  active={props.permissionMode() !== "readonly"}
                  last
                  onPress={props.onCyclePermissionMode}
                />
              </View>

              <Text class="text-[11.5px] font-medium text-muted-foreground px-1">
                {zh() ? "按需特化模式（会限速或限制格式，默认关闭）" : "On-Demand Modes (specialized tradeoffs, OFF by default)"}
              </Text>
              <View class="rounded-xl bg-card border border-border">
                <SwitchRow
                  label={zh() ? "电池静音模式 (Eco)" : "Eco Battery Mode"}
                  desc={zh() ? "降低批处理规模以省电降噪，会略微减慢长文本预填充" : "Reduces batch size for cooler battery use (slower long prefill)"}
                  checked={props.ecoMode()}
                  onToggle={props.onToggleEcoMode}
                />
                <SwitchRow
                  label={zh() ? "严格 JSON 输出 (GBNF)" : "Strict JSON (GBNF)"}
                  desc={zh() ? "强制模型每条回复仅输出合法 JSON，仅做结构化提取时开启" : "Constrains every reply to valid JSON for structured extraction"}
                  checked={props.strictJson()}
                  last
                  onToggle={props.onToggleStrictJson}
                />
              </View>

              <View class="flex-row gap-2">
                <View
                  role="button"
                  class="flex-1 py-2 rounded-xl bg-card border border-border items-center"
                  onPress={props.onSaveKvSlot}
                >
                  <Text class="text-[11.5px] font-medium text-foreground">{props.t().saveKv}</Text>
                </View>
                <View
                  role="button"
                  class="flex-1 py-2 rounded-xl bg-card border border-border items-center"
                  onPress={props.onRestoreKvSlot}
                >
                  <Text class="text-[11.5px] font-medium text-foreground">{props.t().loadKv}</Text>
                </View>
              </View>

              <View class="rounded-xl bg-card border border-border p-4">
                <Text class="text-[11px] text-muted-foreground mb-1.5">
                  {props.t().localServerUrl}
                </Text>
                <Input
                  class="w-full px-3 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
                  value={props.baseUrl()}
                  onChange={(e) => props.onBaseUrlChange(e.value)}
                />
              </View>
            </View>
          </If>
        </Scroll>
      </View>
    </View>
  );
}
