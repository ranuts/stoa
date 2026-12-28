import type { OpenAIToolDef } from "./harness";
import {
  callGmailTool,
  GMAIL_OPENAI_TOOLS,
  type GmailSession,
} from "./gmail";
import {
  matchesConnectorUrl,
  type ConnectorCatalogEntry,
} from "./connectors";
import type { McpServerConnection } from "./mcp";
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

const builtinConnectors = new Map<string, BuiltinConnectorProvider>([
  [gmailBuiltinProvider.id, gmailBuiltinProvider],
]);

export function registerBuiltinConnector(provider: BuiltinConnectorProvider): void {
  builtinConnectors.set(provider.id, provider);
}

export function getBuiltinConnector(id: string): BuiltinConnectorProvider | undefined {
  return builtinConnectors.get(id);
}

export function listBuiltinConnectors(): BuiltinConnectorProvider[] {
  return Array.from(builtinConnectors.values());
}

export interface ConnectorRuntimeInput {
  chromeMcpConn: StdioMcpConnection | null;
  mcpConn: McpServerConnection | null;
  mcpUrl: string;
  gmailSession: GmailSession | null;
  onToggleChromeMcp: () => void;
  onConnectMcp: (url: string) => void;
  onToggleGmail?: () => void;
  onCopyHelper: (id: string, text: string) => void;
  formatToolsCount: (count: number) => string;
  formatMcpTools: (conn: { tools: unknown[]; leftOutTools?: number }) => string;
  labels: { connect: string; connected: string; disconnect: string };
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
  const conn = ctx.mcpConn;
  const isMatched = Boolean(conn) && matchesConnectorUrl(entry, ctx.mcpUrl);
  return {
    connected: isMatched,
    statusText: isMatched && conn ? ctx.formatMcpTools(conn) : "",
    actionLabel: isMatched ? ctx.labels.connected : ctx.labels.connect,
    onAction: () => {
      if (entry.defaultMcpUrl) ctx.onConnectMcp(entry.defaultMcpUrl);
    },
    helperLabel,
    onHelper,
  };
}
