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
import {
  getRunningBuildLabel,
  otaProgressPct,
  otaReadyInfo,
  otaState,
} from "../ota-updater";
import { detectPlatform } from "../platform";
import { PageHeader } from "./PageHeader";
import { friendlyModelName } from "../inference/model-names";
import { Icon, type IconName } from "./Icon";
import {
  GLASS_CHROME_STYLE,
  GLASS_PILL_STYLE,
  desktopShellClass,
  glassActiveRowClass,
  glassCanvasCardClass,
  glassClusterClass,
  titleBarInsets,
} from "./ui/glass";
import { Z_LAYER } from "./ui/layers";
import { AdvancedTab } from "./settings/AdvancedTab";
import { ConnectorsTab } from "./settings/ConnectorsTab";
import { GeneralTab } from "./settings/GeneralTab";
import { MemoryTab } from "./settings/MemoryTab";
import { ModelsTab } from "./settings/ModelsTab";
import { NetworkTab } from "./settings/NetworkTab";
import { PrivacyTab } from "./settings/PrivacyTab";
import { StorageCard } from "./settings/StorageCard";
import { sectionToShow, type SettingsModalProps, type SettingsTab } from "./settings/shared";

export type { SettingsModalProps, SettingsTab } from "./settings/shared";

interface NavItemDef {
  id: SettingsTab;
  icon: IconName;
  labelKey: I18nKey;
  group: "workbench" | "system";
}

const NAV_ITEMS: NavItemDef[] = [
  { id: "general", icon: "settings", labelKey: "settings.tabGeneral", group: "workbench" },
  { id: "models", icon: "cpu", labelKey: "settings.tabModels", group: "workbench" },
  { id: "memory", icon: "sparkles", labelKey: "settings.tabAssistant", group: "workbench" },
  { id: "integrations", icon: "plug", labelKey: "settings.tabIntegrations", group: "workbench" },
  { id: "privacy", icon: "shield", labelKey: "settings.tabPrivacy", group: "system" },
  { id: "network", icon: "share", labelKey: "settings.tabNetwork", group: "system" },
  { id: "advanced", icon: "sliders", labelKey: "settings.tabRuntime", group: "system" },
];

const WORKBENCH_NAV = NAV_ITEMS.filter((n) => n.group === "workbench");
const SYSTEM_NAV = NAV_ITEMS.filter((n) => n.group === "system");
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
  section?: I18nKey;
  /** The only system that has this setting. */
  os?: "macos";
  isDesktopOnly?: boolean;
  /** Checks for updates instead of opening a page. */
  isUpdateCheck?: boolean;
  titleEn: string;
  titleZh: string;
  keywords: string;
}

