import {
  cleanup,
  computed,
  effect,
  keyboardFrame,
  keymap,
  safeArea,
  Scroll,
  signal,
  Text,
  View,
  type InputRef,
} from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey } from "../i18n";
import { hapticSelection } from "../mobile-haptics";
import {
  getRunningBuildLabel,
  otaProgressPct,
  otaReadyInfo,
  otaState,
} from "../ota-updater";
import { isWebPlatform } from "../platform";
import { Icon, type IconName } from "./Icon";
import { AdvancedTab } from "./settings/AdvancedTab";
import { ConnectorsTab } from "./settings/ConnectorsTab";
import { GeneralTab } from "./settings/GeneralTab";
import { MemoryTab } from "./settings/MemoryTab";
import { ModelsTab } from "./settings/ModelsTab";
import { NetworkTab } from "./settings/NetworkTab";
import { PrivacyTab } from "./settings/PrivacyTab";
import type { SettingsModalProps, SettingsTab } from "./settings/shared";

export type { SettingsModalProps, SettingsTab } from "./settings/shared";

interface NavItemDef {
  id: SettingsTab;
  icon: IconName;
  labelKey: I18nKey;
  group: "workbench" | "system";
}

const NAV_ITEMS: NavItemDef[] = [
  { id: "general", icon: "settings", labelKey: "settings.tabGeneral", group: "workbench" },
  { id: "memory", icon: "sparkles", labelKey: "settings.tabAssistant", group: "workbench" },
  { id: "models", icon: "cpu", labelKey: "settings.tabModels", group: "workbench" },
  { id: "integrations", icon: "plug", labelKey: "settings.tabIntegrations", group: "workbench" },
  { id: "privacy", icon: "shield", labelKey: "settings.tabPrivacy", group: "system" },
  { id: "network", icon: "share", labelKey: "settings.tabNetwork", group: "system" },
  { id: "advanced", icon: "sliders", labelKey: "settings.tabRuntime", group: "system" },
];

const WORKBENCH_NAV = NAV_ITEMS.filter((n) => n.group === "workbench");
const SYSTEM_NAV = NAV_ITEMS.filter((n) => n.group === "system");
const WEB_ALLOWED_TABS = new Set<SettingsTab>(["general", "memory", "models", "network"]);
const WEB_WORKBENCH_NAV = WORKBENCH_NAV.filter((n) => WEB_ALLOWED_TABS.has(n.id));
const WEB_SYSTEM_NAV = SYSTEM_NAV.filter((n) => WEB_ALLOWED_TABS.has(n.id));
const MOBILE_PRIMARY_NAV: NavItemDef[] = [
  { id: "models", icon: "cpu", labelKey: "settings.tabModels", group: "workbench" },
];
const MOBILE_PREFS_NAV: NavItemDef[] = [
  { id: "general", icon: "settings", labelKey: "settings.tabGeneral", group: "workbench" },
  { id: "memory", icon: "sparkles", labelKey: "settings.tabAssistant", group: "workbench" },
  { id: "privacy", icon: "shield", labelKey: "settings.tabPrivacy", group: "system" },
];

interface SettingsSearchEntry {
  tab: SettingsTab;
  modelsSubTab?: "local" | "cloud";
  titleEn: string;
  titleZh: string;
  keywords: string;
}

