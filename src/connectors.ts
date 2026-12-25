import type { IconName } from "./components/Icon";

export type ConnectorId = "chrome" | "github" | "gmail" | "context7" | "gateway" | "mcp-custom";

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
    descZh: "直连已打开的 Chrome 进行真实 Google 搜索与页面读取",
    descEn: "Live Google search & DOM inspection via your open Chrome",
    desktopOnly: true,
  },
  {
    id: "github",
    icon: "git-branch",
    name: "GitHub",
    badge: "MCP · Remote",
    descZh: "读取仓库、Issue、Pull Request 与代码搜索（GitHub 官方远程 MCP）",
    descEn: "Repos, Issues, Pull Requests & code search via GitHub official remote MCP",
    defaultMcpUrl: "https://api.githubcopilot.com/mcp/",
  },
  {
    id: "gmail",
    icon: "plug",
    name: "Gmail",
    badge: "MCP · HTTP",
    descZh: "检索收件箱、读取邮件与草拟回复（支持自定义 Gmail MCP 端点）",
    descEn: "Search inbox, read threads & draft replies via any Gmail MCP endpoint",
    defaultMcpUrl: "https://mcp.gmail.com/mcp",
  },
  {
    id: "context7",
    icon: "book-open",
    name: "Context7 Docs",
    badge: "MCP · HTTP",
    descZh: "实时查询最新开源库与框架官方文档（免 Key 一键直连）",
    descEn: "Up-to-date official docs for libraries & frameworks (zero key)",
    defaultMcpUrl: "https://mcp.context7.com/mcp",
  },
  {
    id: "gateway",
    icon: "terminal",
    name: "Local AI Gateway",
    badge: "OpenAI :11435",
    descZh: "本地网关：把 Stoa 本地/云端路由共享给 Cursor、VS Code 与 Zed",
    descEn: "Share Stoa local/cloud routing with Cursor, VS Code & Zed",
    desktopOnly: true,
  },
  {
    id: "mcp-custom",
    icon: "plug",
    name: "MCP Server",
    badge: "Streamable HTTP",
    descZh: "连接公司内网或任意自定义 Streamable HTTP MCP 服务",
    descEn: "Connect internal or custom Streamable HTTP MCP servers",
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
