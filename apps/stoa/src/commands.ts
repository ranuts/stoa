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
    labelEn: "Turn web search on or off",
    labelZh: "打开或关闭联网搜索",
    descEn: "Lets the model look things up online",
    descZh: "让模型可以上网查资料",
  },
  {
    id: "compact",
    command: "/compact",
    icon: "sliders",
    labelEn: "Shorten the history",
    labelZh: "精简历史",
    descEn: "Sums up earlier messages to make room",
    descZh: "把较早的消息归纳一下，腾出空间",
  },
  {
    id: "thinking",
    command: "/thinking",
    icon: "sparkles",
    labelEn: "Turn thinking on or off",
    labelZh: "打开或关闭深度思考",
    descEn: "The model thinks longer before it answers",
    descZh: "让模型先多想一会儿再回答",
  },
  {
    id: "remember",
    command: "/remember",
    icon: "sparkles",
    labelEn: "Remember something",
    labelZh: "记住一件事",
    descEn: "Keeps a preference or a fact for later conversations",
    descZh: "记下偏好或约定，以后的对话都会用到",
  },
  {
    id: "artifact",
    command: "/artifact",
    icon: "sparkles",
    labelEn: "Create a page or chart",
    labelZh: "做一个页面或图表",
    descEn: "Makes a web page, picture or diagram you can preview",
    descZh: "生成可以直接预览的网页、图片或图表",
    skillPrompt: ARTIFACT_SKILL_PROMPT,
  },
  {
    id: "compare",
    command: "/compare",
    icon: "sliders",
    labelEn: "Compare two models",
    labelZh: "对比两个模型",
    descEn: "Asks two models the same question",
    descZh: "让两个模型回答同一个问题",
  },
  {
    id: "voice",
    command: "/voice",
    icon: "sparkles",
    labelEn: "Voice input",
    labelZh: "语音输入",
    descEn: "Starts or stops recording",
    descZh: "开始或停止录音",
  },
  {
    id: "models",
    command: "/models",
    icon: "cpu",
    labelEn: "Switch model",
    labelZh: "切换模型",
    descEn: "Opens the list of models",
    descZh: "打开模型列表",
  },
  {
    id: "export",
    command: "/export",
    icon: "copy",
    labelEn: "Copy conversation",
    labelZh: "复制整个对话",
    descEn: "Copies this conversation as Markdown",
    descZh: "把当前对话复制成 Markdown",
  },
  {
    id: "clear",
    command: "/clear",
    icon: "rotate-ccw",
    labelEn: "Clear conversation",
    labelZh: "清空当前对话",
    descEn: "Removes every message in this conversation",
    descZh: "删掉当前对话的全部消息",
  },
  {
    id: "stop",
    command: "/stop",
    icon: "square",
    labelEn: "Stop the local model",
    labelZh: "停止本地模型",
    descEn: "Frees the memory it uses",
    descZh: "释放它占用的内存",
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
