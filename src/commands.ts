import type { IconName } from "./components/Icon";
import type { Locale } from "./i18n";

export type SlashCommandId =
  | "new"
  | "clear"
  | "compact"
  | "thinking"
  | "models"
  | "export"
  | "stop";

export interface SlashCommand {
  id: SlashCommandId;
  command: string;
  icon: IconName;
  labelEn: string;
  labelZh: string;
  descEn: string;
  descZh: string;
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: "new",
    command: "/new",
    icon: "plus",
    labelEn: "New Thread",
    labelZh: "新建对话",
    descEn: "Start a clean conversation",
    descZh: "开启一段全新对话",
  },
  {
    id: "compact",
    command: "/compact",
    icon: "sliders",
    labelEn: "Compact History",
    labelZh: "压缩上下文",
    descEn: "Summarize older turns to free KV cache",
    descZh: "压缩早期轮次以释放 KV 显存",
  },
  {
    id: "thinking",
    command: "/thinking",
    icon: "sparkles",
    labelEn: "Toggle Thinking",
    labelZh: "切换深度思考",
    descEn: "Turn reasoning budget ON or OFF",
    descZh: "开启或关闭 Thinking 推理链",
  },
  {
    id: "models",
    command: "/models",
    icon: "cpu",
    labelEn: "Switch Model",
    labelZh: "切换模型",
    descEn: "Open local & cloud model selector",
    descZh: "打开本地与云端模型切换面板",
  },
  {
    id: "export",
    command: "/export",
    icon: "copy",
    labelEn: "Export Markdown",
    labelZh: "导出 Markdown",
    descEn: "Copy current thread as portable Markdown",
    descZh: "将当前会话导出为 Markdown 到剪贴板",
  },
  {
    id: "clear",
    command: "/clear",
    icon: "rotate-ccw",
    labelEn: "Clear Thread",
    labelZh: "清空当前会话",
    descEn: "Remove all messages in this thread",
    descZh: "清空当前会话的全部消息",
  },
  {
    id: "stop",
    command: "/stop",
    icon: "square",
    labelEn: "Stop Local Engine",
    labelZh: "停止本地引擎",
    descEn: "Unload model and reclaim unified RAM",
    descZh: "卸载当前模型并立即释放统一内存",
  },
];

export function matchSlashCommands(draft: string): SlashCommand[] {
  const trimmed = draft.trimStart();
  if (!trimmed.startsWith("/") || trimmed.includes("\n")) return [];
  const token = trimmed.split(/\s+/)[0].toLowerCase();
  if (trimmed.includes(" ")) return [];
  return SLASH_COMMANDS.filter((c) => c.command.startsWith(token));
}

export function resolveExactSlashCommand(draft: string): SlashCommand | null {
  const trimmed = draft.trim().toLowerCase();
  if (!trimmed.startsWith("/")) return null;
  return SLASH_COMMANDS.find((c) => c.command === trimmed) ?? null;
}

export function commandLabel(cmd: SlashCommand, locale: Locale): string {
  return locale === "zh" ? cmd.labelZh : cmd.labelEn;
}

export function commandDesc(cmd: SlashCommand, locale: Locale): string {
  return locale === "zh" ? cmd.descZh : cmd.descEn;
}
