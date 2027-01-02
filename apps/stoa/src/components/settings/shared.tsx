import type { ShowNotice } from "../../notice-duration";
import { cleanup, effect, signal, Text, View, type ViewRef } from "nsh";
import { Switch } from "nsh/base";
import { isMobilePlatform } from "../../platform";
import type { JSX } from "nsh/jsx-runtime";
import type { CustomSkill } from "../../commands";
import type { DiscoveredGguf, DownloadProgress, LocalModelPaths, SpecMode } from "../../inference/engine";
import type { ContextMode, FitStatus, HardwareProfile } from "../../inference/fit";
import type { ConnectedMobilePeer } from "../../gateway";
import type { GmailSession } from "../../gmail";
import { Icon } from "../Icon";
import { Enter } from "../ui/Enter";
import { type I18nKey, type Locale, tr, type UiStrings } from "../../i18n";
import type { RemoteDesktopConfig } from "../../remote-client";
import type { McpRegistryConnection, McpRegistryEntry } from "../../mcp-registry";
import type { StdioMcpConnection } from "../../mcp-stdio";
import type { ModelSpec } from "../../inference/models";
import type { ThemePreference } from "../../theme";
import type { SearchApiProvider } from "../../web";
import type { DoneAlert, MidStreamBehavior, ProcessView } from "../../storage";
import type { CloudConfig, EngineBackend, MemoryItem, RouteTarget } from "../../types";
import { SegmentedControl } from "../ui/SegmentedControl";

export const FIT_TEXTS: Record<FitStatus, I18nKey> = {
  fits: "hf.fitFits",
  tight: "hf.fitTight",
  swap: "hf.fitSwap",
};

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
  /** The CLI that answers, for the settings it ignores. */
  cliName: () => string | null;
  onConnectApp: (appId: string) => void;
  mcpRegistryEntries?: () => McpRegistryEntry[];
  mcpRegistryConns?: () => McpRegistryConnection[];
  onAddMcpRegistryEntry?: (entry: McpRegistryEntry) => void;
  onToggleMcpRegistryEntry?: (id: string) => void;
  onRemoveMcpRegistryEntry?: (id: string) => void;
  onAddHfModel?: (spec: ModelSpec) => void;
  chromeMcpConn: () => StdioMcpConnection | null;
  onToggleChromeMcp: () => void;
  simulatorEnabled?: () => boolean;
  onToggleSimulator?: () => void;
  gmailSession?: () => GmailSession | null;
  onToggleGmail?: () => void;
  remoteDevices?: () => RemoteDesktopConfig[];
  remoteDesktop?: () => RemoteDesktopConfig | null;
  remoteConnected?: () => boolean;
  customRelayUrl?: () => string;
  onSaveCustomRelayUrl?: (url: string) => void;
  onPairDesktop?: (rawLink: string) => boolean;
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
  oldThreadCount?: () => number;
  onPruneOldThreads?: () => void;
  onCredentialsCleared?: () => void;
  onCheckUpdates: () => void;
  onClose: () => void;
  onNotice: ShowNotice;
  mobileDetailOpen?: () => boolean;
  onSetMobileDetailOpen?: (open: boolean) => void;
}

