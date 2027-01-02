import { cleanup, computed, effect, lifecycle, signal, Text, untracked, View } from "nsh";
import { Tooltip } from "nsh/base";
import { listLocalDevPorts, type LocalDevPort } from "../../dev-ports";
import { readGitWorkspaceSummary, type GitWorkspaceSummary } from "../../git-summary";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { detectPlatform } from "../../platform";
import { simulatorDevices } from "../../simulator";
import { Icon } from "../Icon";
import { LiveDot } from "../ui/Enter";

export interface StatusStripProps {
  locale: () => Locale;
  workspaceDir: () => string;
  runningCount: () => number;
  contextPercent: () => number;
  contextLabel: () => string;
  engineOnline: () => boolean;
  isCloudRoute: () => boolean;
  modelLabel: () => string;
  windowOpen?: () => boolean;
  onOpenChanges: () => void;
  onOpenPreview: () => void;
  onOpenTerminal: () => void;
  onOpenSimulator: () => void;
  onOpenModels: () => void;
  onChooseFolder: () => void;
  onCompactContext?: () => void;
  onNewWindow?: () => void;
}

/**
 * Minimalist bottom telemetry strip (Ait / Cursor / Zed style) living flush on the
 * translucent Liquid Glass shell below the floating workspace cards.
 */
