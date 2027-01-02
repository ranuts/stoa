import { cleanup, Clipboard, computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  appServiceOf,
  CONNECTOR_CATALOG,
  filterConnectorCatalog,
  type ConnectorCatalogEntry,
} from "../../connectors";
import { resolveConnectorRuntime, type ConnectorRuntimeState } from "../../connector-registry";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { LOCAL_MODEL_MCP_TOOLS } from "../../mcp";
import { mcpServerId } from "../../mcp-registry";
import { parseEnvLines } from "../../mcp-stdio";
import { detectPlatform } from "../../platform";
import { Icon } from "../Icon";
import {
  CliIgnoresNote,
  ConfirmActionButton,
  SectionLabel,
  SettingsGroup,
  SettingsPageHeader,
  type SettingsModalProps,
} from "./shared";

export function connectorToolsText(
  locale: Locale,
  conn: { tools: unknown[]; leftOutTools?: number },
): string {
  const count = conn.tools.length;
  const text = conn.leftOutTools
    ? tr(locale, "connectors.toolsLeftOut", { count, left: conn.leftOutTools })
    : tr(locale, "connectors.toolsCount", { count });
  return count > LOCAL_MODEL_MCP_TOOLS
    ? `${text} · ${tr(locale, "connectors.localToolLimit", { count: LOCAL_MODEL_MCP_TOOLS })}`
    : text;
}

