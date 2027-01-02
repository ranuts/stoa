import type { IconName } from "./components/Icon";

export type ConnectorId = "chrome" | "simulator" | "maestro" | "github" | "gmail" | "context7" | (string & {});
export type ConnectorKind = "chrome-stdio" | "builtin-simulator" | "mcp-http" | "mcp-stdio" | "builtin-oauth";

export interface ConnectorCatalogEntry {
  id: ConnectorId;
  kind: ConnectorKind;
  icon: IconName;
  name: string;
  badge: string;
  descZh: string;
  descEn: string;
  desktopOnly?: boolean;
  defaultMcpUrl?: string;
  /** Optional stdio MCP launch command & args (e.g. `maestro mcp`). */
  defaultCommand?: string;
  defaultArgs?: string[];
  /** Optional local CLI credential helper (e.g. `gh auth token` for GitHub). */
  cliTokenFallback?: "gh";
  /** Optional copyable helper URL shown next to the connector card. */
  helperUrl?: string;
}

/**
 * Declarative connector & MCP directory registry. Adding a new one-click
 * connector only requires appending an entry here — zero `switch (entry.id)` edits.
 */
export const CONNECTOR_CATALOG: ConnectorCatalogEntry[] = [
  {
    id: "chrome",
    kind: "chrome-stdio",
    icon: "cpu",
    name: "Google Chrome",
    badge: "MCP · Local",
    descZh: "用已打开的 Chrome 搜索和读取网页",
    descEn: "Searches and reads pages in the Chrome you have open",
    desktopOnly: true,
    helperUrl: "chrome://inspect/#remote-debugging",
  },
  {
    id: "simulator",
    kind: "builtin-simulator",
    icon: "monitor",
    name: "Simulator",
    badge: "Native · iOS & Android",
    descZh: "直接启动并点击操控本机 iOS / Android 模拟器，所见即所得验证",
    descEn: "Boot, inspect, screenshot, and tap local iOS Simulators & Android Emulators",
    desktopOnly: true,
  },
  {
    id: "maestro",
    kind: "mcp-stdio",
    icon: "terminal",
    name: "Maestro",
    badge: "MCP · E2E",
    descZh: "接入本机 Maestro MCP 执行移动端自动化与 YAML 回归测试",
    descEn: "Connect local Maestro MCP for mobile UI automation and YAML flows",
    desktopOnly: true,
    defaultCommand: "maestro",
    defaultArgs: ["mcp"],
  },
  {
    id: "github",
    kind: "mcp-http",
    icon: "git-branch",
    name: "GitHub",
    badge: "OAuth · MCP",
    descZh: "读取仓库、Issue、PR，搜索代码",
    descEn: "Reads repositories, issues and PRs, and searches code",
    defaultMcpUrl: "https://api.githubcopilot.com/mcp/",
    cliTokenFallback: "gh",
  },
  {
    id: "gmail",
    kind: "builtin-oauth",
    icon: "plug",
    name: "Google Gmail",
    badge: "OAuth · Direct",
    descZh: "搜索、阅读邮件，写草稿",
    descEn: "Searches and reads mail, and writes drafts",
    desktopOnly: true,
  },
  {
    id: "context7",
    kind: "mcp-http",
    icon: "book-open",
    name: "Context7 Docs",
    badge: "MCP · HTTP",
    descZh: "查询开源库和框架的最新官方文档",
    descEn: "Looks up current official docs of libraries and frameworks",
    defaultMcpUrl: "https://mcp.context7.com/mcp",
  },
];

/** The first of the user's services at a listed app's address or command is that app's connection. */
export function appServiceOf<T extends { url?: string; command?: string }>(
  app: ConnectorCatalogEntry,
  services: readonly T[],
): T | undefined {
  if (app.defaultMcpUrl !== undefined) {
    return services.find((s) => s.url !== undefined && s.url === app.defaultMcpUrl);
  }
  if (app.defaultCommand !== undefined) {
    return services.find((s) => s.command !== undefined && s.command === app.defaultCommand);
  }
  return undefined;
}

export function filterConnectorCatalog(
  entries: ConnectorCatalogEntry[],
  query: string,
  desktop: boolean,
): ConnectorCatalogEntry[] {
  const q = query.trim().toLowerCase();
  return entries.filter((item) => {
    if (item.desktopOnly && !desktop) return false;
    if (!q) return true;
    return (
      item.name.toLowerCase().includes(q) ||
      item.badge.toLowerCase().includes(q) ||
      item.descZh.toLowerCase().includes(q) ||
      item.descEn.toLowerCase().includes(q)
    );
  });
}
