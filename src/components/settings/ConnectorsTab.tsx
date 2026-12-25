import { Clipboard, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import {
  CONNECTOR_CATALOG,
  filterConnectorCatalog,
  type ConnectorCatalogEntry,
} from "../../connectors";
import { DEFAULT_MCP_SERVER_URL, getMobilePairingLink } from "../../gateway";
import { tr, type I18nKey } from "../../i18n";
import { loadCloudApiKeySecure, saveCloudApiKeySecure } from "../../keychain";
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
  const expandedForm = signal<"mcp" | "github" | "gmail" | null>(null);
  const connectorSearch = signal("");
  const copiedHelperId = signal<string | null>(null);
  const searchKeyDraft = signal(props.searchApiKey());
  const mcpUrlDraft = signal(props.mcpUrl());
  const mcpTokenDraft = signal("");
  const regNameDraft = signal("");
  const regTransport = signal<"http" | "stdio">("http");
  const regTargetDraft = signal("");
  const regArgsDraft = signal("");
  const regFormOpen = signal(false);
  const pairLinkDraft = signal("");
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const openConnectorForm = (kind: "mcp" | "github" | "gmail", defaultUrl: string) => {
    if (expandedForm() === kind) {
      expandedForm.set(null);
      return;
    }
    expandedForm.set(kind);
    mcpUrlDraft.set(kind === "mcp" ? props.mcpUrl() || defaultUrl : defaultUrl);
    mcpTokenDraft.set("");
    void loadCloudApiKeySecure(`mcp-${kind}`).then((saved) => {
      if (expandedForm() === kind && saved) mcpTokenDraft.set(saved);
    });
  };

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
      case "github": {
        const conn = props.mcpConn();
        const isGh = Boolean(conn) && props.mcpUrl().toLowerCase().includes("github");
        return {
          connected: isGh,
          statusText: isGh ? L("connectors.toolsCount", { count: conn?.tools.length ?? 0 }) : "",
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
      case "context7": {
        const conn = props.mcpConn();
        const isC7 = Boolean(conn) && props.mcpUrl().includes("context7.com");
        return {
          connected: isC7,
          statusText: isC7 ? L("connectors.toolsCount", { count: conn?.tools.length ?? 0 }) : "",
          actionLabel: isC7 ? L("common.connected") : L("common.connect"),
          onAction: () => {
            props.onConnectMcp(entry.defaultMcpUrl ?? "https://mcp.context7.com/mcp");
          },
          helperLabel: "",
          onHelper: () => {},
        };
      }
      case "gateway": {
        const running = props.gatewayRunning();
        const pairLink = running ? getMobilePairingLink() : null;
        return {
          connected: running,
          statusText: running ? ":11435 · API + Mobile" : "",
          actionLabel: running ? L("common.stop") : L("common.start"),
          onAction: () => props.onToggleGateway(),
          helperLabel: pairLink
            ? zh()
              ? "复制手机配对链接"
              : "Copy Mobile Pair Link"
            : running
              ? DEFAULT_MCP_SERVER_URL
              : "",
          onHelper: () => copyHelper("gateway", pairLink || DEFAULT_MCP_SERVER_URL),
        };
      }
      case "mcp-custom": {
        const conn = props.mcpConn();
        const urlLower = props.mcpUrl().toLowerCase();
        const isCustom =
          Boolean(conn) &&
          !urlLower.includes("context7.com") &&
          !urlLower.includes("github") &&
          !urlLower.includes("gmail");
        return {
          connected: isCustom,
          statusText: isCustom ? (conn?.serverName ?? "") : "",
          actionLabel: L("common.configure"),
          onAction: () => openConnectorForm("mcp", props.mcpUrl()),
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
          onPress={() => openConnectorForm("mcp", props.mcpUrl())}
        >
          <Icon name="plus" size={12} tone="foreground" />
          <Text class="text-[11.5px] font-medium text-foreground">
            {L("connectors.customMcpBtn")}
          </Text>
        </View>
      </View>

      {/* Mobile Companion -> Desktop Stoa Pairing Card */}
      <If when={!props.desktop}>
        <View class="rounded-[12px] bg-secondary/70 border border-border p-3.5 flex-col gap-2">
          <View class="flex-row items-center justify-between">
            <View class="flex-row items-center gap-2">
              <Icon name="terminal" size={14} tone="foreground" />
              <Text class="text-[13px] font-medium text-foreground">
                {zh() ? "桌面端 Stoa 远程执行" : "Desktop Stoa Remote Bridge"}
              </Text>
              <If when={Boolean(props.remoteDesktop?.())}>
                <View
                  class="w-2 h-2 rounded-full"
                  style={{ backgroundColor: props.remoteConnected?.() ? "#28a948" : "#d97706" }}
                />
              </If>
            </View>
            <If when={Boolean(props.remoteDesktop?.())}>
              <View
                role="button"
                class="px-2.5 py-1 rounded-[7px] bg-card border border-border"
                onPress={() => props.onUnpairDesktop?.()}
              >
                <Text class="text-[11.5px] text-foreground">{L("common.disconnect")}</Text>
              </View>
            </If>
          </View>
          <Text class="text-[11.5px] text-muted-foreground">
            {props.remoteDesktop?.()
              ? props.remoteConnected?.()
                ? zh()
                  ? `已连接桌面端（${props.remoteDesktop?.()?.url}），发出的消息将由桌面端执行`
                  : `Connected to Desktop (${props.remoteDesktop?.()?.url}); prompts run on your Mac`
                : zh()
                  ? `正在等待桌面端上线（${props.remoteDesktop?.()?.url}）…`
                  : `Waiting for Desktop (${props.remoteDesktop?.()?.url})…`
              : zh()
                ? "在桌面端启动「Local AI Gateway」并复制配对链接（stoa://pair?...）粘贴到下方即可远程控制桌面端执行。"
                : "Start Local AI Gateway on Desktop, copy the Mobile Pair Link (stoa://pair?...), and paste below."}
          </Text>
          <If when={!props.remoteDesktop?.()}>
            <View class="flex-row gap-2">
              <Input
                class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-border text-[12px] text-foreground"
                placeholder="stoa://pair?url=http://192.168.x.x:11435&token=..."
                value={pairLinkDraft()}
                onChange={(e) => pairLinkDraft.set(e.value)}
              />
              <View
                role="button"
                class="px-3 py-1.5 rounded-[8px] bg-primary items-center justify-center"
                onPress={() => {
                  const raw = pairLinkDraft().trim();
                  if (!raw) return;
                  props.onPairDesktop?.(raw);
                  pairLinkDraft.set("");
                }}
              >
                <Text class="text-[12px] font-medium text-primary-foreground">
                  {L("common.connect")}
                </Text>
              </View>
            </View>
          </If>
        </View>
      </If>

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

      {/* Inline Authenticated MCP Form (GitHub / Gmail / Custom Streamable HTTP) */}
      <If when={expandedForm() !== null}>
        <View class="rounded-[12px] bg-secondary/70 border border-border p-3.5 flex-col gap-2">
          <View class="flex-row items-center justify-between">
            <Text class="text-[12.5px] font-medium text-foreground">
              {expandedForm() === "github"
                ? "GitHub Remote MCP"
                : expandedForm() === "gmail"
                  ? "Google Gmail MCP"
                  : L("connectors.customMcpTitle")}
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
          <If when={expandedForm() === "gmail" && Boolean(props.chromeMcpConn())}>
            <Text class="text-[11.5px] text-accent">
              {zh()
                ? "已通过 Google Chrome 自动复用 Gmail 登录态，无需填写以下内容；仅在使用外部远程 Gmail MCP 时填写。"
                : "Already using your signed-in Google Chrome Gmail session (no setup needed). Fill below only for an external Gmail MCP."}
            </Text>
          </If>
          <View class="flex-col gap-2">
            <Input
              class="w-full px-3 py-1.5 rounded-[8px] bg-background border border-border text-[12px] text-foreground"
              placeholder={
                expandedForm() === "gmail"
                  ? "https://your-google-gmail-mcp-endpoint/mcp (OAuth 2.1)"
                  : "https://api.githubcopilot.com/mcp/"
              }
              value={mcpUrlDraft()}
              onChange={(e) => mcpUrlDraft.set(e.value)}
            />
            <View class="flex-row gap-2">
              <Input
                class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-border text-[12px] text-foreground"
                masked
                placeholder={
                  zh()
                    ? "留空则自动走浏览器 OAuth 2.1 授权（也可手填 Token）"
                    : "Leave blank for browser OAuth 2.1 (or paste Token)"
                }
                value={mcpTokenDraft()}
                onChange={(e) => mcpTokenDraft.set(e.value)}
              />
              <View
                role="button"
                class="px-3 py-1.5 rounded-[8px] bg-primary justify-center active:scale-[0.96]"
                onPress={() => {
                  const kind = expandedForm() ?? "mcp";
                  const tok = mcpTokenDraft().trim();
                  if (tok) void saveCloudApiKeySecure(tok, `mcp-${kind}`);
                  props.onConnectMcp(mcpUrlDraft().trim(), tok || undefined);
                }}
              >
                <Text class="text-[11.5px] font-medium text-primary-foreground">
                  {props.t().connect}
                </Text>
              </View>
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
              masked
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

      {/* Multi-MCP Server Registry (mcp.json · HTTP + stdio) */}
      <View class="rounded-xl bg-card border border-border p-3.5 flex-col gap-2.5">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-1 min-w-0">
            <Text class="text-xs font-medium text-foreground">
              {L("mcpRegistry.title")}
            </Text>
            <Text class="text-xs text-muted-foreground mt-0.5">
              {L("mcpRegistry.subtitle")}
            </Text>
          </View>
          <View
            role="button"
            class="px-2.5 py-1 rounded-lg bg-secondary border border-border hover:bg-muted"
            onPress={() => regFormOpen.update((v) => !v)}
          >
            <Text class="text-xs font-medium text-foreground">
              {regFormOpen() ? L("mcpRegistry.close") : L("mcpRegistry.addServer")}
            </Text>
          </View>
        </View>

        <If when={regFormOpen()}>
          <View class="rounded-lg bg-secondary/70 border border-border p-2.5 flex-col gap-2">
            <View class="flex-row gap-1.5">
              {(["http", "stdio"] as const).map((trMode) => (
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
                    {trMode === "http" ? "Streamable HTTP" : "Stdio CLI"}
                  </Text>
                </View>
              ))}
            </View>
            <Input
              class="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground"
              placeholder={L("mcpRegistry.namePlaceholder")}
              value={regNameDraft()}
              onChange={(e) => regNameDraft.set(e.value)}
            />
            <Input
              class="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground"
              placeholder={
                regTransport() === "http"
                  ? "https://mcp.example.com/mcp"
                  : L("mcpRegistry.cmdPlaceholder")
              }
              value={regTargetDraft()}
              onChange={(e) => regTargetDraft.set(e.value)}
            />
            <If when={regTransport() === "stdio"}>
              <Input
                class="w-full px-2.5 py-1.5 rounded-lg bg-background border border-border text-xs text-foreground"
                placeholder={L("mcpRegistry.argsPlaceholder")}
                value={regArgsDraft()}
                onChange={(e) => regArgsDraft.set(e.value)}
              />
            </If>
            <View class="flex-row justify-end">
              <View
                role="button"
                class="px-3 py-1 rounded-lg bg-primary"
                onPress={() => {
                  const name = regNameDraft().trim();
                  const target = regTargetDraft().trim();
                  if (!name || !target || !props.onAddMcpRegistryEntry) return;
                  const id = name.toLowerCase().replace(/[^a-z0-9_-]+/g, "_") || "mcp";
                  const args =
                    regTransport() === "stdio"
                      ? regArgsDraft()
                          .trim()
                          .split(/\s+/)
                          .filter(Boolean)
                      : undefined;
                  props.onAddMcpRegistryEntry({
                    id,
                    name,
                    transport: regTransport(),
                    ...(regTransport() === "http" ? { url: target } : { command: target, args }),
                    enabled: true,
                  });
                  regNameDraft.set("");
                  regTargetDraft.set("");
                  regArgsDraft.set("");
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

        <Each of={props.mcpRegistryEntries?.() ?? []}>
          {(entry) => {
            const conn = () =>
              (props.mcpRegistryConns?.() ?? []).find((c) => c.id === entry().id);
            return (
              <View class="py-1.5 border-t border-border/60 flex-row items-center justify-between gap-2">
                <View class="flex-1 min-w-0">
                  <Text class="text-xs font-medium text-foreground">
                    {entry().name} · {entry().transport.toUpperCase()}
                  </Text>
                  <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {conn()?.status === "connected"
                      ? `${conn()!.tools.length} tools`
                      : conn()?.status === "error"
                        ? `Error: ${conn()!.error}`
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
                  <View
                    role="button"
                    class="px-2 py-1 rounded-md bg-muted"
                    onPress={() => props.onRemoveMcpRegistryEntry?.(entry().id)}
                  >
                    <Text class="text-xs text-destructive">
                      {L("mcpRegistry.remove")}
                    </Text>
                  </View>
                </View>
              </View>
            );
          }}
        </Each>
      </View>
    </View>
  );
}
