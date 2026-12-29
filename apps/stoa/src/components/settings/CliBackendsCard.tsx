import { Clipboard, effect, lifecycle, signal, Text, untracked, View } from "nsh";
import { CLI_AGENT_DEFINITIONS, detectedCliAgents, type DetectedCliAgent } from "../../cli-backend";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { refreshCliStatus } from "../../store/cli-status";
import type { CloudConfig, RouteTarget } from "../../types";

/** Often enough to notice a sign-in at once; every scan starts a dozen programs. */
const SIGN_IN_MIN_AGE_MS = 5_000;

const needsSignIn = (cli: DetectedCliAgent) => cli.installed && cli.authStatus === "needs_login";

export interface CliBackendsCardProps {
  desktop: boolean;
  active: () => boolean;
  locale: () => Locale;
  routeTarget: () => RouteTarget;
  cloudConfig: () => CloudConfig;
  onSaveProviderUrl: (providerId: string, baseUrl: string) => void;
  onSaveProviderKey: (providerId: string, apiKey: string) => void;
  onSetProviderModels: (providerId: string, models: string[]) => void;
  onActivateCloudModel: (providerId: string, baseUrl: string, model: string) => void;
  onNotice: (msg: string) => void;
  refresh?: (opts?: { minAgeMs?: number }) => Promise<DetectedCliAgent[]>;
}