export const CTX_LABELS: Record<ContextMode, I18nKey> = {
  "16k": "advanced.length16k",
  "32k-q8": "advanced.length32k",
  "32k-q8q4": "advanced.length32kSmall",
  "64k-q4": "advanced.length64k",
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

/** Says that the settings next to it do nothing while a CLI answers. */
export function CliIgnoresNote(props: { locale: () => Locale; cliName: () => string | null }) {
  return (
    <If when={props.cliName() !== null}>
      <Text class="text-xs text-muted-foreground">
        {tr(props.locale(), "settings.cliIgnores", { name: props.cliName() ?? "" })}
      </Text>
    </If>
  );
}

/** Flat hairline group on desktop; clean single-layer inset group on mobile. */
export function SettingsGroup(p: {
  class?: string;
  padded?: boolean;
  children?: JSX.Element | JSX.Element[];
}) {
  const phone = isMobilePlatform();
  return (
    <View
      class={`${
        phone
          ? `rounded-2xl bg-secondary border border-border/60 overflow-hidden${p.padded ? " p-4" : ""}`
          : `${p.padded ? "py-3" : ""}`
      } ${p.class ?? ""}`.trim()}
    >
      {p.children}
    </View>
  );
}

/** Settings most people never touch: folded, and opened by a search that leads to one of them. */
export function RareSettings(p: {
  title: string;
  hint: string;
  sections: I18nKey[];
  locale: () => Locale;
  children?: JSX.Element | JSX.Element[];
}) {
  const phone = isMobilePlatform();
  const open = signal(false);
  effect(() => {
    const wanted = sectionToShow();
    if (wanted && p.sections.includes(wanted)) open.set(true);
  });
  return (
    <View class="flex-col gap-6">
      <View
        role="button"
        accessibilityLabel={p.title}
        accessibilityState={{ expanded: open() }}
        class={`${
          phone
            ? "rounded-2xl bg-secondary border border-border/60 px-4 py-3 hover:bg-muted/70"
            : "py-3 border-t border-b border-border hover:bg-muted/40"
        } flex-row items-center gap-3 transition-colors focus-visible:ring-2 focus-visible:ring-ring`}
        onPress={() => open.update((v) => !v)}
      >
        <View class="flex-1 min-w-0 flex-col gap-0.5">
          <Text class="text-sm font-medium text-foreground">{p.title}</Text>
          <Text class="text-xs text-muted-foreground">{p.hint}</Text>
        </View>
        <Icon name={open() ? "chevron-down" : "chevron-right"} size={14} tone="muted" />
      </View>
      <If when={open()}>
        <Enter class="flex-col gap-6">{p.children}</Enter>
      </If>
    </View>
  );
}

export function SectionLabel(p: { title: string; id?: I18nKey; right?: JSX.Element }) {
  const phone = isMobilePlatform();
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
      class={
        phone
          ? "flex-row items-end justify-between px-4 pt-2 gap-2"
          : "flex-row items-center justify-between pb-2 border-b border-border gap-2"
      }
    >
      <Text
        class={
          phone
            ? "text-xs font-medium text-muted-foreground"
            : "text-xs font-semibold text-muted-foreground"
        }
      >
        {p.title}
      </Text>
      <If when={Boolean(p.right)}>{p.right}</If>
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
  const phone = isMobilePlatform();
  return (
    <View
      class={`${phone ? "px-4 py-3" : "px-0 py-3.5"} flex-row items-center justify-between gap-3 flex-wrap ${
        p.last ? "" : "border-b border-border/60"
      }`}
    >
      <View class="flex-1 min-w-44">
        <Text class="text-sm font-medium text-foreground">{p.label}</Text>
        <If when={Boolean(p.desc)}>
          <Text class="text-xs text-muted-foreground mt-0.5">{p.desc ?? ""}</Text>
        </If>
      </View>
      <SegmentedControl
        value={p.value}
        options={() => p.options}
        onChange={p.onChange}
        size="md"
      />
    </View>
  );
}

/** Long enough to read the question before it goes away. */
const CONFIRM_MS = 5000;

export function ConfirmActionButton(p: {
  label: string;
  confirmLabel?: string;
  accessibilityLabel?: string;
  onConfirm: () => void;
}) {
  const armed = signal(false);
  const confirmLabel = () => p.confirmLabel ?? "Confirm?";
  const spokenLabel = () => {
    if (!armed()) return p.accessibilityLabel ?? p.label;
    return p.accessibilityLabel ? `${p.accessibilityLabel}: ${confirmLabel()}` : confirmLabel();
  };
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
    }, CONFIRM_MS);
  };
  return (
    <View
      role="button"
      accessibilityLabel={spokenLabel()}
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
        {armed() ? confirmLabel() : p.label}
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
  const phone = isMobilePlatform();
  return (
    <View
      class={`${phone ? "px-4 py-3" : "px-0 py-3.5"} flex-row items-center justify-between gap-3 ${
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
        class={`px-3 ${phone ? "min-h-11 justify-center" : "py-1"} rounded-lg border active:scale-95 transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
          p.active
            ? "bg-accent/10 border-accent/30 hover:bg-accent/15"
            : "bg-background border-border hover:bg-muted"
        }`}
        onPress={p.onPress}
      >
        <Text
          class={`text-xs font-medium ${
            p.active ? "text-accent dark:text-foreground" : "text-foreground"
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
  const phone = isMobilePlatform();
  return (
    <Switch
      class={`${phone ? "px-4 py-3 min-h-11" : "px-0 py-3.5"} flex-row-reverse items-center justify-between gap-3 focus-visible:ring-2 focus-visible:ring-ring ${
        p.last ? "" : "border-b border-border/60"
      }`}
      checked={p.checked}
      onChange={() => p.onToggle()}
      accessibilityLabel={p.label}
      accessibilityDescription={p.desc}
      trackClass="w-9 h-5 rounded-full bg-foreground/15 checked:bg-primary p-0.5 transition-colors"
      thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
    >
      <View class="flex-1 min-w-0">
        <Text class="text-sm font-medium text-foreground">{p.label}</Text>
        <If when={Boolean(p.desc)}>
          <Text class="text-xs text-muted-foreground mt-0.5">{p.desc ?? ""}</Text>
        </If>
      </View>
    </Switch>
  );
}
