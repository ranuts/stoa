import { cleanup, effect, signal, Text, View, type ViewRef } from "nsh";
import { Switch } from "nsh/base";
import { isMobilePlatform } from "../../platform";
import type { JSX } from "nsh/jsx-runtime";
import type { CustomSkill } from "../../commands";
import type { DiscoveredGguf, DownloadProgress, LocalModelPaths, SpecMode } from "../../inference/engine";
import type { ContextMode, HardwareProfile } from "../../inference/fit";
import type { ConnectedMobilePeer } from "../../gateway";
import type { GmailSession } from "../../gmail";
import type { I18nKey, Locale, UiStrings } from "../../i18n";
import type { RemoteDesktopConfig } from "../../remote-client";
import type { McpServerConnection } from "../../mcp";
import type { McpRegistryConnection, McpRegistryEntry } from "../../mcp-registry";
import type { StdioMcpConnection } from "../../mcp-stdio";
import type { ModelSpec } from "../../inference/models";
import type { ThemePreference } from "../../theme";
import type { SearchApiProvider } from "../../web";
import type { DoneAlert, MidStreamBehavior, ProcessView } from "../../storage";
import type { CloudConfig, EngineBackend, MemoryItem, RouteTarget } from "../../types";

export type SettingsTab =
  | "general"
  | "memory"
  | "models"
  | "integrations"
  | "privacy"
  | "network"
  | "advanced";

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
  onEngineInstalled?: () => void;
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
  cloudVoice: () => boolean;
  onToggleCloudVoice: () => void;
  permissionMode: () => "ask" | "readonly" | "auto";
  onSetPermissionMode: (mode: "ask" | "readonly" | "auto") => void;
  midStreamBehavior: () => MidStreamBehavior;
  onSetMidStreamBehavior: (mode: MidStreamBehavior) => void;
  processView: () => ProcessView;
  onSetProcessView: (view: ProcessView) => void;
  notifyDone: () => DoneAlert;
  onSetNotifyDone: (when: DoneAlert) => void;
  notifyApproval: () => boolean;
  onToggleNotifyApproval: () => void;
  notifyQuestion: () => boolean;
  onToggleNotifyQuestion: () => void;
  modelsSubTab: () => "local" | "cloud";
  onSelectModelsSubTab: (tab: "local" | "cloud") => void;
  cloudProviderKeys: () => Record<string, string>;
  onSaveProviderKey: (providerId: string, apiKey: string) => void;
  cloudProviderUrls: () => Record<string, string>;
  onSaveProviderUrl: (providerId: string, baseUrl: string) => void;
  cloudProviderModels: () => Record<string, string[]>;
  onSetProviderModels: (providerId: string, models: string[]) => void;
  onActivateCloudModel: (providerId: string, baseUrl: string, model: string) => void;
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
  onSelectContextMode: (mode: ContextMode) => void;
  specMode: () => SpecMode;
  onSelectSpecMode: (mode: SpecMode) => void;
  ecoMode: () => boolean;
  onToggleEcoMode: () => void;
  idleUnloadMins: () => number;
  onSelectIdleUnload: (mins: number) => void;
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
  mcpConn: () => McpServerConnection | null;
  onConnectMcp: (url: string) => void;
  mcpRegistryEntries?: () => McpRegistryEntry[];
  mcpRegistryConns?: () => McpRegistryConnection[];
  onAddMcpRegistryEntry?: (entry: McpRegistryEntry) => void;
  onToggleMcpRegistryEntry?: (id: string) => void;
  onRemoveMcpRegistryEntry?: (id: string) => void;
  onAddHfModel?: (spec: ModelSpec) => void;
  chromeMcpConn: () => StdioMcpConnection | null;
  onToggleChromeMcp: () => void;
  gmailSession?: () => GmailSession | null;
  onToggleGmail?: () => void;
  remoteDevices?: () => RemoteDesktopConfig[];
  remoteDesktop?: () => RemoteDesktopConfig | null;
  remoteConnected?: () => boolean;
  customRelayUrl?: () => string;
  onSaveCustomRelayUrl?: (url: string) => void;
  onPairDesktop?: (rawLink: string) => void;
  onSelectRemoteDevice?: (id: string) => void;
  onUnpairDesktop?: (id?: string) => void;
  onOpenRemoteScreen?: () => void;
  searchApiProvider: () => SearchApiProvider;
  searchApiKey: () => string;
  onSetSearchApiProvider: (provider: SearchApiProvider) => void;
  onSaveSearchApiKey: (apiKey: string) => void;
  gatewayRunning: () => boolean;
  onToggleGateway: () => void;
  pairingUnreadable: () => boolean;
  phoneAccess: () => boolean;
  onTogglePhoneAccess: () => void;
  phoneScreenControl: () => boolean;
  onTogglePhoneScreenControl: () => void;
  connectedMobilePeers?: () => ConnectedMobilePeer[];
  onRevokeMobilePeer?: (clientId: string) => void;
  onResetPairingCode?: () => void;
  baseUrl: () => string;
  onBaseUrlChange: (v: string) => void;
  cloudConfig: () => CloudConfig;
  onCloudConfigChange: (patch: Partial<CloudConfig>) => void;
  providerFailoverOrder?: () => string[];
  onSetProviderFailoverOrder?: (order: string[]) => void;
  settingsSearchQuery?: () => string;
  onSetSettingsSearchQuery?: (q: string) => void;
  onExportThreadsBackup?: () => void;
  onImportThreadsBackup?: () => void;
  onPruneOldThreads?: () => void;
  onCredentialsCleared?: () => void;
  onCheckUpdates: () => void;
  onClose: () => void;
  onNotice: (msg: string) => void;
  mobileDetailOpen?: () => boolean;
  onSetMobileDetailOpen?: (open: boolean) => void;
}

