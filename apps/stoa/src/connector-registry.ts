import type { OpenAIToolDef } from "./harness";
import {
  callGmailTool,
  GMAIL_OPENAI_TOOLS,
  type GmailSession,
} from "./gmail";
import { callSimulatorTool, SIMULATOR_OPENAI_TOOLS } from "./simulator";
import { appServiceOf, type ConnectorCatalogEntry } from "./connectors";
import type { McpRegistryConnection, McpRegistryEntry } from "./mcp-registry";
import type { StdioMcpConnection } from "./mcp-stdio";

/**
 * Generic built-in REST/OAuth connector provider (Decision 3A).
 * Wraps native built-in providers such as Google Gmail behind the same
 * registry interface as MCP connectors, preserving 1-click sign-in and
 * existing Keychain accounts without vendor-specific branches in UI/loops.
 */
export interface BuiltinConnectorContext {
  gmailSession?: GmailSession | null;
  onRefreshGmail?: (next: GmailSession) => void;
  simulatorEnabled?: boolean;
}

export interface BuiltinConnectorProvider {
  readonly id: string;
  readonly toolPrefix: string;
  readonly toolCount: number;
  isConnected: (ctx: BuiltinConnectorContext) => boolean;
  getAccountLabel?: (ctx: BuiltinConnectorContext) => string;
  getTools: () => OpenAIToolDef[];
  callTool: (
    toolName: string,
    rawArgs: string,
    ctx: BuiltinConnectorContext,
    signal?: AbortSignal,
  ) => Promise<string | null>;
}

const gmailBuiltinProvider: BuiltinConnectorProvider = {
  id: "gmail",
  toolPrefix: "gmail__",
  toolCount: GMAIL_OPENAI_TOOLS.length,
  isConnected: (ctx) => Boolean(ctx.gmailSession),
  getAccountLabel: (ctx) => ctx.gmailSession?.email ?? "",
  getTools: () => GMAIL_OPENAI_TOOLS,
  async callTool(toolName, rawArgs, ctx) {
    if (!toolName.startsWith("gmail__") || !ctx.gmailSession) return null;
    return await callGmailTool(toolName, rawArgs);
  },
};

const simulatorBuiltinProvider: BuiltinConnectorProvider = {
  id: "simulator",
  toolPrefix: "sim__",
  toolCount: SIMULATOR_OPENAI_TOOLS.length,
  isConnected: (ctx) => Boolean(ctx.simulatorEnabled),
  getTools: () => SIMULATOR_OPENAI_TOOLS,
  async callTool(toolName, rawArgs, ctx, signal) {
    if (!toolName.startsWith("sim__") || !ctx.simulatorEnabled) return null;
    return await callSimulatorTool(toolName, rawArgs, signal);
  },
};

const builtinConnectors = new Map<string, BuiltinConnectorProvider>([
  [gmailBuiltinProvider.id, gmailBuiltinProvider],
  [simulatorBuiltinProvider.id, simulatorBuiltinProvider],
]);

export function getBuiltinConnector(id: string): BuiltinConnectorProvider | undefined {
  return builtinConnectors.get(id);
}

export function listBuiltinConnectors(): BuiltinConnectorProvider[] {
  return Array.from(builtinConnectors.values());
}

export interface ConnectorRuntimeInput {
  chromeMcpConn: StdioMcpConnection | null;
  services: readonly McpRegistryEntry[];
  connections: readonly McpRegistryConnection[];
  gmailSession: GmailSession | null;
  simulatorEnabled?: boolean;
  onToggleChromeMcp: () => void;
  onToggleSimulator?: () => void;
  onConnectApp: (appId: string) => void;
  onDisconnectApp: (serviceId: string) => void;
  onToggleGmail?: () => void;
  onCopyHelper: (id: string, text: string) => void;
  formatToolsCount: (count: number) => string;
  formatMcpTools: (conn: { tools: unknown[]; leftOutTools?: number }) => string;
  labels: { connect: string; disconnect: string; connecting: string };
}

export interface ConnectorRuntimeState {
  connected: boolean;
  statusText: string;
  actionLabel: string;
  onAction: () => void;
  helperLabel: string;
  onHelper: () => void;
}

/**
 * Declaratively resolves runtime connection status & actions for any
 * `ConnectorCatalogEntry` by `entry.kind` (eliminating `switch (entry.id)`).
 */
export function resolveConnectorRuntime(
  entry: ConnectorCatalogEntry,
  ctx: ConnectorRuntimeInput,
): ConnectorRuntimeState {
  const helperLabel = entry.helperUrl ?? "";
  const onHelper = () => {
    if (helperLabel) ctx.onCopyHelper(entry.id, helperLabel);
  };

  if (entry.kind === "chrome-stdio") {
    const conn = ctx.chromeMcpConn;
    return {
      connected: Boolean(conn),
      statusText: conn ? ctx.formatToolsCount(conn.tools.length) : "",
      actionLabel: conn ? ctx.labels.disconnect : ctx.labels.connect,
      onAction: ctx.onToggleChromeMcp,
      helperLabel,
      onHelper,
    };
  }

  if (entry.kind === "builtin-simulator") {
    const builtin = getBuiltinConnector(entry.id);
    const connected = Boolean(ctx.simulatorEnabled);
    return {
      connected,
      statusText: connected ? ctx.formatToolsCount(builtin?.toolCount ?? SIMULATOR_OPENAI_TOOLS.length) : "",
      actionLabel: connected ? ctx.labels.disconnect : ctx.labels.connect,
      onAction: () => {
        ctx.onToggleSimulator?.();
      },
      helperLabel,
      onHelper,
    };
  }

  if (entry.kind === "builtin-oauth") {
    const builtin = getBuiltinConnector(entry.id);
    const builtinCtx: BuiltinConnectorContext = { gmailSession: ctx.gmailSession };
    const connected = Boolean(builtin?.isConnected(builtinCtx));
    const acct = builtin?.getAccountLabel?.(builtinCtx) || entry.name;
    return {
      connected,
      statusText: connected
        ? `${acct} · ${ctx.formatToolsCount(builtin?.toolCount ?? 0)}`
        : "",
      actionLabel: connected ? ctx.labels.disconnect : ctx.labels.connect,
      onAction: () => {
        ctx.onToggleGmail?.();
      },
      helperLabel,
      onHelper,
    };
  }

  // `mcp-http` connector
  const service = appServiceOf(entry, ctx.services);
  const conn = service?.enabled ? ctx.connections.find((c) => c.id === service.id) : undefined;
  const connected = conn?.status === "connected";
  const isConnecting = Boolean(service?.enabled) && !conn;
  return {
    connected,
    statusText: connected ? ctx.formatMcpTools(conn) : (conn?.error ?? ""),
    actionLabel: isConnecting
      ? ctx.labels.connecting
      : service?.enabled
        ? ctx.labels.disconnect
        : ctx.labels.connect,
    onAction: () => {
      if (isConnecting) return;
      // One that fails is tried at every start, so it can be taken out too
      if (service?.enabled) ctx.onDisconnectApp(service.id);
      else ctx.onConnectApp(entry.id);
    },
    helperLabel,
    onHelper,
  };
}
