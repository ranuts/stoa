import { ARTIFACT_SKILL_PROMPT } from "./artifact-skill";
import type { IconName } from "./components/Icon";
import type { Locale } from "./i18n";
import { rankSearchItems } from "./text-search";

export interface CustomSkill {
  id: string;
  command: string;
  label: string;
  labelZh?: string;
  description?: string;
  descriptionZh?: string;
  prompt: string;
}

export interface SlashCommand {
  id: string;
  command: string;
  icon: IconName;
  labelEn: string;
  labelZh: string;
  descEn: string;
  descZh: string;
  skillPrompt?: string;
}

export const DEFAULT_CUSTOM_SKILLS: CustomSkill[] = [
  {
    id: "skill-summarize",
    command: "/summarize",
    label: "Summarize Key Points",
    prompt: "Summarize the following content into 5 crisp bullet points with key takeaways and action items:\n\n",
  },
  {
    id: "skill-translate",
    command: "/translate",
    label: "Bilingual Polish",
    prompt: "Translate the following between English and Chinese naturally, preserving technical terms and concise tone:\n\n",
  },
  {
    id: "skill-review",
    command: "/review",
    label: "Code Review",
    prompt: "Review the following code for bugs, edge cases, race conditions, and performance issues. Give minimal, concrete fixes:\n\n",
  },
];

const DEFAULT_SKILLS_ZH: Record<string, { label: string; desc: string }> = {
  "skill-summarize": { label: "总结要点", desc: "把内容归纳成 5 条要点和待办" },
  "skill-translate": { label: "中英互译", desc: "中英文互译，保留术语和语气" },
  "skill-review": { label: "代码审查", desc: "找出代码里的错误、边界情况和性能问题" },
};

/** What a skill is called and does; prefers SKILL.md frontmatter metadata, falling back to built-in Chinese defaults. */
export function describeSkill(sk: CustomSkill, locale: Locale): { label: string; desc: string } {
  const fallbackDesc = sk.prompt.replace(/\s+/g, " ").trim();
  if (locale === "zh") {
    if (sk.labelZh || sk.descriptionZh) {
      return {
        label: sk.labelZh || sk.label,
        desc: sk.descriptionZh || sk.description || fallbackDesc,
      };
    }
    const zh = DEFAULT_SKILLS_ZH[sk.id];
    if (zh) return zh;
  }
  return {
    label: sk.label,
    desc: sk.description || fallbackDesc,
  };
}

export const SLASH_COMMANDS: SlashCommand[] = [
  {
    id: "new",
    command: "/new",
    icon: "plus",
    labelEn: "New conversation",
    labelZh: "新建对话",
    descEn: "Start a clean conversation",
    descZh: "开启一段全新对话",
  },
  {
    id: "web",
    command: "/web",
    icon: "plug",
    labelEn: "Toggle Web Search",
    labelZh: "切换联网搜索",
    descEn: "Enable or disable live web search & URL fetch",
    descZh: "开启或关闭本地模型实时联网与网页抓取",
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
    id: "remember",
    command: "/remember",
    icon: "sparkles",
    labelEn: "Save to Memory",
    labelZh: "记住一条偏好",
    descEn: "Save a durable preference or project fact (/remember ...)",
    descZh: "将偏好或项目约定写入长期记忆（/remember 内容）",
  },
  {
    id: "artifact",
    command: "/artifact",
    icon: "sparkles",
    labelEn: "Create Artifact",
    labelZh: "生成交互产物",
    descEn: "Generate a live previewable HTML/SVG/Mermaid artifact",
    descZh: "调用 publish_artifact 生成可实时预览的 HTML/SVG/Mermaid 产物",
    skillPrompt: ARTIFACT_SKILL_PROMPT,
  },
  {
    id: "compare",
    command: "/compare",
    icon: "sliders",
    labelEn: "Compare Models",
    labelZh: "多模型对比",
    descEn: "Run a prompt across two local/cloud models side-by-side",
    descZh: "同时向两个本地或云端模型提问并对比效果与速度",
  },
  {
    id: "voice",
    command: "/voice",
    icon: "sparkles",
    labelEn: "Voice Dictation",
    labelZh: "离线语音输入",
    descEn: "Start or stop local microphone dictation via whisper-cli",
    descZh: "开始或停止本地麦克风录音并通过 whisper-cli 转写",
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
    descEn: "Copy this conversation as Markdown",
    descZh: "把当前对话复制成 Markdown",
  },
  {
    id: "clear",
    command: "/clear",
    icon: "rotate-ccw",
    labelEn: "Clear conversation",
    labelZh: "清空当前对话",
    descEn: "Remove every message in this conversation",
    descZh: "清空当前对话的全部消息",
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

function allSlashItems(customSkills: CustomSkill[] = []): SlashCommand[] {
  const skillItems: SlashCommand[] = customSkills.map((sk) => ({
    id: sk.id,
    command: sk.command.startsWith("/") ? sk.command.toLowerCase() : `/${sk.command.toLowerCase()}`,
    icon: "pen-line",
    labelEn: sk.label,
    labelZh: describeSkill(sk, "zh").label,
    descEn: describeSkill(sk, "en").desc.slice(0, 48),
    descZh: describeSkill(sk, "zh").desc.slice(0, 48),
    skillPrompt: sk.prompt,
  }));
  return [...SLASH_COMMANDS, ...skillItems];
}

export function matchSlashCommands(draft: string, customSkills: CustomSkill[] = []): SlashCommand[] {
  const trimmed = draft.trimStart();
  if (!trimmed.startsWith("/") || trimmed.includes("\n")) return [];
  if (trimmed.includes(" ")) return [];
  const token = trimmed.split(/\s+/)[0].slice(1).trim();
  const items = allSlashItems(customSkills);
  if (!token) return items;
  // Match names & labels only so descriptions never steal Enter default highlight
  return rankSearchItems(
    items,
    token,
    (c) => ({ names: [c.command, c.labelEn, c.labelZh] }),
    { includeDescriptions: false },
  );
}

export function resolveExactSlashCommand(
  draft: string,
  customSkills: CustomSkill[] = [],
): SlashCommand | null {
  const trimmed = draft.trim();
  if (!trimmed.startsWith("/")) return null;
  const firstToken = trimmed.split(/\s+/)[0].toLowerCase();
  const rest = trimmed.slice(firstToken.length).trim();
  const hit = allSlashItems(customSkills).find((c) => c.command === firstToken);
  if (!hit) return null;
  if (!hit.skillPrompt && rest.length > 0) return null;
  return hit;
}

export function commandLabel(cmd: SlashCommand, locale: Locale): string {
  return locale === "zh" ? cmd.labelZh : cmd.labelEn;
}

export function commandDesc(cmd: SlashCommand, locale: Locale): string {
  return locale === "zh" ? cmd.descZh : cmd.descEn;
}