const SETTINGS_SEARCH_INDEX: SettingsSearchEntry[] = [
  { tab: "general", titleEn: "Language & Theme", titleZh: "语言与外观主题", keywords: "language theme dark light appearance 中文 english" },
  { tab: "general", titleEn: "Auto-Start & Menu Bar", titleZh: "自动启动与菜单栏常驻", keywords: "autostart wake tray menu bar background" },
  { tab: "general", titleEn: "Idle Auto-Unload", titleZh: "空闲自动卸载模型", keywords: "idle unload ram memory sleep" },
  { tab: "general", titleEn: "Queue / Steer While Generating", titleZh: "生成中发送行为（排队/打断）", keywords: "queue steer midstream generating" },
  { tab: "general", titleEn: "Keyboard Shortcuts", titleZh: "快捷键一览", keywords: "shortcut hotkey keymap cmd ctrl" },
  { tab: "memory", titleEn: "Agent Presets & System Prompt", titleZh: "角色预设与系统提示词", keywords: "persona preset system prompt behavior" },
  { tab: "memory", titleEn: "Long-Term Memory", titleZh: "跨对话长期记忆", keywords: "memory remember context preference" },
  { tab: "memory", titleEn: "Custom Slash Skills (/skills)", titleZh: "自定义斜杠指令 (/skills)", keywords: "slash command skill prompt template" },
  { tab: "memory", titleEn: "Local RAG Document Retrieval", titleZh: "本地 RAG 文档检索", keywords: "rag document embedding retrieval" },
  { tab: "models", modelsSubTab: "local", titleEn: "Auto-Route & Local GGUF Models", titleZh: "智能路由与本地 GGUF 模型", keywords: "autoroute local gguf download qwen llama mlx huggingface import" },
  { tab: "models", modelsSubTab: "cloud", titleEn: "Official CLI Backends (Claude / Codex / Gemini)", titleZh: "官方 CLI 订阅后端 (Claude / Codex / Gemini)", keywords: "cli claude codex gemini subscription oauth subprocess" },
  { tab: "models", modelsSubTab: "cloud", titleEn: "Cloud APIs, OpenRouter OAuth & Failover Chain", titleZh: "云端 API、OpenRouter 登录与容灾优先级链", keywords: "cloud api key openrouter oauth deepseek openai claude glm kimi grok magpie ollama lmstudio litellm failover priority" },
  { tab: "integrations", titleEn: "Chrome, Gmail, GitHub & Context7 Connectors", titleZh: "Chrome、Gmail、GitHub 与文档连接器", keywords: "chrome gmail github context7 browser mcp connector" },
  { tab: "integrations", titleEn: "Web Search API (Tavily / Brave)", titleZh: "联网搜索 API (Tavily / Brave)", keywords: "web search tavily brave grounding" },
  { tab: "integrations", titleEn: "Custom MCP Servers (mcp.json)", titleZh: "自定义 MCP 服务器 (mcp.json)", keywords: "mcp server stdio http json" },
  { tab: "privacy", titleEn: "Agent Permission Policy (Ask / Read-Only / Auto)", titleZh: "Agent 执行权限策略与本地工具", keywords: "permission ask readonly auto hitl sandbox seatbelt tools" },
  { tab: "privacy", titleEn: "macOS System Permissions (Chrome / Files / Automation)", titleZh: "macOS 系统权限诊断（Chrome / 文件 / 自动化）", keywords: "macos tcc full disk access chrome files automation privacy" },
  { tab: "network", titleEn: "Local AI Gateway (OpenAI & Anthropic /v1/messages)", titleZh: "本地 AI 网关与 Claude Code 复用", keywords: "gateway 11435 anthropic claude code token bearer" },
  { tab: "network", titleEn: "5G Remote Relay, QR Pairing & Multi-Desktop", titleZh: "5G 远程中继、扫码配对与多电脑切换", keywords: "mobile pair qr 5g relay cloudflare remote screen desktop lan caffeinate" },
  { tab: "advanced", titleEn: "Runtime Dependencies (llama-server / ffmpeg / whisper)", titleZh: "运行时依赖安装 (llama-server / ffmpeg / whisper)", keywords: "runtime dependency install llama-server ffmpeg whisper voice" },
  { tab: "advanced", titleEn: "Inference Backend, Context Window & Speculative Decode", titleZh: "推理后端 (llama.cpp / MLX)、上下文与投机解码", keywords: "backend mlx llama context kv quant 32k 64k speculative mtp draft moe wired limit" },
  { tab: "advanced", titleEn: "Eco Mode, Strict JSON & KV Snapshots", titleZh: "省电模式、严格 JSON 与 KV 快照", keywords: "eco battery strict json gbnf kv slot endpoint url" },
  { tab: "advanced", titleEn: "Local Storage, Cache Cleanup & Thread Backups", titleZh: "本地存储、缓存清理与会话备份恢复", keywords: "storage cache cleanup disk kv slots voice spills part downloads backup import prune credentials keychain space" },
];

