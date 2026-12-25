import { Clipboard, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  CONNECTOR_CATALOG,
  filterConnectorCatalog,
  type ConnectorCatalogEntry,
} from "../../connectors";
import { DEFAULT_GATEWAY_URL } from "../../gateway";
import { tr, type I18nKey } from "../../i18n";
import { Icon } from "../Icon";
import type { SettingsModalProps } from "./shared";

interface ConnectorRuntimeView {
  connected: boolean;
  statusText: string;
  actionLabel: string;
  onAction: () => void;
  helperLabel: string;
  onHelper: () => void;
}

export function ConnectorsTab(props: SettingsModalProps) {
  const expandedForm = signal<"mcp" | null>(null);
  const connectorSearch = signal("");
  const copiedHelperId = signal<string | null>(null);
  const searchKeyDraft = signal(props.searchApiKey());
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const copyHelper = (id: string, text: string) => {
    void Clipboard.writeText(text).then(() => {
      copiedHelperId.set(id);
      setTimeout(() => {
        if (copiedHelperId() === id) copiedHelperId.set(null);
      }, 1600);
    });
  };
  const zh = () => props.locale() === "zh";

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
      case "context7": {
        const conn = props.mcpConn();
        const isC7 = Boolean(conn) && props.mcpUrl().includes("context7.com");
        return {
          connected: isC7,
          statusText: isC7 ? L("connectors.toolsCount", { count: conn?.tools.length ?? 0 }) : "",
          actionLabel: isC7 ? L("common.connected") : L("common.connect"),
          onAction: () => {
            props.onMcpUrlChange(entry.defaultMcpUrl ?? "https://mcp.context7.com/mcp");
            setTimeout(() => props.onConnectMcp(), 20);
          },
          helperLabel: "",
          onHelper: () => {},
        };
      }
      case "gateway": {
        const running = props.gatewayRunning();
        return {
          connected: running,
          statusText: running ? ":11435" : "",
          actionLabel: running ? L("common.stop") : L("common.start"),
          onAction: () => props.onToggleGateway(),
          helperLabel: running ? DEFAULT_GATEWAY_URL : "",
          onHelper: () => copyHelper("gateway", DEFAULT_GATEWAY_URL),
        };
      }
      case "mcp-custom": {
        const conn = props.mcpConn();
        const isCustom = Boolean(conn) && !props.mcpUrl().includes("context7.com");
        return {
          connected: isCustom,
          statusText: isCustom ? (conn?.serverName ?? "") : "",
          actionLabel: L("common.configure"),
          onAction: () => expandedForm.set(expandedForm() === "mcp" ? null : "mcp"),
          helperLabel: "",
          onHelper: () => {},
        };
      }
    }
  };

  return (
    <View class="flex-col gap-3.5">
      <View class="flex-row items-center justify-between gap-2">
        <View>
          <Text class="text-[15px] font-medium text-foreground">{L("connectors.title")}</Text>
          <Text class="text-[11.5px] text-muted-foreground mt-0.5">
            {L("connectors.subtitle")}
          </Text>
        </View>
        <View
          role="button"
          class="px-2.5 py-1.5 rounded-[8px] bg-secondary border border-border hover:bg-muted/80 active:scale-[0.96] flex-row items-center gap-1 transition-all duration-150"
          onPress={() => expandedForm.set(expandedForm() === "mcp" ? null : "mcp")}
        >
          <Icon name="plus" size={12} tone="foreground" />
          <Text class="text-[11.5px] font-medium text-foreground">
            {L("connectors.customMcpBtn")}
          </Text>
        </View>
      </View>

      {/* Live Search Bar */}
      <View class="px-3 py-1.5 rounded-[10px] bg-card border border-border flex-row items-center gap-2">
        <Icon name="search" size={13} tone="muted" />
        <Input
          class="flex-1 text-[12.5px] text-foreground bg-transparent border-0"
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
            <Text class="text-[12px] text-muted-foreground">×</Text>
          </View>
        </If>
      </View>

      {/* Inline Custom MCP Form */}
      <If when={expandedForm() === "mcp"}>
        <View class="rounded-[12px] bg-secondary/70 border border-border p-3.5 flex-col gap-2">
          <View class="flex-row items-center justify-between">
            <Text class="text-[12.5px] font-medium text-foreground">
              {L("connectors.customMcpTitle")}
            </Text>
            <View
              role="button"
              accessibilityLabel={L("connectors.closeForm")}
              class="w-6 h-6 rounded-md items-center justify-center hover:bg-muted"
              onPress={() => expandedForm.set(null)}
            >
              <Text class="text-[12px] text-muted-foreground">×</Text>
            </View>
          </View>
          <View class="flex-row gap-2">
            <Input
              class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-border text-[12px] text-foreground"
              placeholder="https://mcp.context7.com/mcp"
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
        </View>
      </If>

      {/* Declarative Connector Catalog */}
      <View class="flex-col gap-2">
        <Each of={filterConnectorCatalog(CONNECTOR_CATALOG, connectorSearch(), props.desktop)}>
          {(entry) => {
            const rt = () => runtimeFor(entry());
            return (
              <View class="rounded-[12px] bg-card border border-border px-3.5 py-3 flex-row items-center justify-between gap-3 hover:border-foreground/20 transition-colors">
                <View class="flex-row items-center gap-3 flex-1 min-w-0">
                  <View class="w-9 h-9 rounded-[10px] bg-secondary border border-border items-center justify-center">
                    <Icon
                      name={entry().icon}
                      size={16}
                      tone={rt().connected ? "accent" : "foreground"}
                    />
                  </View>
                  <View class="flex-1 min-w-0">
                    <View class="flex-row items-center gap-1.5">
                      <Text class="text-[13px] font-medium text-foreground">{entry().name}</Text>
                      <View class="px-1.5 py-0.5 rounded-[6px] bg-secondary border border-border">
                        <Text class="text-[10px] text-muted-foreground">{entry().badge}</Text>
                      </View>
                      <If when={rt().connected}>
                        <View
                          class="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: "#28a948" }}
                        />
                      </If>
                    </View>
                    <Text
                      class="text-[11.5px] text-muted-foreground mt-0.5"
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
                        class="mt-1 self-start active:scale-[0.97] transition-all duration-150"
                        onPress={() => rt().onHelper()}
                      >
                        <Text class="text-[10.5px] text-accent">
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
                  class={`px-3 py-1.5 rounded-[8px] border active:scale-[0.96] transition-all duration-150 ${
                    rt().connected
                      ? "bg-secondary border-border hover:bg-muted/80"
                      : "bg-primary border-primary hover:opacity-90"
                  }`}
                  onPress={() => rt().onAction()}
                >
                  <Text
                    class={`text-[11.5px] font-medium ${
                      rt().connected ? "text-foreground" : "text-primary-foreground"
                    }`}
                  >
                    {rt().actionLabel}
                  </Text>
                </View>
              </View>
            );
          }}
        </Each>
      </View>

      {/* Optional Cloud Search API (Tavily / Brave) — zero macOS permission alternative */}
      <View class="rounded-[12px] bg-card border border-border p-3.5 flex-col gap-2.5 mt-1">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-1 min-w-0">
            <View class="flex-row items-center gap-2">
              <Text class="text-[13px] font-medium text-foreground">
                {L("searchApi.title")}
              </Text>
              <If
                when={
                  props.searchApiProvider() !== "none" &&
                  props.searchApiKey().trim().length > 0
                }
              >
                <View class="px-1.5 py-0.5 rounded-full bg-secondary flex-row items-center gap-1">
                  <View
                    class="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: "#28a948" }}
                  />
                  <Text class="text-[10.5px] font-medium text-muted-foreground">
                    {L("searchApi.savedBadge")}
                  </Text>
                </View>
              </If>
            </View>
            <Text class="text-[11.5px] text-muted-foreground mt-0.5">
              {L("searchApi.desc")}
            </Text>
          </View>
        </View>

        <View class="flex-row items-center gap-1.5 p-1 rounded-[9px] bg-secondary border border-border self-start">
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
                class={`px-2.5 py-1 rounded-[7px] transition-all duration-150 ${
                  active() ? "bg-card shadow-xs" : "hover:bg-card/55"
                }`}
                onPress={() => props.onSetSearchApiProvider(prov)}
              >
                <Text
                  class={`text-[11.5px] ${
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
              class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-border text-[12px] text-foreground"
              placeholder={L("searchApi.keyPlaceholder")}
              value={searchKeyDraft()}
              onChange={(e) => searchKeyDraft.set(e.value)}
            />
            <View
              role="button"
              class="px-3 py-1.5 rounded-[8px] bg-primary justify-center active:scale-[0.96] transition-all duration-150"
              onPress={() => props.onSaveSearchApiKey(searchKeyDraft().trim())}
            >
              <Text class="text-[11.5px] font-medium text-primary-foreground">
                {L("searchApi.save")}
              </Text>
            </View>
            <If when={props.searchApiKey().trim().length > 0}>
              <View
                role="button"
                class="px-2.5 py-1.5 rounded-[8px] bg-secondary border border-border hover:bg-muted justify-center active:scale-[0.96] transition-all duration-150"
                onPress={() => {
                  searchKeyDraft.set("");
                  props.onSaveSearchApiKey("");
                }}
              >
                <Text class="text-[11.5px] text-muted-foreground">
                  {L("searchApi.clear")}
                </Text>
              </View>
            </If>
          </View>
        </If>
      </View>
    </View>
  );
}
