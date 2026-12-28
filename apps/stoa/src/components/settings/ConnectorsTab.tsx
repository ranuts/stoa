import { Clipboard, computed, effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  CONNECTOR_CATALOG,
  filterConnectorCatalog,
  type ConnectorCatalogEntry,
} from "../../connectors";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { LOCAL_MODEL_MCP_TOOLS } from "../../mcp";
import { mcpServerId } from "../../mcp-registry";
import { parseEnvLines } from "../../mcp-stdio";
import { detectPlatform } from "../../platform";
import { Icon } from "../Icon";
import {
  ConfirmActionButton,
  SectionLabel,
  SettingsPageHeader,
  type SettingsModalProps,
} from "./shared";

interface ConnectorRuntimeView {
  connected: boolean;
  statusText: string;
  actionLabel: string;
  onAction: () => void;
  helperLabel: string;
  onHelper: () => void;
}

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

  const copyHelper = (id: string, text: string) => {
    void Clipboard.writeText(text).then(() => {
      copiedHelperId.set(id);
      setTimeout(() => {
        if (copiedHelperId() === id) copiedHelperId.set(null);
      }, 1600);
    });
  };
  const zh = () => props.locale() === "zh";
  const toolsText = (conn: { tools: unknown[]; leftOutTools?: number }) =>
    connectorToolsText(props.locale(), conn);

  const runtimeFor = (entry: ConnectorCatalogEntry): ConnectorRuntimeView => {
    switch (entry.id) {
      case "chrome": {
        const conn = props.chromeMcpConn();
        return {
          connected: Boolean(conn),
          statusText: conn ? L("connectors.toolsCount", { count: conn.tools.length }) : "",
          actionLabel: conn ? L("common.disconnect") : L("common.connect"),
          onAction: () => props.onToggleChromeMcp(),
          helperLabel: "chrome://inspect/#remote-debugging",
          onHelper: () => copyHelper("chrome", "chrome://inspect/#remote-debugging"),
        };
      }
      case "github": {
        const conn = props.mcpConn();
        const isGh = Boolean(conn) && props.mcpUrl().toLowerCase().includes("github");
        return {
          connected: isGh,
          statusText: isGh && conn ? toolsText(conn) : "",
          actionLabel: isGh ? L("common.connected") : L("common.connect"),
          onAction: () => {
            props.onConnectMcp(entry.defaultMcpUrl ?? "https://api.githubcopilot.com/mcp/");
          },
          helperLabel: "",
          onHelper: () => {},
        };
      }
      case "gmail": {
        const gm = props.gmailSession?.() ?? null;
        return {
          connected: Boolean(gm),
          statusText: gm
            ? `${gm.email || "Google Gmail"} · ${L("connectors.toolsCount", { count: 3 })}`
            : "",
          actionLabel: gm ? L("common.disconnect") : L("common.connect"),
          onAction: () => {
            props.onToggleGmail?.();
          },
          helperLabel: "",
          onHelper: () => {},
        };
      }
      default: {
        const conn = props.mcpConn();
        const isC7 = Boolean(conn) && props.mcpUrl().includes("context7.com");
        return {
          connected: isC7,
          statusText: isC7 && conn ? toolsText(conn) : "",
          actionLabel: isC7 ? L("common.connected") : L("common.connect"),
          onAction: () => {
            props.onConnectMcp(entry.defaultMcpUrl ?? "https://mcp.context7.com/mcp");
          },
          helperLabel: "",
          onHelper: () => {},
        };
      }
    }
  };

  return (
    <View class="flex-col gap-4">
      <SettingsPageHeader
        title={L("settings.tabIntegrations")}
      />

      <View class="px-3 py-1.5 rounded-2xl bg-secondary flex-row items-center gap-2">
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
        <View class="rounded-2xl bg-secondary">
          <Each of={filteredConnectors()} key={(e) => e.id}>
            {(entry, idx) => {
              const rt = computed(() => runtimeFor(entry()));
              return (
                <View
                  class={`px-4 py-3 flex-row items-center justify-between gap-3 ${
                    idx() > 0 ? "border-t border-border/60" : ""
                  }`}
                >
                  <View class="flex-row items-center gap-3 flex-1 min-w-0">
                    <View class="w-9 h-9 rounded-xl bg-background items-center justify-center">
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
        </View>
      </View>

      <View class="flex-col gap-1.5">
        <SectionLabel id="searchApi.title" title={L("searchApi.title")} />
        <View class="rounded-2xl bg-secondary p-4 flex-col gap-2.5">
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
              <View class="px-1.5 py-0.5 rounded-full bg-background flex-row items-center gap-1">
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

          <View class="flex-row items-center gap-1.5 p-0.5 rounded-lg bg-foreground/5 self-start">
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
                  class={`px-2.5 py-1 rounded-md transition-all duration-150 ${
                    active() ? "bg-background shadow-xs" : "hover:bg-background/50"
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
                  confirmLabel={L("common.confirmDelete")}
                  onConfirm={() => {
                    searchKeyDraft.set("");
                    props.onSaveSearchApiKey("");
                  }}
                />
              </If>
            </View>
          </If>
        </View>
      </View>

      <View class="flex-col gap-1.5">
        <SectionLabel id="mcpRegistry.title" title={L("mcpRegistry.title")} />
        <View class="rounded-2xl bg-secondary p-4 flex-col gap-2.5">
          <View class="flex-row items-center justify-between gap-2">
            <Text class="flex-1 min-w-0 text-xs text-muted-foreground">
              {L("mcpRegistry.subtitle")}
            </Text>
            <View
              role="button"
              class="px-2.5 py-1 rounded-lg bg-background border border-border/80 hover:bg-muted"
              onPress={() => regFormOpen.update((v) => !v)}
            >
              <Text class="text-xs font-medium text-foreground">
                {regFormOpen() ? L("mcpRegistry.close") : L("mcpRegistry.addServer")}
              </Text>
            </View>
          </View>

          <If when={regFormOpen()}>
            <View class="rounded-lg bg-background p-2.5 flex-col gap-2">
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

          <If when={(props.mcpRegistryEntries?.() ?? []).length === 0}>
            <Text class="text-xs text-muted-foreground">
              {L("mcpRegistry.empty")}
            </Text>
          </If>

          <Each of={props.mcpRegistryEntries?.() ?? []} key={(e) => e.id}>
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
                      confirmLabel={L("common.deleteShort")}
                      accessibilityLabel={L("mcpRegistry.remove")}
                      onConfirm={() => props.onRemoveMcpRegistryEntry?.(entry().id)}
                    />
                  </View>
                </View>
              );
            }}
          </Each>
        </View>
      </View>
    </View>
  );
}
