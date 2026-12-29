import type { I18nKey } from "../../i18n";
import type { IconName } from "../../components/Icon";

/**
 * Standard MCP ToolAnnotations (Model Context Protocol 2025-03-26 spec).
 * When an MCP server annotates a tool with `readOnlyHint` or `destructiveHint`,
 * Stoa honors it directly instead of guessing from the tool name.
 */
export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/**
 * Typed risk reason codes replacing fragile English prose string matching in UI i18n.
 */
export type RiskReasonCode =
  | "chrome_script"
  | "applescript"
  | "destructive_shell"
  | "unconfined_command"
  | "secret_file"
  | "sends_files"
  | "uses_logins"
  | "outside_sandbox"
  | "runs_later"
  | "destructive_external"
  | "write_no_workspace"
  | "write_outside_workspace"
  | "no_os_sandbox"
  | "read_secret"
  | "read_no_workspace"
  | "read_outside_workspace";

export interface ToolDisplaySpec {
  icon: IconName;
  verbKey: I18nKey;
  argKey?: string;
  shortPath?: boolean;
  stripProtocol?: boolean;
  defaultArg?: string;
}

export interface ToolDescriptor {
  name: string;
  mutating: boolean;
  readFs?: boolean;
  sensitiveRead?: boolean;
  parallelizable?: boolean;
  display?: ToolDisplaySpec;
}

const BUILTIN_DESCRIPTORS = new Map<string, ToolDescriptor>([
  [
    "web_search",
    {
      name: "web_search",
      mutating: false,
      parallelizable: true,
      display: { icon: "search", verbKey: "tools.webSearch", argKey: "query" },
    },
  ],
  [
    "fetch_url",
    {
      name: "fetch_url",
      mutating: false,
      parallelizable: true,
      display: { icon: "book-open", verbKey: "tools.fetchUrl", argKey: "url", stripProtocol: true },
    },
  ],
  [
    "read_text_file",
    {
      name: "read_text_file",
      mutating: false,
      readFs: true,
      parallelizable: true,
      display: { icon: "book-open", verbKey: "tools.readFile", argKey: "path", shortPath: true },
    },
  ],
  [
    "write_text_file",
    {
      name: "write_text_file",
      mutating: true,
      display: { icon: "pen-line", verbKey: "tools.writeFile", argKey: "path", shortPath: true },
    },
  ],
  [
    "edit_file",
    {
      name: "edit_file",
      mutating: true,
      display: { icon: "pen-line", verbKey: "tools.editFile", argKey: "path", shortPath: true },
    },
  ],
  [
    "list_directory",
    {
      name: "list_directory",
      mutating: false,
      readFs: true,
      parallelizable: true,
      display: {
        icon: "folder",
        verbKey: "tools.listDir",
        argKey: "path",
        shortPath: true,
        defaultArg: ".",
      },
    },
  ],
  [
    "search_workspace",
    {
      name: "search_workspace",
      mutating: false,
      readFs: true,
      parallelizable: true,
      display: { icon: "search", verbKey: "tools.searchFiles", argKey: "query" },
    },
  ],
  [
    "glob_files",
    {
      name: "glob_files",
      mutating: false,
      readFs: true,
      parallelizable: true,
      display: { icon: "search", verbKey: "tools.findFiles", argKey: "pattern" },
    },
  ],
  [
    "run_shell",
    {
      name: "run_shell",
      mutating: true,
      display: { icon: "terminal", verbKey: "tools.runShell", argKey: "command" },
    },
  ],
  [
    "run_applescript",
    {
      name: "run_applescript",
      mutating: true,
      display: { icon: "terminal", verbKey: "tools.runShell", argKey: "script" },
    },
  ],
  [
    "open_app_or_url",
    {
      name: "open_app_or_url",
      mutating: true,
      display: { icon: "plug", verbKey: "tools.openTarget", argKey: "target" },
    },
  ],
  [
    "calculate",
    {
      name: "calculate",
      mutating: false,
      parallelizable: true,
      display: { icon: "sparkles", verbKey: "tools.calculate", argKey: "expression" },
    },
  ],
  [
    "get_system_info",
    {
      name: "get_system_info",
      mutating: false,
      parallelizable: true,
      display: { icon: "cpu", verbKey: "tools.systemInfo" },
    },
  ],
  [
    "read_clipboard",
    {
      name: "read_clipboard",
      mutating: false,
      sensitiveRead: true,
      display: { icon: "copy", verbKey: "tools.readClipboard" },
    },
  ],
  [
    "read_chrome_tab",
    {
      name: "read_chrome_tab",
      mutating: false,
      sensitiveRead: true,
      display: { icon: "book-open", verbKey: "tools.readChromeTab" },
    },
  ],
  [
    "update_plan",
    {
      name: "update_plan",
      mutating: false,
      display: { icon: "sliders", verbKey: "tools.updatePlan" },
    },
  ],
  [
    "local_rag",
    {
      name: "local_rag",
      mutating: false,
      display: { icon: "book-open", verbKey: "tools.localRag", argKey: "summary" },
    },
  ],
  [
    "mask_secrets",
    {
      name: "mask_secrets",
      mutating: false,
      display: { icon: "sliders", verbKey: "tools.maskSecrets", argKey: "count" },
    },
  ],
]);

const mcpAnnotationsMap = new Map<string, McpToolAnnotations>();

export function registerToolDescriptor(desc: ToolDescriptor): void {
  BUILTIN_DESCRIPTORS.set(desc.name, desc);
}

export function getToolDescriptor(name: string): ToolDescriptor | undefined {
  return BUILTIN_DESCRIPTORS.get(name);
}

export function registerMcpToolAnnotations(
  prefixedName: string,
  annotations: McpToolAnnotations | undefined,
): void {
  if (!prefixedName) return;
  if (!annotations) {
    mcpAnnotationsMap.delete(prefixedName);
    return;
  }
  mcpAnnotationsMap.set(prefixedName, annotations);
}

export function getMcpToolAnnotations(prefixedName: string): McpToolAnnotations | undefined {
  return mcpAnnotationsMap.get(prefixedName);
}

export function clearMcpToolAnnotationsForTests(): void {
  mcpAnnotationsMap.clear();
}