const SETTINGS_SEARCH_INDEX: SettingsSearchEntry[] = [
  { tab: "general", section: "settings.sectionAppearance", titleEn: "Language & appearance", titleZh: "语言与外观", keywords: "主题 language theme dark light appearance 中文 english" },
  { tab: "general", section: "settings.sectionAppearance", isDesktopOnly: true, titleEn: "Keep running after the window closes", titleZh: "关闭窗口后继续运行", keywords: "菜单栏 tray menu bar background" },
  { tab: "general", section: "settings.sectionBehavior", isDesktopOnly: true, titleEn: "Start the last model automatically", titleZh: "自动启动模型", keywords: "autostart launch wake 启动" },
  { tab: "general", section: "settings.sectionBehavior", isDesktopOnly: true, titleEn: "Free memory when idle", titleZh: "空闲时释放内存", keywords: "卸载 idle unload ram memory sleep" },
  { tab: "general", section: "settings.sectionBehavior", titleEn: "Sending a message while it is working", titleZh: "回复还没结束时又发消息", keywords: "补充 排队 打断 插话 add queue steer interrupt midstream generating" },
  { tab: "general", section: "settings.sectionBehavior", titleEn: "How to show the steps it takes", titleZh: "做事的过程怎么显示", keywords: "过程 步骤 思考 展开 收起 折叠 process steps thinking tools fold open" },
  { tab: "general", section: "shortcuts.title", isDesktopOnly: true, titleEn: "Keyboard shortcuts", titleZh: "快捷键", keywords: "shortcut hotkey keymap cmd ctrl" },
  { tab: "general", section: "settings.sectionBehavior", os: "macos", titleEn: "Read aloud with an online voice", titleZh: "朗读使用在线语音", keywords: "声音 read aloud voice speech tts" },
  { tab: "general", section: "notify.title", titleEn: "Alerts", titleZh: "提醒", keywords: "通知 做完 审批 同意 提问 后台 声音 notification notify done finished approval question background banner badge" },
  { tab: "general", isUpdateCheck: true, titleEn: "Check for updates", titleZh: "检查更新", keywords: "热更新 版本 升级 update upgrade version ota" },
  { tab: "memory", section: "settings.sectionPersona", titleEn: "Style and instructions", titleZh: "回答风格与补充说明", keywords: "rag agent persona preset system prompt behavior" },
  { tab: "memory", section: "memory.title", titleEn: "Memory", titleZh: "长期记忆", keywords: "记忆 memory remember context preference" },
  { tab: "memory", section: "settings.customSkills", titleEn: "Slash commands", titleZh: "斜杠命令", keywords: "技能 指令 slash command skill prompt template" },
  { tab: "memory", section: "advanced.sectionIntelligence", titleEn: "Long documents", titleZh: "长文档按需查找", keywords: "检索 rag document embedding retrieval" },
  { tab: "models", modelsSubTab: "local", titleEn: "Automatic choice and local models", titleZh: "自动选模型、本地模型", keywords: "auto-route autoroute 智能路由 路由 local gguf download qwen llama mlx huggingface import" },
  { tab: "models", modelsSubTab: "cloud", titleEn: "Subscriptions (Claude, Codex, Antigravity)", titleZh: "订阅（Claude、Codex、Antigravity）", keywords: "官方 cli claude codex antigravity agy subscription oauth subprocess" },
  { tab: "models", modelsSubTab: "cloud", titleEn: "Cloud providers and backup order", titleZh: "云端服务商与备用顺序", keywords: "容灾 降级 cloud api key openrouter oauth deepseek openai claude glm kimi grok magpie ollama lmstudio litellm failover priority" },
  { tab: "integrations", section: "connectors.title", titleEn: "Chrome, Gmail, GitHub and Context7", titleZh: "Chrome、Gmail、GitHub 和 Context7", keywords: "连接 chrome gmail github context7 browser mcp connector" },
  { tab: "integrations", section: "searchApi.title", titleEn: "Web search service (Tavily / Brave)", titleZh: "联网搜索服务（Tavily / Brave）", keywords: "api key 密钥 web search tavily brave grounding" },
  { tab: "integrations", section: "mcpRegistry.title", titleEn: "Your own tool services (MCP)", titleZh: "自己的工具服务（MCP）", keywords: "自定义 服务器 custom mcp.json mcp server stdio http json" },
  { tab: "privacy", section: "settings.sectionSafety", titleEn: "Before changing files or running commands", titleZh: "改文件、运行命令之前", keywords: "agent 权限 工具 permission ask readonly auto hitl sandbox seatbelt tools" },
  { tab: "privacy", section: "permissions.title", os: "macos", titleEn: "macOS permissions", titleZh: "macOS 权限", keywords: "系统权限 自动化 macos tcc full disk access chrome files automation privacy" },
  { tab: "network", section: "settings.sectionDevApi", titleEn: "API for other apps", titleZh: "给其他程序用的接口", keywords: "网关 gateway 11435 anthropic claude code token bearer" },
  { tab: "network", section: "settings.sectionMobileSync", titleEn: "Connect a phone", titleZh: "连接手机", keywords: "中继 配对 手机 mobile pair qr 5g relay cloudflare remote screen desktop lan caffeinate" },
  { tab: "advanced", section: "doctor.sectionTitle", isDesktopOnly: true, titleEn: "Environment health check (Doctor)", titleZh: "环境健康诊断 (Doctor)", keywords: "doctor 诊断 健康 检查 排错 权限 端口 模拟器 diagnostics health check" },
  { tab: "advanced", section: "runtime.sectionTitle", titleEn: "Needed programs (llama-server, Bun, ffmpeg, whisper)", titleZh: "需要的程序（llama-server、Bun、ffmpeg、whisper）", keywords: "运行时 依赖 安装 runtime dependency install llama-server bun node ffmpeg whisper voice" },
  { tab: "advanced", section: "advanced.sectionEngine", titleEn: "Engine and conversation length", titleZh: "引擎与对话长度", keywords: "推理 上下文 backend mlx llama context kv quant 32k 64k speculative mtp draft moe wired limit" },
  { tab: "advanced", section: "advanced.proTuningTitle", titleEn: "Rarely used engine options", titleZh: "不常用的引擎选项", keywords: "省电 eco battery strict json gbnf kv slot endpoint url" },
  { tab: "advanced", section: "storage.sectionTitle", titleEn: "Storage, cleanup and backups", titleZh: "存储、清理与备份", keywords: "缓存 storage cache cleanup disk kv slots voice spills part downloads backup import prune credentials keychain space" },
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

  const searchHits = computed(() => {
    const q = searchQuery().trim().toLowerCase();
    if (!q) return [] as SettingsSearchEntry[];
    return SETTINGS_SEARCH_INDEX.filter(
      (item) =>
        (!item.os || (props.desktop && item.os === detectPlatform())) &&
        (!item.isDesktopOnly || props.desktop) &&
        (item.titleEn.toLowerCase().includes(q) ||
          item.titleZh.toLowerCase().includes(q) ||
          item.keywords.includes(q)),
    ).slice(0, 6);
  });

  const openHit = (hit: SettingsSearchEntry) => {
    setSearchQuery("");
    selectedHitIdx.set(0);
    if (hit.isUpdateCheck) {
      props.onCheckUpdates();
      return;
    }
    props.onSelectTab(hit.tab);
    if (hit.modelsSubTab) props.onSelectModelsSubTab(hit.modelsSubTab);
    sectionToShow.set(hit.section ?? null);
  };

  const connectedConnectorsCount = computed(() => {
    let n = 0;
    if (props.chromeMcpConn()) n++;
    if (props.gmailSession?.()) n++;
    const regConns = props.mcpRegistryConns?.() ?? [];
    n += regConns.filter((c) => c.status === "connected").length;
    return n;
  });

  const activeMemoriesCount = computed(() => props.memories().filter((m) => m.enabled).length);

  const selectedHitIdx = signal(0);
  const searchFocused = signal(false);
  const hasSearchQuery = computed(() => searchQuery().trim().length > 0);
  const localMobileDetailOpen = signal(false);
  const mobileDetailOpen = () =>
    props.mobileDetailOpen ? props.mobileDetailOpen() : localMobileDetailOpen();
  const setMobileDetailOpen = (v: boolean) => {
    if (props.onSetMobileDetailOpen) props.onSetMobileDetailOpen(v);
    else localMobileDetailOpen.set(v);
  };

  const paired = () => Boolean(props.remoteDesktop?.());
  const mobileRowSummary = (id: SettingsTab): string => {
    if (id === "models") {
      return friendlyModelName(props.cloudConfig().model) || "Stoa";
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
      return activeMemoriesCount() > 0 ? String(activeMemoriesCount()) : "";
    }
    return "";
  };

  const activeNavTitle = (): string => {
    // A phone runs no engine, so that page only holds storage there
    if (!props.desktop && props.activeTab() === "advanced") return L("settings.tabStorage");
    const found = NAV_ITEMS.find((n) => n.id === props.activeTab());
    return found ? L(found.labelKey) : props.t().settingsLabel;
  };

  effect(() => {
    if (!props.desktop) return;
    const offFind = keymap.bind(
      "mod+f",
      () => {
        searchInputRef?.focus();
      },
      { when: "always", overFocused: true },
    );
    cleanup(offFind);
  });

  effect(() => {
    if (!props.desktop || !searchFocused() || !hasSearchQuery()) return;
    const offDown = keymap.bind(
      "down",
      () => {
        const hits = searchHits();
        if (hits.length > 0) {
          selectedHitIdx.set((selectedHitIdx() + 1) % hits.length);
        }
      },
      { when: "always", overFocused: true },
    );
    const offUp = keymap.bind(
      "up",
      () => {
        const hits = searchHits();
        if (hits.length > 0) {
          selectedHitIdx.set((selectedHitIdx() - 1 + hits.length) % hits.length);
        }
      },
      { when: "always", overFocused: true },
    );
    cleanup(() => {
      offDown();
      offUp();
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
        return activeMemoriesCount() > 0 ? String(activeMemoriesCount()) : "";
      }
      return "";
    };
    return (
      <View
        role="button"
        accessibilityState={{ selected: selected() }}
        class={`px-2.5 h-8 rounded-xl flex-row items-center justify-between gap-2 transition-colors active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
          selected()
            ? glassActiveRowClass(detectPlatform())
            : "border border-transparent hover:bg-background/30 dark:hover:bg-white/8"
        }`}
        style={selected() && props.isMac ? GLASS_PILL_STYLE : undefined}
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
    /* Full-window settings */
    <View
      class={`absolute inset-0 flex-col ${props.desktop ? desktopShellClass(detectPlatform()) : "bg-background"}`}
      style={{ zIndex: Z_LAYER.SETTINGS }}
    >
      <If
        when={props.desktop}
        else={
          /* Mobile Native Master-Detail Settings (iOS / Material 3 Inset Grouped List -> Push Detail) */
          <View
            class="flex-1 flex-col bg-background"
            style={{
              paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom),
              paddingLeft: safeArea().left,
              paddingRight: safeArea().right,
            }}
            onPanEnd={(e) => {
              if (!e.cancelled && e.origin.x < 44 && e.translation.x > 64 && Math.abs(e.translation.x) > Math.abs(e.translation.y) * 1.3) {
                if (mobileDetailOpen()) setMobileDetailOpen(false);
                else props.onClose();
              }
            }}
          >
            <View
              class="bg-background px-3 pb-1.5"
              style={{ paddingTop: Math.max(safeArea().top, 12) }}
            >
              <PageHeader
                title={() => (mobileDetailOpen() ? activeNavTitle() : props.t().settingsLabel)}
                backLabel={() =>
                  mobileDetailOpen() ? props.t().settingsLabel : L("settings.backToChat")
                }
                onBack={() => (mobileDetailOpen() ? setMobileDetailOpen(false) : props.onClose())}
              />
            </View>

            <If
              when={mobileDetailOpen()}
              else={
                <Scroll keyboardShouldPersistTaps="handled" class="flex-1 bg-background" contentClass="p-4 pb-8 flex-col gap-5">
                  {/* A paired phone runs nothing itself, so only its own preferences are left */}
                  <If when={!paired()} else={<GeneralTab {...props} />}>
                  {/* Group 1: Cloud Models */}
                  <View class="flex-col gap-1.5">
                    <View class="rounded-2xl bg-secondary border border-border/60 overflow-hidden">
                      <Each of={MOBILE_PRIMARY_NAV} key={(item) => item.id}>
                        {(item, idx) => (
                          <View
                            role="button"
                            class={`px-4 min-h-14 py-2.5 flex-row items-center justify-between gap-3 active:bg-muted/70 ${
                              idx() < MOBILE_PRIMARY_NAV.length - 1 ? "border-b border-border/50" : ""
                            }`}
                            onPress={() => {
                              props.onSelectTab(item().id);
                              setMobileDetailOpen(true);
                            }}
                          >
                            <View class="flex-row items-center gap-3 flex-1 min-w-0">
                              <View class="w-6 items-center shrink-0">
                                <Icon name={item().icon} size={18} tone="foreground" />
                              </View>
                              <Text class="text-base text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
                                {L(item().labelKey)}
                              </Text>
                            </View>
                            <View class="flex-row items-center gap-1.5 shrink">
                              <Text
                                class="text-sm text-muted-foreground max-w-28"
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
                    <View class="rounded-2xl bg-secondary border border-border/60 overflow-hidden">
                      <Each of={MOBILE_PREFS_NAV} key={(item) => item.id}>
                        {(item, idx) => (
                          <View
                            role="button"
                            class={`px-4 min-h-14 py-2.5 flex-row items-center justify-between gap-3 active:bg-muted/70 ${
                              idx() < MOBILE_PREFS_NAV.length - 1 ? "border-b border-border/50" : ""
                            }`}
                            onPress={() => {
                              props.onSelectTab(item().id);
                              setMobileDetailOpen(true);
                            }}
                          >
                            <View class="flex-row items-center gap-3 flex-1 min-w-0">
                              <View class="w-6 items-center shrink-0">
                                <Icon name={item().icon} size={18} tone="foreground" />
                              </View>
                              <Text class="text-base text-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
                                {L(item().labelKey)}
                              </Text>
                            </View>
                            <View class="flex-row items-center gap-1.5 shrink">
                              <Text
                                class="text-sm text-muted-foreground max-w-28"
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
                  </If>

                  {/* Storage and app updates */}
                  <View class="rounded-2xl bg-secondary border border-border/60 overflow-hidden">
                    <View
                      role="button"
                      class="px-4 min-h-14 py-2.5 flex-row items-center justify-between gap-3 active:bg-muted/70 border-b border-border/50"
                      onPress={() => {
                        props.onSelectTab("advanced");
                        setMobileDetailOpen(true);
                      }}
                    >
                      <View class="flex-row items-center gap-3 flex-1 min-w-0">
                        <View class="w-6 items-center">
                          <Icon name="folder" size={18} tone="foreground" />
                        </View>
                        <Text class="text-base text-foreground">{L("settings.tabStorage")}</Text>
                      </View>
                      <Icon name="chevron-right" size={14} tone="muted" />
                    </View>
                    <View
                      role="button"
                      class="px-4 min-h-14 py-2.5 flex-row items-center justify-between gap-3 active:bg-muted/70"
                      onPress={() => props.onCheckUpdates()}
                    >
                      <View class="flex-row items-center gap-3 flex-1 min-w-0">
                        <View class="w-6 items-center">
                          <Icon name="download" size={18} tone="foreground" />
                        </View>
                        <View class="flex-1 min-w-0">
                          <Text class="text-sm font-medium text-foreground">
                            {otaState() === "ready" && otaReadyInfo()
                              ? L("ota.restartPill", { build: otaReadyInfo()!.build })
                              : otaState() === "downloading"
                                ? L("ota.downloadingPct", { pct: otaProgressPct() })
                                : otaState() === "checking"
                                  ? L("ota.checking")
                                  : L("settings.checkForUpdates")}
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
              <Scroll keyboardShouldPersistTaps="handled" class="flex-1 bg-background" contentClass="p-4 pb-10">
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
                  <StorageCard {...props} />
                </If>
              </Scroll>
            </If>
          </View>
        }
      >
        <View class="flex-1 flex-row min-h-0">
          {/* Left Settings Rail (macOS native translucent Liquid Glass matching TaskSidebar) */}
          <View
            class={`w-60 shrink-0 flex-col justify-between ${
              props.isMac ? "bg-transparent" : "bg-sidebar border-r border-border"
            }`}
          >
            <View class="flex-1 flex-col min-h-0">
              {/* Unified h-11 top bar aligned with dynamic OS window buttons */}
              <View
                desktop={{ windowDrag: true }}
                class="h-11 pr-2.5 flex-row items-center justify-between"
                style={{ paddingLeft: Math.max(10, titleBarInsets().left) }}
              >
                <View
                  role="button"
                  accessibilityLabel={L("settings.backToChat")}
                  class="px-2 h-7 rounded-lg hover:bg-background/45 dark:hover:bg-white/10 active:scale-95 flex-row items-center gap-1.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring"
                  onPress={props.onClose}
                >
                  <Icon name="chevron-left" size={14} tone="foreground" />
                  <Text class="text-xs font-medium text-sidebar-foreground">
                    {L("settings.backToChat")}
                  </Text>
                </View>
                <Text class="text-xs text-muted-foreground/80 pr-1">Esc</Text>
              </View>

              {/* Global Settings Search starts at exact y=44px */}
              <View class="px-2.5 pb-2">
                <View
                  class={`px-2.5 h-8 rounded-xl flex-row items-center gap-2 ${
                    props.isMac
                      ? "bg-background/35 dark:bg-white/8 border border-white/50 dark:border-white/15"
                      : "bg-background border border-border"
                  }`}
                  style={props.isMac ? GLASS_CHROME_STYLE : undefined}
                >
                  <Icon name="search" size={12} tone="muted" />
                  <Input
                    ref={(el: InputRef) => {
                      searchInputRef = el;
                    }}
                    accessibilityLabel={L("settings.searchPlaceholder")}
                    class="flex-1 text-xs text-foreground bg-transparent border-0 placeholder:text-muted-foreground"
                    placeholder={L("settings.searchPlaceholder")}
                    value={searchQuery()}
                    onFocus={() => searchFocused.set(true)}
                    onBlur={() => searchFocused.set(false)}
                    onChange={(e) => {
                      setSearchQuery(e.value);
                      selectedHitIdx.set(0);
                    }}
                    onSubmit={() => {
                      const hits = searchHits();
                      const target = hits[selectedHitIdx()] ?? hits[0];
                      if (target) openHit(target);
                    }}
                  />
                  <If when={Boolean(searchQuery().trim())}>
                    <View
                      role="button"
                      accessibilityLabel={L("connectors.clearSearch")}
                      class="px-1 rounded focus-visible:ring-2 focus-visible:ring-ring"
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
                        <Text class="px-2.5 py-1 text-xs font-medium text-muted-foreground">
                          {L("settings.groupWorkbench")}
                        </Text>
                        <Each of={WORKBENCH_NAV} key={(item) => item.id}>
                          {(item) => renderNavRow(item)}
                        </Each>
                      </View>
                      <View class="flex-col gap-0.5">
                        <Text class="px-2.5 py-1 text-xs font-medium text-muted-foreground">
                          {L("settings.groupSystem")}
                        </Text>
                        <Each of={SYSTEM_NAV} key={(item) => item.id}>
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
                          {L("settings.noMatches")}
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
                            onPress={() => openHit(hit())}
                          >
                            <Text class="text-sm font-medium text-foreground">
                              {hit().isUpdateCheck && otaState() === "ready"
                                ? L("ota.restartPill")
                                : zh()
                                  ? hit().titleZh
                                  : hit().titleEn}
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

            {/* Quiet Version & OTA Hot-Update Footer (aligned flush at pb-2) */}
            <View class="mx-2.5 h-px bg-sidebar-border/60" />
            <View class="px-3.5 py-2.5 flex-row items-center justify-between gap-2">
              <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                Stoa {getRunningBuildLabel()}
              </Text>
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
                      ? "font-semibold text-accent dark:text-foreground"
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
            </View>
          </View>

          {/* Right Centered Editorial Content Canvas (elevated Ranui sheet over macOS Liquid Glass) */}
          <View class={`flex-1 min-w-0 flex-col ${props.isMac ? "bg-transparent pr-2 pb-2" : "bg-sidebar"}`}>
            <View
              desktop={{ windowDrag: true }}
              class={`h-11 flex-row items-center justify-between ${props.isMac ? "pl-2" : "pl-4"}`}
              style={{ paddingRight: Math.max(props.isMac ? 4 : 12, titleBarInsets().right) }}
            >
              <Text class="text-sm font-semibold text-foreground">
                {L(NAV_ITEMS.find((n) => n.id === props.activeTab())?.labelKey ?? "settings.tabGeneral")}
              </Text>
              <View
                role="button"
                accessibilityLabel={L("common.close")}
                class={`w-7 h-7 rounded-xl hover:bg-background/45 dark:hover:bg-white/10 items-center justify-center active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${glassClusterClass()}`}
                style={props.isMac ? GLASS_PILL_STYLE : undefined}
                onPress={props.onClose}
              >
                <Text class="text-sm text-muted-foreground">×</Text>
              </View>
            </View>
            <View class={`flex-1 min-h-0 ${glassCanvasCardClass()}`}>
              <Scroll class="flex-1" contentClass="px-10 py-8">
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
          </View>
        </View>
      </If>
    </View>
  );
}
