import type { IconName } from "./components/Icon";

export type ConnectorId = "chrome" | "github" | "gmail" | "context7";

export interface ConnectorCatalogEntry {
  id: ConnectorId;
  icon: IconName;
  name: string;
  badge: string;
  descZh: string;
  descEn: string;
  desktopOnly?: boolean;
  defaultMcpUrl?: string;
}

/**
 * Declarative connector & MCP directory registry. Adding a new one-click
 * connector only requires appending an entry here.
 */
export const CONNECTOR_CATALOG: ConnectorCatalogEntry[] = [
  {
    id: "chrome",
    icon: "cpu",
    name: "Google Chrome",
    badge: "MCP · Local",
    descZh: "用已打开的 Chrome 搜索和读取网页",
    descEn: "Searches and reads pages in the Chrome you have open",
    desktopOnly: true,
  },
  {
    id: "github",
    icon: "git-branch",
    name: "GitHub",
    badge: "OAuth · MCP",
    descZh: "读取仓库、Issue、PR，搜索代码",
    descEn: "Reads repositories, issues and PRs, and searches code",
    defaultMcpUrl: "https://api.githubcopilot.com/mcp/",
  },
  {
    id: "gmail",
    icon: "plug",
    name: "Google Gmail",
    badge: "OAuth · Direct",
    descZh: "搜索、阅读邮件，写草稿",
    descEn: "Searches and reads mail, and writes drafts",
    desktopOnly: true,
  },
  {
    id: "context7",
    icon: "book-open",
    name: "Context7 Docs",
    badge: "MCP · HTTP",
    descZh: "查询开源库和框架的最新官方文档",
    descEn: "Looks up current official docs of libraries and frameworks",
    defaultMcpUrl: "https://mcp.context7.com/mcp",
  },
];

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