export function EngineDrawer(props: SettingsModalProps) {
  const localSearchQuery = signal("");
  const searchQuery = () =>
    props.settingsSearchQuery ? props.settingsSearchQuery() : localSearchQuery();
  const setSearchQuery = (val: string) => {
    if (props.onSetSettingsSearchQuery) props.onSetSettingsSearchQuery(val);
    else localSearchQuery.set(val);
  };
  let searchInputRef: InputRef | null = null;
  const zh = () => props.locale() === "zh";
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const isWeb = isWebPlatform();
  const searchHits = computed(() => {
    const q = searchQuery().trim().toLowerCase();
    if (!q) return [] as SettingsSearchEntry[];
    return SETTINGS_SEARCH_INDEX.filter(
      (item) =>
        (!isWeb || WEB_ALLOWED_TABS.has(item.tab)) &&
        (item.titleEn.toLowerCase().includes(q) ||
          item.titleZh.toLowerCase().includes(q) ||
          item.keywords.includes(q)),
    ).slice(0, 6);
  });

  const connectedConnectorsCount = computed(() => {
    let n = 0;
    if (props.chromeMcpConn()) n++;
    if (props.gmailSession?.()) n++;
    if (props.mcpConn()) n++;
    const regConns = props.mcpRegistryConns?.() ?? [];
    n += regConns.filter((c) => c.status === "connected").length;
    return n;
  });

  const activeMemoriesCount = computed(() => props.memories().filter((m) => m.enabled).length);

  const selectedHitIdx = signal(0);
  const localMobileDetailOpen = signal(false);
  const mobileDetailOpen = () =>
    props.mobileDetailOpen ? props.mobileDetailOpen() : localMobileDetailOpen();
  const setMobileDetailOpen = (v: boolean) => {
    if (props.onSetMobileDetailOpen) props.onSetMobileDetailOpen(v);
    else localMobileDetailOpen.set(v);
  };

  const mobileRowSummary = (id: SettingsTab): string => {
    if (id === "network") {
      const dev = props.remoteDesktop?.();
      if (dev && props.remoteConnected?.()) return dev.name;
      if (dev) return `${dev.name} · ${L("settings.mobileSummaryNotConnected")}`;
      return L("settings.mobileSummaryNotConnected");
    }
    if (id === "models") {
      return props.cloudConfig().model || "Stoa";
    }
    if (id === "general") {
      const theme =
        props.themePref() === "dark"
          ? L("common.themeDark")
          : props.themePref() === "light"
            ? L("common.themeLight")
            : L("common.themeAuto");
      return `${theme} · ${props.locale() === "zh" ? "中文" : "EN"}`;
    }
    if (id === "memory") {
      return String(activeMemoriesCount());
    }
    return "";
  };

  const activeNavTitle = (): string => {
    const found = NAV_ITEMS.find((n) => n.id === props.activeTab());
    return found ? L(found.labelKey) : props.t().settingsLabel;
  };

  effect(() => {
    const offFind = keymap.bind(
      "mod+f",
      () => {
        searchInputRef?.focus();
      },
      { when: "always", overFocused: true },
    );
    const hasQuery = searchQuery().trim().length > 0;
    const offDown = hasQuery
      ? keymap.bind(
          "down",
          () => {
            const hits = searchHits();
            if (hits.length > 0) {
              selectedHitIdx.set((selectedHitIdx() + 1) % hits.length);
            }
          },
          { when: "always", overFocused: true },
        )
      : null;
    const offUp = hasQuery
      ? keymap.bind(
          "up",
          () => {
            const hits = searchHits();
            if (hits.length > 0) {
              selectedHitIdx.set((selectedHitIdx() - 1 + hits.length) % hits.length);
            }
          },
          { when: "always", overFocused: true },
        )
      : null;
    cleanup(() => {
      offFind();
      offDown?.();
      offUp?.();
    });
  });

  const renderNavRow = (item: () => NavItemDef) => {
    const selected = () => props.activeTab() === item().id;
    const badge = () => {
      if (item().id === "models" && props.runningModelId()) return "dot-green";
      if (item().id === "network" && (props.gatewayRunning() || props.remoteConnected?.())) {
        return "dot-green";
      }
      if (item().id === "integrations" && connectedConnectorsCount() > 0) {
        return String(connectedConnectorsCount());
      }
      if (item().id === "memory" && activeMemoriesCount() > 0) {
        return String(activeMemoriesCount());
      }
      return "";
    };
    return (
      <View
        role="button"
        class={`px-2.5 h-8 rounded-lg flex-row items-center justify-between gap-2 transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
          selected() ? "bg-sidebar-accent shadow-xs" : "hover:bg-sidebar-accent/60"
        }`}
        onPress={() => {
          setSearchQuery("");
          props.onSelectTab(item().id);
        }}
      >
        <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
          <Icon
            name={item().icon}
            size={14}
            tone={selected() ? "foreground" : "muted"}
          />
          <Text
            class={`text-sm ${
              selected() ? "font-medium text-sidebar-foreground" : "text-sidebar-foreground/80"
            }`}
            style={{ numberOfLines: 1 }}
          >
            {L(item().labelKey)}
          </Text>
        </View>
        <If when={badge() === "dot-green"}>
          <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
        </If>
        <If when={Boolean(badge()) && badge() !== "dot-green"}>
          <Text class="text-xs font-medium text-muted-foreground">{badge()}</Text>
        </If>
      </View>
    );
  };

  return (
    /* Full-Window Settings View on Desktop/Modal, or Inline Flex Tab on Mobile Tab 3 */
    <View
      class={props.embedded ? "flex-1 bg-background flex-col" : "absolute inset-0 bg-background flex-col"}
      style={props.embedded ? undefined : { zIndex: 60 }}
    >
      <If
        when={props.desktop || isWeb}
        else={
          /* Mobile Native Master-Detail Settings (iOS / Material 3 Inset Grouped List -> Push Detail) */
          <View
            class="flex-1 flex-col bg-background"
            style={
              props.embedded
                ? undefined
                : { paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom) }
            }
          >
            <View
              class="bg-background border-b border-border/50 px-4 pb-3"
              style={{ paddingTop: Math.max(safeArea().top, 14) }}
            >
              <If
                when={mobileDetailOpen() || !props.embedded}
                else={
                  <View class="h-10 flex-row items-center justify-between">
                    <Text class="text-xl font-semibold text-foreground tracking-tight">
                      {props.t().settingsLabel}
                    </Text>
                  </View>
                }
              >
                <View class="h-11 flex-row items-center justify-between">
                  <View
                    role="button"
                    class="h-11 flex-row items-center gap-1 px-2 -ml-2 rounded-xl active:bg-muted/70 active:scale-95"
                    onPress={() => {
                      hapticSelection();
                      if (mobileDetailOpen()) {
                        setMobileDetailOpen(false);
                      } else {
                        props.onClose();
                      }
                    }}
                  >
                    <Icon name="chevron-left" size={18} tone="foreground" />
                    <Text class="text-sm font-medium text-foreground">
                      {mobileDetailOpen() ? props.t().settingsLabel : L("settings.backToChat")}
                    </Text>
                  </View>
                  <Text class="text-base font-semibold text-foreground tracking-tight">
                    {mobileDetailOpen() ? activeNavTitle() : props.t().settingsLabel}
                  </Text>
                  <View class="w-16" />
                </View>
              </If>
            </View>

            <If
              when={mobileDetailOpen()}
              else={
                <Scroll class="flex-1 bg-background" contentClass="p-4 pb-8 flex-col gap-5">
                  {/* Group 1: Cloud Models */}
                  <View class="flex-col gap-1.5">
                    <Text class="px-2 text-xs font-medium text-muted-foreground">
                      {L("settings.groupWorkbench")}
                    </Text>
                    <View class="rounded-3xl bg-card border border-border/60 overflow-hidden">
                      <Each of={MOBILE_PRIMARY_NAV} key={(item) => item.id}>
                        {(item, idx) => (
                          <View
                            role="button"
                            class={`px-4 min-h-14 py-2.5 flex-row items-center justify-between gap-3 active:bg-muted/70 ${
                              idx() < MOBILE_PRIMARY_NAV.length - 1 ? "border-b border-border/50" : ""
                            }`}
                            onPress={() => {
                              hapticSelection();
                              props.onSelectTab(item().id);
                              setMobileDetailOpen(true);
                            }}
                          >
                            <View class="flex-row items-center gap-3 flex-1 min-w-0">
                              <View class="w-7 h-7 rounded-lg bg-secondary/80 items-center justify-center">
                                <Icon name={item().icon} size={15} tone="foreground" />
                              </View>
                              <Text class="text-sm font-medium text-foreground">
                                {L(item().labelKey)}
                              </Text>
                            </View>
                            <View class="flex-row items-center gap-1.5 shrink-0">
                              <If when={item().id === "network" && Boolean(props.remoteConnected?.())}>
                                <View class="w-2 h-2 rounded-full bg-emerald-500" />
                              </If>
                              <Text
                                class="text-xs text-muted-foreground max-w-32"
                                style={{ numberOfLines: 1 }}
                              >
                                {mobileRowSummary(item().id)}
                              </Text>
                              <Icon name="chevron-right" size={14} tone="muted" />
                            </View>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>

                  {/* Group 2: Preferences, Memory & Privacy */}
                  <View class="flex-col gap-1.5">
                    <Text class="px-2 text-xs font-medium text-muted-foreground">
                      {L("settings.groupSystem")}
                    </Text>
                    <View class="rounded-3xl bg-card border border-border/60 overflow-hidden">
                      <Each of={MOBILE_PREFS_NAV} key={(item) => item.id}>
                        {(item, idx) => (
                          <View
                            role="button"
                            class={`px-4 min-h-14 py-2.5 flex-row items-center justify-between gap-3 active:bg-muted/70 ${
                              idx() < MOBILE_PREFS_NAV.length - 1 ? "border-b border-border/50" : ""
                            }`}
                            onPress={() => {
                              hapticSelection();
                              props.onSelectTab(item().id);
                              setMobileDetailOpen(true);
                            }}
                          >
                            <View class="flex-row items-center gap-3 flex-1 min-w-0">
                              <View class="w-7 h-7 rounded-lg bg-secondary/80 items-center justify-center">
                                <Icon name={item().icon} size={15} tone="foreground" />
                              </View>
                              <Text class="text-sm font-medium text-foreground">
                                {L(item().labelKey)}
                              </Text>
                            </View>
                            <View class="flex-row items-center gap-1.5 shrink-0">
                              <Text
                                class="text-xs text-muted-foreground max-w-32"
                                style={{ numberOfLines: 1 }}
                              >
                                {mobileRowSummary(item().id)}
                              </Text>
                              <Icon name="chevron-right" size={14} tone="muted" />
                            </View>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>

                  {/* Mobile OTA Hot-Update Card */}
                  <View class="rounded-3xl bg-card border border-border/60 overflow-hidden">
                    <View
                      role="button"
                      class="px-4 min-h-14 py-2.5 flex-row items-center justify-between gap-3 active:bg-muted/70"
                      onPress={() => {
                        hapticSelection();
                        props.onCheckUpdates();
                      }}
                    >
                      <View class="flex-row items-center gap-3 flex-1 min-w-0">
                        <View class="w-7 h-7 rounded-lg bg-accent/15 items-center justify-center">
                          <Icon name="sparkles" size={15} tone="accent" />
                        </View>
                        <View class="flex-1 min-w-0">
                          <Text class="text-sm font-medium text-foreground">
                            {otaState() === "ready" && otaReadyInfo()
                              ? L("ota.readyPill", { build: otaReadyInfo()!.build })
                              : otaState() === "downloading"
                                ? L("ota.downloadingPct", { pct: otaProgressPct() })
                                : L("settings.checkUpdates")}
                          </Text>
                          <Text class="text-xs text-muted-foreground mt-0.5">
                            Stoa {getRunningBuildLabel()}
                          </Text>
                        </View>
                      </View>
                      <Icon name="chevron-right" size={14} tone="muted" />
                    </View>
                  </View>
                </Scroll>
              }
            >
              <Scroll class="flex-1 bg-background" contentClass="p-4 pb-10">
                <If when={props.activeTab() === "general"}>
                  <GeneralTab {...props} />
                </If>
                <If when={props.activeTab() === "memory"}>
                  <MemoryTab {...props} />
                </If>
                <If when={props.activeTab() === "models"}>
                  <ModelsTab {...props} />
                </If>
                <If when={props.activeTab() === "integrations"}>
                  <ConnectorsTab {...props} />
                </If>
                <If when={props.activeTab() === "privacy"}>
                  <PrivacyTab {...props} />
                </If>
                <If when={props.activeTab() === "network"}>
                  <NetworkTab {...props} />
                </If>
                <If when={props.activeTab() === "advanced"}>
                  <AdvancedTab {...props} />
                </If>
              </Scroll>
            </If>
          </View>
        }
      >
        <View class="flex-1 flex-row min-h-0">
          {/* Left Settings Rail (w-60 matching chat Sidebar for seamless spatial transition) */}
          <View class="w-60 shrink-0 bg-sidebar border-r border-sidebar-border flex-col justify-between">
            <View class="flex-1 flex-col min-h-0">
              {/* macOS Traffic-Light Clearance + Back to Chat */}
              <View class={`px-3 ${props.isMac ? "pt-10" : "pt-3"} pb-2.5 flex-col gap-2.5`}>
                <View
                  role="button"
                  accessibilityLabel={L("settings.backToChat")}
                  class="px-2.5 h-8 rounded-lg hover:bg-sidebar-accent/80 active:scale-95 flex-row items-center justify-between transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
                  onPress={props.onClose}
                >
                  <View class="flex-row items-center gap-2">
                    <Icon name="chevron-left" size={14} tone="foreground" />
                    <Text class="text-sm font-medium text-sidebar-foreground">
                      {L("settings.backToChat")}
                    </Text>
                  </View>
                  <Text class="text-xs text-muted-foreground/65">Esc</Text>
                </View>

                {/* Global Settings Search (⌘F) */}
                <View class="px-2.5 h-8 rounded-lg bg-background/80 border border-border/75 flex-row items-center gap-2">
                  <Icon name="search" size={12} tone="muted" />
                  <Input
                    ref={(el: InputRef) => {
                      searchInputRef = el;
                    }}
                    class="flex-1 text-xs text-foreground bg-transparent border-0 placeholder:text-muted-foreground"
                    placeholder={L("settings.searchPlaceholder")}
                    value={searchQuery()}
                    onChange={(e) => {
                      setSearchQuery(e.value);
                      selectedHitIdx.set(0);
                    }}
                    onSubmit={() => {
                      const hits = searchHits();
                      const target = hits[selectedHitIdx()] ?? hits[0];
                      if (target) {
                        props.onSelectTab(target.tab);
                        if (target.modelsSubTab) props.onSelectModelsSubTab(target.modelsSubTab);
                        setSearchQuery("");
                        selectedHitIdx.set(0);
                      }
                    }}
                  />
                  <If when={Boolean(searchQuery().trim())}>
                    <View
                      role="button"
                      class="px-1"
                      onPress={() => setSearchQuery("")}
                    >
                      <Text class="text-xs text-muted-foreground">×</Text>
                    </View>
                  </If>
                </View>
              </View>

              {/* Search Results OR Grouped Navigation */}
              <Scroll class="flex-1" contentClass="px-2.5 pb-4">
                <If
                  when={Boolean(searchQuery().trim())}
                  else={
                    <View class="flex-col gap-4">
                      <View class="flex-col gap-0.5">
                        <Text class="px-2.5 py-1 text-xs font-medium uppercase tracking-wider text-muted-foreground/70">
                          {L("settings.groupWorkbench")}
                        </Text>
                        <Each of={isWeb ? WEB_WORKBENCH_NAV : WORKBENCH_NAV} key={(item) => item.id}>
                          {(item) => renderNavRow(item)}
                        </Each>
                      </View>
                      <View class="flex-col gap-0.5">
                        <Text class="px-2.5 py-1 text-xs font-medium uppercase tracking-wider text-muted-foreground/70">
                          {L("settings.groupSystem")}
                        </Text>
                        <Each of={isWeb ? WEB_SYSTEM_NAV : SYSTEM_NAV} key={(item) => item.id}>
                          {(item) => renderNavRow(item)}
                        </Each>
                      </View>
                    </View>
                  }
                >
                  <View class="flex-col gap-1">
                    <If
                      when={searchHits().length > 0}
                      else={
                        <Text class="px-2.5 py-4 text-xs text-muted-foreground text-center">
                          {L("palette.noMatches")}
                        </Text>
                      }
                    >
                      <Each of={searchHits()} key={(h) => `${h.tab}:${h.titleEn}`}>
                        {(hit, idx) => (
                          <View
                            role="button"
                            class={`px-2.5 py-2 rounded-lg flex-col gap-0.5 transition-colors ${
                              idx() === selectedHitIdx()
                                ? "bg-sidebar-accent"
                                : "hover:bg-sidebar-accent/80"
                            }`}
                            onPress={() => {
                              props.onSelectTab(hit().tab);
                              if (hit().modelsSubTab) props.onSelectModelsSubTab(hit().modelsSubTab!);
                              setSearchQuery("");
                            }}
                          >
                            <Text class="text-sm font-medium text-foreground">
                              {zh() ? hit().titleZh : hit().titleEn}
                            </Text>
                            <Text class="text-xs text-muted-foreground">
                              {L(
                                NAV_ITEMS.find((n) => n.id === hit().tab)?.labelKey ??
                                  "settings.tabGeneral",
                              )}
                            </Text>
                          </View>
                        )}
                      </Each>
                    </If>
                  </View>
                </If>
              </Scroll>
            </View>

            {/* Quiet Version & OTA Hot-Update Footer */}
            <View class="px-4 py-3 border-t border-sidebar-border/70 flex-row items-center justify-between gap-2">
              <Text class="text-xs text-muted-foreground/75" style={{ numberOfLines: 1 }}>
                Stoa {getRunningBuildLabel()}
              </Text>
              <If when={!isWeb}>
                <View
                  role="button"
                  class={`px-2 py-0.5 rounded-md transition-colors shrink-0 ${
                    otaState() === "ready"
                      ? "bg-accent/15 hover:bg-accent/25"
                      : "hover:bg-sidebar-accent/80"
                  }`}
                  onPress={props.onCheckUpdates}
                >
                  <Text
                    class={`text-xs ${
                      otaState() === "ready"
                        ? "font-semibold text-accent"
                        : "text-muted-foreground"
                    }`}
                  >
                    {otaState() === "ready" && otaReadyInfo()
                      ? L("ota.restartPill", { build: otaReadyInfo()!.build })
                      : otaState() === "downloading"
                        ? L("ota.downloadingPct", { pct: otaProgressPct() })
                        : otaState() === "checking"
                          ? L("ota.checking")
                          : L("settings.checkUpdates")}
                  </Text>
                </View>
              </If>
            </View>
          </View>

          {/* Right Centered Editorial Content Canvas (max-w-2xl matching chat reading measure) */}
          <Scroll class="flex-1 bg-background" contentClass="px-10 py-10">
            <View class="max-w-2xl w-full self-center flex-col">
              <If when={props.activeTab() === "general"}>
                <GeneralTab {...props} />
              </If>
              <If when={props.activeTab() === "memory"}>
                <MemoryTab {...props} />
              </If>
              <If when={props.activeTab() === "models"}>
                <ModelsTab {...props} />
              </If>
              <If when={props.activeTab() === "integrations"}>
                <ConnectorsTab {...props} />
              </If>
              <If when={props.activeTab() === "privacy"}>
                <PrivacyTab {...props} />
              </If>
              <If when={props.activeTab() === "network"}>
                <NetworkTab {...props} />
              </If>
              <If when={props.activeTab() === "advanced"}>
                <AdvancedTab {...props} />
              </If>
            </View>
          </Scroll>
        </View>
      </If>
    </View>
  );
}
