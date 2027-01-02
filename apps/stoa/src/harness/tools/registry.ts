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
  | "secret_in_address"
  | "new_site"
  | "chrome_site"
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
  [
    "sim__list_devices",
    {
      name: "sim__list_devices",
      mutating: false,
      parallelizable: true,
      display: { icon: "monitor", verbKey: "tools.simList" },
    },
  ],
  [
    "sim__boot_device",
    {
      name: "sim__boot_device",
      mutating: true,
      display: { icon: "monitor", verbKey: "tools.simBoot", argKey: "deviceId" },
    },
  ],
  [
    "sim__launch_app",
    {
      name: "sim__launch_app",
      mutating: true,
      display: { icon: "monitor", verbKey: "tools.simLaunch", argKey: "bundleId" },
    },
  ],
  [
    "sim__describe_ui",
    {
      name: "sim__describe_ui",
      mutating: false,
      sensitiveRead: true,
      display: { icon: "monitor", verbKey: "tools.simDescribe" },
    },
  ],
  [
    "sim__screenshot",
    {
      name: "sim__screenshot",
      mutating: false,
      sensitiveRead: true,
      display: { icon: "monitor", verbKey: "tools.simScreenshot" },
    },
  ],
  [
    "sim__tap",
    {
      name: "sim__tap",
      mutating: true,
      display: { icon: "monitor", verbKey: "tools.simTap", argKey: "target" },
    },
  ],
  [
    "sim__swipe",
    {
      name: "sim__swipe",
      mutating: true,
      display: { icon: "monitor", verbKey: "tools.simSwipe", argKey: "direction" },
    },
  ],
  [
    "sim__type_text",
    {
      name: "sim__type_text",
      mutating: true,
      display: { icon: "monitor", verbKey: "tools.simType", argKey: "text" },
    },
  ],
  [
    "sim__press_button",
    {
      name: "sim__press_button",
      mutating: true,
      display: { icon: "monitor", verbKey: "tools.simButton", argKey: "button" },
    },
  ],
]);

const mcpAnnotationsMap = new Map<string, McpToolAnnotations>();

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
