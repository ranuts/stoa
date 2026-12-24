import { Clipboard, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { CLOUD_PROVIDERS, detectCloudProvider } from "../../cloud-presets";
import {
  CONNECTOR_CATALOG,
  filterConnectorCatalog,
  type ConnectorCatalogEntry,
} from "../../connectors";
import { DEFAULT_GATEWAY_URL } from "../../gateway";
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
  const expandedForm = signal<"mcp" | "cloud" | null>(null);
  const connectorSearch = signal("");
  const zh = () => props.locale() === "zh";

  const runtimeFor = (entry: ConnectorCatalogEntry): ConnectorRuntimeView => {
    switch (entry.id) {
      case "chrome": {
        const conn = props.chromeMcpConn();
        return {
          connected: Boolean(conn),
          statusText: conn ? `${conn.tools.length} tools` : "",
          actionLabel: conn ? (zh() ? "断开" : "Disconnect") : zh() ? "连接" : "Connect",
          onAction: () => props.onToggleChromeMcp(),
          helperLabel: "chrome://inspect/#remote-debugging",
          onHelper: () => {
            void Clipboard.writeText("chrome://inspect/#remote-debugging").then(() =>
              props.onNotice(
                zh()
                  ? "已复制调试地址，请在 Chrome 地址栏打开"
                  : "Copied chrome://inspect/#remote-debugging",
              ),
            );
          },
        };
      }
      case "context7": {
        const conn = props.mcpConn();
        const isC7 = Boolean(conn) && props.mcpUrl().includes("context7.com");
        return {
          connected: isC7,
          statusText: isC7 ? `${conn?.tools.length ?? 0} tools` : "",
          actionLabel: isC7 ? (zh() ? "已连接" : "Connected") : zh() ? "一键连接" : "Connect",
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
          actionLabel: running ? (zh() ? "停止" : "Stop") : zh() ? "启动" : "Start",
          onAction: () => props.onToggleGateway(),
          helperLabel: running ? DEFAULT_GATEWAY_URL : "",
          onHelper: () => {
            void Clipboard.writeText(DEFAULT_GATEWAY_URL).then(() =>
              props.onNotice(`Copied ${DEFAULT_GATEWAY_URL}`),
            );
          },
        };
      }
      case "mcp-custom": {
        const conn = props.mcpConn();
        const isCustom = Boolean(conn) && !props.mcpUrl().includes("context7.com");
        return {
          connected: isCustom,
          statusText: isCustom ? (conn?.serverName ?? "") : "",
          actionLabel: zh() ? "配置" : "Configure",
          onAction: () => expandedForm.set(expandedForm() === "mcp" ? null : "mcp"),
          helperLabel: "",
          onHelper: () => {},
        };
      }
      case "cloud": {
        const hasKey = Boolean(props.cloudConfig().apiKey);
        return {
          connected: hasKey,
          statusText: hasKey ? props.cloudConfig().model : "",
          actionLabel: zh() ? "配置" : "Configure",
          onAction: () => expandedForm.set(expandedForm() === "cloud" ? null : "cloud"),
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
          <Text class="text-[15px] font-medium text-foreground">
            {zh() ? "连接器与 MCP 目录" : "Connectors & MCP Directory"}
          </Text>
          <Text class="text-[11.5px] text-muted-foreground mt-0.5">
            {zh()
              ? "搜索并一键连接浏览器、实时文档、开发工具与自定义 MCP。"
              : "Search and connect browser, live docs, dev tools, and custom MCPs."}
          </Text>
        </View>
        <View
          role="button"
          class="px-2.5 py-1.5 rounded-[8px] bg-secondary border border-border hover:bg-muted/80 active:scale-[0.96] flex-row items-center gap-1 transition-all duration-150"
          onPress={() => expandedForm.set(expandedForm() === "mcp" ? null : "mcp")}
        >
          <Icon name="plus" size={12} tone="foreground" />
          <Text class="text-[11.5px] font-medium text-foreground">
            {zh() ? "自定义 MCP" : "Custom MCP"}
          </Text>
        </View>
      </View>

      {/* Live Search Bar */}
      <View class="px-3 py-1.5 rounded-[10px] bg-card border border-border flex-row items-center gap-2">
        <Icon name="search" size={13} tone="muted" />
        <Input
          class="flex-1 text-[12.5px] text-foreground bg-transparent border-0"
          placeholder={
            zh()
              ? "搜索连接器、MCP（如 Chrome、Context7、Gateway）…"
              : "Search connectors & MCPs (Chrome, Context7, Gateway)…"
          }
          value={connectorSearch()}
          onChange={(e) => connectorSearch.set(e.value)}
        />
        <If when={Boolean(connectorSearch())}>
          <View
            role="button"
            accessibilityLabel={zh() ? "清除搜索" : "Clear search"}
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
              {zh() ? "连接自定义 Streamable HTTP MCP" : "Connect Custom Streamable HTTP MCP"}
            </Text>
            <View
              role="button"
              accessibilityLabel={zh() ? "关闭 MCP 配置" : "Close MCP form"}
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

      {/* Inline Cloud API Form */}
      <If when={expandedForm() === "cloud"}>
        <View class="rounded-[12px] bg-secondary/70 border border-border p-3.5 flex-col gap-2.5">
          <View class="flex-row items-center justify-between">
            <Text class="text-[12.5px] font-medium text-foreground">
              {zh() ? "配置云端模型 API（系统 Keychain 加密）" : "Cloud Model API (OS Keychain)"}
            </Text>
            <View
              role="button"
              accessibilityLabel={zh() ? "关闭云端配置" : "Close Cloud form"}
              class="w-6 h-6 rounded-md items-center justify-center hover:bg-muted"
              onPress={() => expandedForm.set(null)}
            >
              <Text class="text-[12px] text-muted-foreground">×</Text>
            </View>
          </View>
          {/* One-Click Flagship Cloud Provider Presets */}
          <View class="flex-row flex-wrap gap-1.5">
            <Each of={CLOUD_PROVIDERS}>
              {(prov) => {
                const active = () =>
                  detectCloudProvider(props.cloudConfig().baseUrl)?.id === prov().id;
                return (
                  <View
                    role="button"
                    class={`px-2.5 py-1 rounded-[8px] border transition-colors ${
                      active()
                        ? "bg-primary border-primary"
                        : "bg-card border-border hover:bg-muted/80"
                    }`}
                    onPress={() =>
                      props.onCloudConfigChange({
                        baseUrl: prov().baseUrl,
                        model: prov().model,
                      })
                    }
                  >
                    <Text
                      class={`text-[11.5px] font-medium ${
                        active() ? "text-primary-foreground" : "text-foreground"
                      }`}
                    >
                      {prov().label}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>
          <Input
            class="w-full px-3 py-1.5 rounded-[8px] bg-background border border-input text-[12px] text-foreground"
            placeholder="https://api.deepseek.com"
            value={props.cloudConfig().baseUrl}
            onChange={(e) => props.onCloudConfigChange({ baseUrl: e.value })}
          />
          <View class="flex-row gap-2">
            <Input
              class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-input text-[12px] text-foreground"
              placeholder="deepseek-chat / gpt-4o / claude-sonnet-4"
              value={props.cloudConfig().model}
              onChange={(e) => props.onCloudConfigChange({ model: e.value })}
            />
            <Input
              class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-input text-[12px] text-foreground"
              placeholder={detectCloudProvider(props.cloudConfig().baseUrl)?.keyPlaceholder ?? "sk-..."}
              masked
              value={props.cloudConfig().apiKey}
              onChange={(e) => props.onCloudConfigChange({ apiKey: e.value })}
            />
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
                      <View role="button" class="mt-1 self-start" onPress={() => rt().onHelper()}>
                        <Text class="text-[10.5px] text-accent">{rt().helperLabel} ↗</Text>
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
    </View>
  );
}