export function ConnectorsTab(props: SettingsModalProps) {
  const connectorSearch = signal("");
  const copiedHelperId = signal<string | null>(null);
  const searchKeyDraft = signal(props.searchApiKey());
  effect(() => {
    searchKeyDraft.set(props.searchApiKey());
  });
  const regNameDraft = signal("");
  const regTransport = signal<"http" | "stdio">("http");
  const regTargetDraft = signal("");
  const regArgsDraft = signal("");
  const regTokenDraft = signal("");
  const regEnvDraft = signal("");
  const regFormOpen = signal(false);
  // A Windows program only gets the variables set in Windows itself
  const canPassEnv = detectPlatform() !== "windows";
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const filteredConnectors = computed(() =>
    filterConnectorCatalog(CONNECTOR_CATALOG, connectorSearch(), props.desktop),
  );

  let copyHelperTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() =>
    cleanup(() => {
      if (copyHelperTimer) {
        clearTimeout(copyHelperTimer);
        copyHelperTimer = null;
      }
    }),
  );

  const copyHelper = (id: string, text: string) => {
    void Clipboard.writeText(text)
      .then(() => {
        copiedHelperId.set(id);
        if (copyHelperTimer) clearTimeout(copyHelperTimer);
        copyHelperTimer = setTimeout(() => {
          copyHelperTimer = null;
          if (copiedHelperId() === id) copiedHelperId.set(null);
        }, 1600);
      })
      .catch(() => undefined);
  };
  /** The listed apps have their own rows above, where those that are off can only be connected. */
  const ownServices = computed(() => {
    const services = props.mcpRegistryEntries?.() ?? [];
    const apps = new Set(CONNECTOR_CATALOG.map((app) => appServiceOf(app, services)));
    return services.filter((s) => !s.enabled || !apps.has(s));
  });
  const zh = () => props.locale() === "zh";
  const toolsText = (conn: { tools: unknown[]; leftOutTools?: number }) =>
    connectorToolsText(props.locale(), conn);

  const runtimeFor = (entry: ConnectorCatalogEntry): ConnectorRuntimeState =>
    resolveConnectorRuntime(entry, {
      chromeMcpConn: props.chromeMcpConn(),
      services: props.mcpRegistryEntries?.() ?? [],
      connections: props.mcpRegistryConns?.() ?? [],
      gmailSession: props.gmailSession?.() ?? null,
      simulatorEnabled: props.simulatorEnabled?.() ?? false,
      onToggleChromeMcp: props.onToggleChromeMcp,
      onToggleSimulator: props.onToggleSimulator,
      onConnectApp: props.onConnectApp,
      onDisconnectApp: (id) => {
        const service = props.mcpRegistryEntries?.().find((s) => s.id === id);
        // What the user wrote into mcp.json is only turned off
        if (service?.headers || service?.disabledTools?.length) props.onToggleMcpRegistryEntry?.(id);
        else props.onRemoveMcpRegistryEntry?.(id);
      },
      onToggleGmail: props.onToggleGmail,
      onCopyHelper: copyHelper,
      formatToolsCount: (count) => L("connectors.toolsCount", { count }),
      formatMcpTools: toolsText,
      labels: {
        connect: L("common.connect"),
        disconnect: L("common.disconnect"),
        connecting: L("remote.connectingShort"),
      },
    });

  return (
    <View class="flex-col gap-4">
      <SettingsPageHeader
        title={L("settings.tabIntegrations")}
      />
      <CliIgnoresNote locale={props.locale} cliName={props.cliName} />

      <View class="px-3 py-1.5 rounded-lg bg-background border border-border flex-row items-center gap-2">
        <Icon name="search" size={13} tone="muted" />
        <Input
          class="flex-1 text-sm text-foreground bg-transparent border-0 placeholder:text-muted-foreground"
          placeholder={L("connectors.searchPlaceholder")}
          value={connectorSearch()}
          onChange={(e) => connectorSearch.set(e.value)}
        />
        <If when={Boolean(connectorSearch())}>
          <View
            role="button"
            accessibilityLabel={L("connectors.clearSearch")}
            class="w-6 h-6 rounded-md items-center justify-center hover:bg-muted"
            onPress={() => connectorSearch.set("")}
          >
            <Text class="text-xs text-muted-foreground">×</Text>
          </View>
        </If>
      </View>

      <View class="flex-col gap-1.5">
        <SectionLabel id="connectors.title" title={L("connectors.title")} />
        <SettingsGroup>
          <Each of={filteredConnectors()} key={(e) => e.id}>
            {(entry, idx) => {
              const rt = computed(() => runtimeFor(entry()));
              return (
                <View
                  class={`${props.desktop ? "px-0" : "px-4"} py-3 flex-row items-center justify-between gap-3 ${
                    idx() > 0 ? "border-t border-border/60" : ""
                  }`}
                >
                  <View class="flex-row items-center gap-3 flex-1 min-w-0">
                    <View class="w-8 h-8 rounded-lg bg-muted items-center justify-center">
                      <Icon
                        name={entry().icon}
                        size={16}
                        tone={rt().connected ? "accent" : "foreground"}
                      />
                    </View>
                    <View class="flex-1 min-w-0">
                      <View class="flex-row items-center gap-1.5">
                        <Text class="text-sm font-medium text-foreground">{entry().name}</Text>
                        <If when={rt().connected}>
                          <View
                            class="w-1.5 h-1.5 rounded-full"
                            style={{ backgroundColor: "#28a948" }}
                          />
                        </If>
                      </View>
                      <Text
                        class="text-xs text-muted-foreground mt-0.5"
                        style={{ numberOfLines: 1 }}
                      >
                        {rt().statusText
                          ? `${rt().statusText} · ${zh() ? entry().descZh : entry().descEn}`
                          : zh()
                            ? entry().descZh
                            : entry().descEn}
                      </Text>
                      <If when={Boolean(rt().helperLabel)}>
                        <View
                          role="button"
                          class="mt-1 self-start active:scale-95 transition-all duration-150"
                          onPress={() => rt().onHelper()}
                        >
                          <Text class="text-xs text-accent">
                            {copiedHelperId() === entry().id
                              ? `✓ ${L("common.copied")}`
                              : `${rt().helperLabel} ↗`}
                          </Text>
                        </View>
                      </If>
                    </View>
                  </View>
                  <View
                    role="button"
                    class="px-3 py-1.5 rounded-lg border border-border/80 bg-background hover:bg-muted active:scale-95 transition-all duration-150"
                    onPress={() => rt().onAction()}
                  >
                    <Text
                      class={`text-xs font-medium ${
                        rt().connected ? "text-muted-foreground" : "text-foreground"
                      }`}
                    >
                      {rt().actionLabel}
                    </Text>
                  </View>
                </View>
              );
            }}
          </Each>
          <If when={filteredConnectors().length === 0}>
            <View class="px-4 py-6 items-center">
              <Text class="text-xs text-muted-foreground">{L("settings.noMatches")}</Text>
            </View>
          </If>
        </SettingsGroup>
      </View>

      <View class="flex-col gap-1.5">
        <SectionLabel id="searchApi.title" title={L("searchApi.title")} />
        <SettingsGroup padded class="flex-col gap-2.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="flex-1 min-w-0 text-xs text-muted-foreground">
              {L("searchApi.desc")}
            </Text>
            <If
              when={
                props.searchApiProvider() !== "none" &&
                props.searchApiKey().trim().length > 0
              }
            >
              <View class="px-1.5 py-0.5 rounded bg-muted flex-row items-center gap-1">
                <View
                  class="w-1.5 h-1.5 rounded-full"
                  style={{ backgroundColor: "#28a948" }}
                />
                <Text class="text-xs font-medium text-muted-foreground">
                  {L("searchApi.savedBadge")}
                </Text>
              </View>
            </If>
          </View>

          <View class="flex-row items-center gap-1 p-0.5 rounded-lg bg-muted self-start">
            {(["none", "tavily", "brave"] as const).map((prov) => {
              const active = () => props.searchApiProvider() === prov;
              const label = () =>
                prov === "none"
                  ? L("searchApi.none")
                  : prov === "tavily"
                    ? L("searchApi.tavily")
                    : L("searchApi.brave");
              return (
                <View
                  role="button"
                  class={`px-2.5 py-1 rounded-md transition-colors ${
                    active() ? "bg-background border border-border" : "hover:bg-background/50"
                  }`}
                  onPress={() => props.onSetSearchApiProvider(prov)}
                >
                  <Text
                    class={`text-xs ${
                      active() ? "font-medium text-foreground" : "text-muted-foreground"
                    }`}
                  >
                    {label()}
                  </Text>
                </View>
              );
            })}
          </View>

          <If when={props.searchApiProvider() !== "none"}>
            <View class="flex-row items-center gap-2">
              <Input
                class="flex-1 px-3 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground placeholder:text-muted-foreground"
                masked
                placeholder={L("searchApi.keyPlaceholder")}
                value={searchKeyDraft()}
                onChange={(e) => searchKeyDraft.set(e.value)}
              />
              <View
                role="button"
                class="px-3 py-1.5 rounded-lg bg-primary justify-center active:scale-95 transition-all duration-150"
                onPress={() => props.onSaveSearchApiKey(searchKeyDraft().trim())}
              >
                <Text class="text-xs font-medium text-primary-foreground">
                  {L("searchApi.save")}
                </Text>
              </View>
              <If when={props.searchApiKey().trim().length > 0}>
                <ConfirmActionButton
                  label={L("searchApi.clear")}
                  confirmLabel={L("common.clearShort")}
                  onConfirm={() => {
                    searchKeyDraft.set("");
                    props.onSaveSearchApiKey("");
                  }}
                />
              </If>
            </View>
          </If>
        </SettingsGroup>
      </View>

      <View class="flex-col gap-1.5">
        <SectionLabel id="mcpRegistry.title" title={L("mcpRegistry.title")} />
        <SettingsGroup padded class="flex-col gap-2.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="flex-1 min-w-0 text-xs text-muted-foreground">
              {L("mcpRegistry.subtitle")}
            </Text>
            <View
              role="button"
              class="px-2.5 py-1 rounded-lg bg-background border border-border hover:bg-muted"
              onPress={() => regFormOpen.update((v) => !v)}
            >
              <Text class="text-xs font-medium text-foreground">
                {regFormOpen() ? L("mcpRegistry.close") : L("mcpRegistry.addServer")}
              </Text>
            </View>
          </View>

          <If when={regFormOpen()}>
            <View class="rounded-lg bg-secondary border border-border p-3 flex-col gap-2">
              <View class="flex-row gap-1.5">
                {((props.desktop ? ["http", "stdio"] : ["http"]) as ReadonlyArray<"http" | "stdio">).map((trMode) => (
                  <View
                    role="button"
                    class={`px-2.5 py-1 rounded-md border ${
                      regTransport() === trMode
                        ? "bg-primary border-primary"
                        : "bg-background border-border"
                    }`}
                    onPress={() => regTransport.set(trMode)}
                  >
                    <Text
                      class={`text-xs font-medium ${
                        regTransport() === trMode ? "text-primary-foreground" : "text-foreground"
                      }`}
                    >
                      {L(trMode === "http" ? "mcpRegistry.byUrl" : "mcpRegistry.byCommand")}
                    </Text>
                  </View>
                ))}
              </View>
              <Input
                class="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground placeholder:text-muted-foreground"
                placeholder={L("mcpRegistry.namePlaceholder")}
                value={regNameDraft()}
                onChange={(e) => regNameDraft.set(e.value)}
              />
              <Input
                class="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground placeholder:text-muted-foreground"
                placeholder={
                  regTransport() === "http"
                    ? "https://mcp.example.com/mcp"
                    : L("mcpRegistry.cmdPlaceholder")
                }
                value={regTargetDraft()}
                onChange={(e) => regTargetDraft.set(e.value)}
              />
              <If when={regTransport() === "http"}>
                <Input
                  class="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground placeholder:text-muted-foreground"
                  masked
                  placeholder={L("mcpRegistry.tokenPlaceholder")}
                  value={regTokenDraft()}
                  onChange={(e) => regTokenDraft.set(e.value)}
                />
              </If>
              <If when={regTransport() === "stdio"}>
                <Input
                  class="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground placeholder:text-muted-foreground"
                  placeholder={L("mcpRegistry.argsPlaceholder")}
                  value={regArgsDraft()}
                  onChange={(e) => regArgsDraft.set(e.value)}
                />
                <If when={canPassEnv}>
                  <Input
                    class="w-full min-h-16 px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground placeholder:text-muted-foreground"
                    multiline
                    placeholder={L("mcpRegistry.envPlaceholder")}
                    value={regEnvDraft()}
                    onChange={(e) => regEnvDraft.set(e.value)}
                  />
                </If>
              </If>
              <View class="flex-row justify-end">
                <View
                  role="button"
                  class="px-3 py-1 rounded-lg bg-primary"
                  onPress={() => {
                    const name = regNameDraft().trim();
                    const target = regTargetDraft().trim();
                    if (!name || !target || !props.onAddMcpRegistryEntry) return;
                    const isCommand = regTransport() === "stdio";
                    const { env, badLine } = parseEnvLines(isCommand ? regEnvDraft() : "");
                    if (badLine) {
                      props.onNotice(L("mcpRegistry.envBadLine", { line: badLine }));
                      return;
                    }
                    const args =
                      isCommand
                        ? regArgsDraft()
                            .trim()
                            .split(/\s+/)
                            .filter(Boolean)
                        : undefined;
                    props.onAddMcpRegistryEntry({
                      id: mcpServerId(name),
                      name,
                      transport: regTransport(),
                      ...(regTransport() === "http"
                        ? { url: target, authToken: regTokenDraft().trim() || undefined }
                        : { command: target, args, env }),
                      enabled: true,
                    });
                    regNameDraft.set("");
                    regTargetDraft.set("");
                    regArgsDraft.set("");
                    regTokenDraft.set("");
                    regEnvDraft.set("");
                    regFormOpen.set(false);
                  }}
                >
                  <Text class="text-xs font-medium text-primary-foreground">
                    {L("mcpRegistry.saveConnect")}
                  </Text>
                </View>
              </View>
            </View>
          </If>

          <If when={ownServices().length === 0}>
            <Text class="text-xs text-muted-foreground">
              {L("mcpRegistry.empty")}
            </Text>
          </If>

          <Each of={ownServices()} key={(e) => e.id}>
            {(entry) => {
              const conn = () =>
                (props.mcpRegistryConns?.() ?? []).find((c) => c.id === entry().id);
              return (
                <View class="py-1.5 border-t border-border/60 flex-row items-center justify-between gap-2">
                  <View class="flex-1 min-w-0">
                    <Text class="text-xs font-medium text-foreground">
                      {entry().name} ·{" "}
                      {L(entry().transport === "http" ? "mcpRegistry.byUrl" : "mcpRegistry.byCommand")}
                    </Text>
                    <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {conn()?.status === "connected"
                        ? toolsText(conn()!)
                        : conn()?.status === "error"
                          ? (conn()!.error ?? "")
                          : entry().enabled
                            ? L("mcpRegistry.disconnected")
                            : L("mcpRegistry.disabled")}
                      {" · "}
                      {entry().url || `${entry().command ?? ""} ${(entry().args ?? []).join(" ")}`}
                    </Text>
                  </View>
                  <View class="flex-row items-center gap-1.5">
                    <View
                      role="button"
                      class="px-2 py-1 rounded-md bg-muted"
                      onPress={() => props.onToggleMcpRegistryEntry?.(entry().id)}
                    >
                      <Text class="text-xs text-foreground">
                        {entry().enabled ? L("mcpRegistry.disable") : L("mcpRegistry.enable")}
                      </Text>
                    </View>
                    <ConfirmActionButton
                      label={L("mcpRegistry.remove")}
                      confirmLabel={L("common.removeShort")}
                      accessibilityLabel={L("mcpRegistry.remove")}
                      onConfirm={() => props.onRemoveMcpRegistryEntry?.(entry().id)}
                    />
                  </View>
                </View>
              );
            }}
          </Each>
        </SettingsGroup>
      </View>
    </View>
  );
}