export function StatusStrip(props: StatusStripProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const gitSummary = signal<GitWorkspaceSummary | null>(null);
  const devPorts = signal<LocalDevPort[]>([]);
  const mac = detectPlatform() === "macos";
  let telemetrySeq = 0;

  const refreshTelemetry = (force = false) => {
    const seq = ++telemetrySeq;
    const dir = untracked(props.workspaceDir).trim();
    if (dir) {
      void readGitWorkspaceSummary(dir, { force }).then((res) => {
        if (seq === telemetrySeq && untracked(props.workspaceDir).trim() === dir) {
          gitSummary.set(res);
        }
      });
    } else {
      gitSummary.set(null);
    }
    void listLocalDevPorts({ force })
      .then((list) => {
        if (seq === telemetrySeq) devPorts.set(list);
      })
      .catch(() => undefined);
  };

  // Refresh when workspaceDir changes or a turn finishes; pause polling when backgrounded or tray-hidden
  effect(() => {
    props.workspaceDir();
    props.runningCount();
    const active = lifecycle() === "active" && (props.windowOpen ? props.windowOpen() : true);
    if (!active) return;
    refreshTelemetry(false);
    const timer = setInterval(() => {
      if (untracked(lifecycle) !== "active") return;
      if (props.windowOpen && !untracked(props.windowOpen)) return;
      refreshTelemetry(false);
    }, 18_000);
    cleanup(() => clearInterval(timer));
  });

  const folderName = computed(() => {
    const dir = props.workspaceDir().trim();
    return dir ? (dir.split(/[/\\]/).filter(Boolean).pop() ?? dir) : "";
  });

  const bootedSim = computed(() => simulatorDevices().find((d) => d.state === "booted") ?? null);
  const pct = () => Math.max(0, Math.min(100, props.contextPercent()));
  const pillBtn = mac
    ? "h-5 px-1.5 rounded-md hover:bg-background/40 dark:hover:bg-white/10 active:scale-95 flex-row items-center gap-1 transition-colors"
    : "h-5 px-1.5 rounded-md hover:bg-muted active:scale-95 flex-row items-center gap-1 transition-colors";
  const subtleInk = mac ? "text-foreground/70" : "text-muted-foreground";

  return (
    <View
      class={`h-7 px-3 flex-row items-center justify-between gap-3 shrink-0 ${
        mac ? "bg-transparent" : "border-t border-border bg-sidebar"
      }`}
    >
      {/* Left Cluster: Workspace + Git Branch + Dev Ports + Terminal Quick Launch */}
      <View class="flex-row items-center gap-1.5 min-w-0 flex-1">
        <View
          role="button"
          class={pillBtn}
          onPress={() => (folderName() ? props.onOpenChanges() : props.onChooseFolder())}
        >
          <Icon name="folder" size={11} tone="muted" />
          <Text class="text-xs text-foreground/80 max-w-32" style={{ numberOfLines: 1 }}>
            {folderName() || L("desktopShell.statusNoFolder")}
          </Text>
        </View>

        <If when={gitSummary() !== null}>
          <View
            role="button"
            class={pillBtn}
            onPress={props.onOpenChanges}
          >
            <Icon name="git-branch" size={11} tone="muted" />
            <Text class="text-xs font-medium text-foreground/85 max-w-36" style={{ numberOfLines: 1 }}>
              {gitSummary()!.branch}
            </Text>
            <If when={gitSummary()!.dirtyCount > 0}>
              <View class="w-1.5 h-1.5 rounded-full bg-amber-500" />
              <Text class="text-xs text-muted-foreground">
                {L("desktopShell.statusDirty", { count: gitSummary()!.dirtyCount })}
              </Text>
            </If>
          </View>
        </If>

        <If when={devPorts().length > 0}>
          <View
            role="button"
            class={pillBtn}
            onPress={props.onOpenPreview}
          >
            <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            <Text class="text-xs text-foreground/80">
              {L("desktopShell.statusPorts", { count: devPorts().length })}
            </Text>
          </View>
        </If>

        <View
          role="button"
          tooltip={<Tooltip>{L("desktopShell.terminalTab")}</Tooltip>}
          class={pillBtn}
          onPress={props.onOpenTerminal}
        >
          <Icon name="terminal" size={11} tone="muted" />
          <Text class={`text-xs ${subtleInk}`}>{L("desktopShell.terminalTab")}</Text>
        </View>
      </View>

      {/* Right Cluster: Active Tasks + Booted Sim + Live Context Meter + Model Status + New Window */}
      <View class="flex-row items-center gap-1.5 shrink-0">
        <If when={props.runningCount() > 0}>
          <View class="h-5 px-1.5 rounded bg-accent/15 flex-row items-center gap-1">
            <LiveDot small />
            <Text class="text-xs font-medium text-accent dark:text-foreground">
              {L("desktopShell.statusRunning", { count: props.runningCount() })}
            </Text>
          </View>
        </If>

        <If when={bootedSim() !== null}>
          <View
            role="button"
            tooltip={<Tooltip>{bootedSim()!.name}</Tooltip>}
            class={pillBtn}
            onPress={props.onOpenSimulator}
          >
            <View class="w-1.5 h-1.5 rounded-full bg-emerald-500" />
            <Text class="text-xs text-foreground/80">{L("desktopShell.statusSimReady")}</Text>
          </View>
        </If>

        {/* Live Context Meter (always visible when active; amber warning >= 75%) */}
        <If when={Boolean(props.contextLabel())}>
          <View
            role="button"
            tooltip={<Tooltip>{props.contextLabel()}</Tooltip>}
            class={pillBtn}
            onPress={() => {
              props.onCompactContext?.();
            }}
          >
            <View class="w-10 h-1.5 rounded-full bg-foreground/15 overflow-hidden">
              <View
                class={`h-full rounded-full ${pct() >= 75 ? "bg-amber-500" : "bg-accent"}`}
                style={{ width: `${Math.max(4, pct())}%` }}
              />
            </View>
            <Text
              class={`text-xs tabular-nums ${
                pct() >= 75 ? "font-medium text-amber-600 dark:text-amber-400" : subtleInk
              }`}
            >
              {`${pct()}%`}
            </Text>
          </View>
        </If>

        <View
          role="button"
          class={pillBtn}
          onPress={props.onOpenModels}
        >
          <View
            class={`w-1.5 h-1.5 rounded-full ${
              props.isCloudRoute() || props.engineOnline() ? "bg-emerald-500" : "bg-muted-foreground/40"
            }`}
          />
          <Text class="text-xs text-foreground/80 max-w-36" style={{ numberOfLines: 1 }}>
            {props.modelLabel()}
          </Text>
        </View>

        <If when={Boolean(props.onNewWindow)}>
          <View
            role="button"
            accessibilityLabel={L("desktopShell.newWindow")}
            tooltip={<Tooltip>{`${L("desktopShell.newWindow")} ${mac ? "⌘⇧N" : "Ctrl+Shift+N"}`}</Tooltip>}
            class={pillBtn}
            onPress={() => props.onNewWindow?.()}
          >
            <Icon name="plus" size={11} tone="muted" />
            <Text class={`text-xs ${subtleInk}`}>{L("desktopShell.newWindow")}</Text>
          </View>
        </If>
      </View>
    </View>
  );
}