export function CliBackendsCard(props: CliBackendsCardProps) {
  const refresh = props.refresh ?? refreshCliStatus;
  const scanningClis = signal<boolean>(false);
  const detectedClis = () => detectedCliAgents() ?? [];
  let cliAutoScanned = false;

  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const zh = () => props.locale() === "zh";

  const handleDetectClis = async (silent = false) => {
    if (scanningClis()) return;
    scanningClis.set(true);
    try {
      const found = await refresh();
      if (!silent) {
        const readyCount = found.filter((c) => c.authStatus === "ready").length;
        const installedCount = found.filter((c) => c.installed).length;
        props.onNotice(
          installedCount > 0
            ? L("models.cliScanSummary", { installed: installedCount, ready: readyCount })
            : L("models.cliScanNone"),
        );
      }
    } finally {
      scanningClis.set(false);
    }
  };

  effect(() => {
    if (props.desktop && props.active() && !cliAutoScanned) {
      cliAutoScanned = true;
      void handleDetectClis(true);
    }
  });

  // The user signs in elsewhere and comes back
  effect(() => {
    if (!props.desktop || lifecycle() !== "active") return;
    if (!untracked(detectedClis).some(needsSignIn)) return;
    void refresh({ minAgeMs: SIGN_IN_MIN_AGE_MS }).catch(() => undefined);
  });

  const handleCopySignIn = (cli: DetectedCliAgent) => {
    void Clipboard.writeText(cli.loginCmd).then(() =>
      props.onNotice(L("models.cliSignInCopied", { cmd: cli.loginCmd })),
    );
  };

  const handleConnectCliAgent = (cli: DetectedCliAgent) => {
    const def = CLI_AGENT_DEFINITIONS[cli.id];
    const providerId = def?.providerId ?? cli.providerId;
    const baseUrl = def?.baseUrl ?? cli.baseUrl;
    const defaultModel = def?.defaultModel ?? cli.defaultModel;
    const models = cli.discoveredModels.length > 0 ? cli.discoveredModels : (def?.models ?? [defaultModel]);
    props.onSaveProviderUrl(providerId, baseUrl);
    props.onSaveProviderKey(providerId, "cli-session");
    props.onSetProviderModels(providerId, models);
    props.onActivateCloudModel(providerId, baseUrl, models[0] ?? defaultModel);
    props.onNotice(L("models.cliConnected", { name: zh() ? cli.labelZh : cli.label }));
  };

  return (
    <View class="rounded-2xl bg-secondary p-3.5 flex-col gap-2.5">
      <View class="flex-row items-center justify-between gap-2">
        <View class="flex-1 min-w-0">
          <Text class="text-sm font-semibold text-foreground">{L("models.cliBackendsTitle")}</Text>
          <Text class="text-xs text-muted-foreground mt-0.5">{L("models.cliBackendsDesc")}</Text>
        </View>
        <View
          role="button"
          class="px-3 py-1.5 rounded-lg bg-primary hover:opacity-90 active:scale-95 transition-all"
          onPress={() => void handleDetectClis()}
        >
          <Text class="text-xs font-medium text-primary-foreground">
            {scanningClis() ? L("models.scanningBtn") : L("models.cliScanBtn")}
          </Text>
        </View>
      </View>
      <If when={detectedClis().length > 0}>
        <View class="flex-col gap-1.5 pt-1 border-t border-border/60">
          <Each of={detectedClis()} key={(c) => c.id}>
            {(cli) => {
              const cliBaseUrl = () => CLI_AGENT_DEFINITIONS[cli().id]?.baseUrl ?? cli().baseUrl;
              const isActiveCli = () =>
                props.routeTarget() === "cloud" &&
                props.cloudConfig().baseUrl === cliBaseUrl();
              const isReady = () => cli().authStatus === "ready";
              const needsLogin = () => needsSignIn(cli());
              const dotClass = () =>
                isReady()
                  ? "bg-emerald-500"
                  : needsLogin()
                    ? "bg-amber-500"
                    : "bg-muted-foreground/50";
              const statusBadgeText = () =>
                isReady()
                  ? L("models.cliStatusReady")
                  : needsLogin()
                    ? L("models.cliStatusNeedsLogin")
                    : cli().installed
                      ? L("models.cliStatusInstalled")
                      : L("models.cliStatusNotInstalled");
              const subtitleText = () => {
                if (!cli().installed) return cli().installCmd;
                const parts: string[] = [];
                if (cli().version) parts.push(cli().version);
                if (needsLogin()) parts.push(L("models.cliLoginPrompt"));
                else if (cli().accountLabel) parts.push(cli().accountLabel!);
                if (!needsLogin() && cli().discoveredModels.length > 0) {
                  parts.push(L("models.cliModelCount", { count: cli().discoveredModels.length }));
                }
                return parts.join(" · ");
              };

              return (
                <View class="px-2.5 py-2 rounded-lg bg-background flex-row items-center justify-between gap-2">
                  <View class="flex-row items-center gap-2 flex-1 min-w-0">
                    <View
                      class={`w-2 h-2 rounded-full shrink-0 ${dotClass()}`}
                    />
                    <View class="flex-1 min-w-0">
                      <View class="flex-row items-center gap-1.5">
                        <Text
                          class="shrink min-w-0 text-xs font-medium text-foreground"
                          style={{ numberOfLines: 1 }}
                        >
                          {zh() ? cli().labelZh : cli().label}
                        </Text>
                        <View
                          class={`shrink-0 px-1.5 py-0.5 rounded ${
                            isReady()
                              ? "bg-emerald-500/15"
                              : needsLogin()
                                ? "bg-amber-500/15"
                                : "bg-muted"
                          }`}
                        >
                          <Text
                            class={`text-xs font-medium ${
                              isReady()
                                ? "text-emerald-600 dark:text-emerald-400"
                                : needsLogin()
                                  ? "text-amber-600 dark:text-amber-400"
                                  : "text-muted-foreground"
                            }`}
                          >
                            {statusBadgeText()}
                          </Text>
                        </View>
                        <If when={cli().transport === "acp"}>
                          <View class="shrink-0 px-1.5 py-0.5 rounded bg-accent/15">
                            <Text class="text-xs font-medium text-accent">ACP</Text>
                          </View>
                        </If>
                        <If when={cli().installed && cli().transport === "cli" && Boolean(cli().acpAdapterInstallCmd)}>
                          <View
                            role="button"
                            class="shrink-0 px-1.5 py-0.5 rounded bg-muted hover:bg-border/60 active:scale-95"
                            onPress={() => {
                              const cmd = cli().acpAdapterInstallCmd;
                              if (!cmd) return;
                              void Clipboard.writeText(cmd).then(() =>
                                props.onNotice(L("connectors.copiedGatewayUrl", { url: cmd })),
                              );
                            }}
                          >
                            <Text class="text-xs text-muted-foreground">+ ACP</Text>
                          </View>
                        </If>
                      </View>
                      <Text
                        class="text-xs text-muted-foreground mt-0.5"
                        style={{ numberOfLines: needsLogin() ? 3 : 1 }}
                      >
                        {subtitleText()}
                      </Text>
                    </View>
                  </View>
                  <View class="flex-row items-center gap-1.5 shrink-0">
                    <If when={!isReady() && !needsLogin()}>
                      <View
                        role="button"
                        class="px-2 py-1 rounded-md bg-background border border-border/80 hover:bg-muted/80 active:scale-95"
                        onPress={() => {
                          const cmd = cli().installed ? cli().loginCmd : cli().installCmd;
                          void Clipboard.writeText(cmd).then(() =>
                            props.onNotice(L("connectors.copiedGatewayUrl", { url: cmd })),
                          );
                        }}
                      >
                        <Text class="text-xs text-foreground">
                          {cli().installed ? L("models.cliCopyLogin") : L("models.cliCopyInstall")}
                        </Text>
                      </View>
                    </If>
                    <If when={needsLogin()}>
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-md bg-primary hover:opacity-90 active:scale-95"
                        onPress={() => handleCopySignIn(cli())}
                      >
                        <Text class="text-xs font-medium text-primary-foreground">
                          {L("models.cliCopyLogin")}
                        </Text>
                      </View>
                    </If>
                    <If when={cli().installed && !needsLogin()}>
                      <View
                        role="button"
                        class={`px-2.5 py-1 rounded-md active:scale-95 ${
                          isActiveCli()
                            ? "bg-emerald-600"
                            : isReady()
                              ? "bg-primary"
                              : "bg-secondary border border-border"
                        }`}
                        onPress={() => handleConnectCliAgent(cli())}
                      >
                        <Text
                          class={`text-xs font-medium ${
                            isActiveCli() || isReady()
                              ? "text-primary-foreground"
                              : "text-muted-foreground"
                          }`}
                        >
                          {isActiveCli() ? L("common.connected") : L("common.connect")}
                        </Text>
                      </View>
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </If>
    </View>
  );
}