export const CTX_LABELS: Record<ContextMode, string> = {
  "16k": "16K",
  "32k-q8": "32K Q8",
  "32k-q8q4": "32K Q8/Q4",
  "64k-q4": "64K Q4",
};

export const SPEC_LABELS: Record<SpecMode, string> = {
  ngram: "N-gram",
  draft: "Draft",
  mtp: "MTP",
};

/** Phones show the title in the page bar, so only the action is drawn there. */
export function SettingsPageHeader(p: { title: string; right?: JSX.Element }) {
  const phone = isMobilePlatform();
  return (
    <If when={!phone || Boolean(p.right)}>
      <View class={`flex-row items-center justify-between gap-3 ${phone ? "" : "pb-2"}`}>
        <Text class="flex-1 min-w-0 text-2xl font-semibold text-foreground tracking-tight">
          {phone ? "" : p.title}
        </Text>
        <If when={Boolean(p.right)}>{p.right}</If>
      </View>
    </If>
  );
}

/** The section a search result leads to; its label scrolls into view and clears it. */
export const sectionToShow = signal<I18nKey | null>(null);

export function SectionLabel(p: { title: string; id?: I18nKey }) {
  let ref: ViewRef | null = null;
  effect(() => {
    const wanted = sectionToShow();
    if (!wanted || wanted !== p.id) return;
    ref?.reveal({ vertical: "start" });
    sectionToShow.set(null);
  });
  return (
    <View
      ref={(el: ViewRef) => {
        ref = el;
      }}
    >
      <Text class="text-xs font-medium text-muted-foreground px-4 pt-2">{p.title}</Text>
    </View>
  );
}

export function SegmentedRow<T extends string>(p: {
  label: string;
  desc?: string;
  value: () => T;
  options: Array<{ id: T; label: string }>;
  last?: boolean;
  onChange: (next: T) => void;
}) {
  return (
    <View
      class={`px-4 py-3 flex-row items-center justify-between gap-3 flex-wrap ${
        p.last ? "" : "border-b border-border/60"
      }`}
    >
      <View class="flex-1 min-w-44">
        <Text class="text-sm font-medium text-foreground">{p.label}</Text>
        <If when={Boolean(p.desc)}>
          <Text class="text-xs text-muted-foreground mt-0.5">{p.desc ?? ""}</Text>
        </If>
      </View>
      <View class="p-0.5 rounded-lg bg-foreground/5 flex-row gap-0.5">
        <Each of={p.options} key={(opt) => opt.id}>
          {(opt) => {
            const active = () => p.value() === opt().id;
            return (
              <View
                role="button"
                class={`${isMobilePlatform() ? "h-9 px-3" : "px-2.5 py-1"} rounded-md items-center justify-center transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
                  active() ? "bg-background shadow-xs" : "hover:bg-background/50"
                }`}
                onPress={() => p.onChange(opt().id)}
              >
                <Text
                  class={`text-xs ${
                    active() ? "font-medium text-foreground" : "text-muted-foreground"
                  }`}
                >
                  {opt().label}
                </Text>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}

export function ConfirmActionButton(p: {
  label: string;
  confirmLabel?: string;
  accessibilityLabel?: string;
  onConfirm: () => void;
}) {
  const armed = signal(false);
  let armTimer: ReturnType<typeof setTimeout> | null = null;
  cleanup(() => {
    if (armTimer) clearTimeout(armTimer);
    armTimer = null;
  });
  const handlePress = () => {
    if (armed()) {
      armed.set(false);
      if (armTimer) clearTimeout(armTimer);
      armTimer = null;
      p.onConfirm();
      return;
    }
    armed.set(true);
    if (armTimer) clearTimeout(armTimer);
    armTimer = setTimeout(() => {
      armed.set(false);
      armTimer = null;
    }, 2500);
  };
  return (
    <View
      role="button"
      accessibilityLabel={p.accessibilityLabel ?? p.label}
      class={`${isMobilePlatform() ? "min-h-11 px-3 justify-center" : "px-2.5 py-1"} rounded-md transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
        armed() ? "bg-destructive" : "hover:bg-muted/80"
      }`}
      onPress={handlePress}
    >
      <Text
        class={`text-xs font-medium ${
          armed() ? "text-destructive-foreground" : "text-muted-foreground"
        }`}
      >
        {armed() ? (p.confirmLabel ?? "Confirm?") : p.label}
      </Text>
    </View>
  );
}

export function FormRow(p: {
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
        p.last ? "" : "border-b border-border/60"
      }`}
    >
      <View class="flex-1 min-w-0">
        <Text class="text-sm font-medium text-foreground">{p.label}</Text>
        <If when={Boolean(p.desc)}>
          <Text class="text-xs text-muted-foreground mt-0.5">{p.desc ?? ""}</Text>
        </If>
      </View>
      <View
        role="button"
        class={`px-3 py-1 rounded-lg border active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
          p.active
            ? "bg-accent/10 border-accent/30 hover:bg-accent/15"
            : "bg-background border-border/80 hover:bg-muted"
        }`}
        onPress={p.onPress}
      >
        <Text
          class={`text-xs font-medium ${
            p.active ? "text-accent" : "text-foreground"
          }`}
        >
          {p.value}
        </Text>
      </View>
    </View>
  );
}

export function SwitchRow(p: {
  label: string;
  desc?: string;
  checked: boolean;
  last?: boolean;
  onToggle: () => void;
}) {
  return (
    <View
      class={`px-4 py-3 flex-row items-center justify-between gap-3 ${
        p.last ? "" : "border-b border-border/60"
      }`}
    >
      <View class="flex-1 min-w-0">
        <Text class="text-sm font-medium text-foreground">{p.label}</Text>
        <If when={Boolean(p.desc)}>
          <Text class="text-xs text-muted-foreground mt-0.5">{p.desc ?? ""}</Text>
        </If>
      </View>
      <Switch
        checked={p.checked}
        onChange={() => p.onToggle()}
        accessibilityLabel={p.label}
        trackClass="w-9 h-5 rounded-full bg-foreground/15 checked:bg-primary p-0.5 transition-colors"
        thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
      />
    </View>
  );
}
