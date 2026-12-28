import * as fs from "fs/promises";
import process from "process";
import type { CustomSkill } from "./commands";

export interface ParsedSkillFile {
  id: string;
  name: string;
  command: string;
  label: string;
  labelZh?: string;
  description?: string;
  descriptionZh?: string;
  body: string;
  source: "builtin" | "user";
}

/**
 * Parses a standard `SKILL.md` file with YAML frontmatter (`--- ... ---`) and
 * Markdown instruction body (compatible with Claude Code / Antigravity skills).
 */
export function parseSkillMarkdown(
  raw: string,
  fallbackId: string,
  source: "builtin" | "user" = "user",
): ParsedSkillFile | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const meta: Record<string, string> = {};
  let body = trimmed;

  const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(trimmed);
  if (fmMatch) {
    const fmBlock = fmMatch[1].trim();
    body = trimmed.slice(fmMatch[0].length).trim();
    for (const line of fmBlock.split(/\r?\n/)) {
      const colon = line.indexOf(":");
      if (colon <= 0) continue;
      const k = line.slice(0, colon).trim();
      let v = line.slice(colon + 1).trim();
      if (
        (v.startsWith('"') && v.endsWith('"')) ||
        (v.startsWith("'") && v.endsWith("'"))
      ) {
        v = v.slice(1, -1);
      }
      if (k) meta[k] = v;
    }
  }

  if (!body) return null;
  const name = (meta.name || fallbackId).trim();
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const rawCmd = (meta.command || `/${slug || fallbackId}`)
    .trim()
    .toLowerCase()
    .replace(/^\/+/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const command = `/${rawCmd || slug || fallbackId}`;

  return {
    id: `skill-${source}-${slug || fallbackId}`,
    name,
    command,
    label: meta.label || name,
    labelZh: meta.labelZh || undefined,
    description: meta.description || undefined,
    descriptionZh: meta.descriptionZh || undefined,
    body,
    source,
  };
}

const MAX_SKILL_FILE_BYTES = 64 * 1024;

export function parsedSkillToCustomSkill(parsed: ParsedSkillFile): CustomSkill {
  return {
    id: parsed.id,
    command: parsed.command,
    label: parsed.label,
    labelZh: parsed.labelZh,
    description: parsed.description,
    descriptionZh: parsed.descriptionZh,
    prompt: `${parsed.body}\n\n`,
  };
}

/**
 * Scans a skills directory (`<root>/<name>/SKILL.md`) and converts each valid
 * skill file into a `CustomSkill` preserving bilingual frontmatter metadata.
 */
export async function loadSkillsFromDirectory(
  root: string,
  source: "builtin" | "user",
): Promise<CustomSkill[]> {
  let dirs: string[];
  try {
    if (!(await fs.exists(root))) return [];
    dirs = await fs.readdir(root);
  } catch {
    return [];
  }

  const out: CustomSkill[] = [];
  for (const name of dirs) {
    if (name.startsWith(".")) continue;
    const skillPath = `${root}/${name}/SKILL.md`;
    try {
      const st = await fs.lstat(skillPath).catch(() => null);
      if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_SKILL_FILE_BYTES) continue;
      const raw = await fs.readFile(skillPath, "utf8");
      const parsed = parseSkillMarkdown(raw, name, source);
      if (!parsed) continue;
      out.push(parsedSkillToCustomSkill(parsed));
    } catch {
      // skip unreadable skill folder
    }
  }
  return out;
}

/**
 * Scans `${dataDir}/skills/<name>/SKILL.md` so users can drop standard
 * `SKILL.md` folders into Stoa's data directory without touching code.
 */
export async function loadUserDiskSkills(): Promise<CustomSkill[]> {
  if (!process.dataDir) return [];
  return loadSkillsFromDirectory(`${process.dataDir}/skills`, "user");
}

const BUNDLED_SKILL_DOCS: ReadonlyArray<{ id: string; raw: string }> = [
  {
    id: "explain",
    raw: `---
name: explain
command: /explain
label: Explain Simply
labelZh: 深入浅出解释
description: Explain a complex concept or codebase clearly with concrete examples
descriptionZh: 用清晰结构与具体示例解释复杂概念或代码逻辑
---
Explain the following topic or code clearly:
1. Start with a crisp 2-sentence mental model.
2. Walk through the core mechanism step by step with concrete examples.
3. Highlight common pitfalls or trade-offs.

Topic:`,
  },
  {
    id: "code-review",
    raw: `---
name: code-review
command: /review
label: Code Review
labelZh: 审查代码
description: Review code for correctness, edge cases, and security risks
descriptionZh: 从正确性、边界条件与安全性维度审查代码
---
Review the provided code or bound workspace changes thoroughly:
1. Correctness & subtle edge cases (null/undefined, race conditions, resource leaks).
2. Security & input validation (injection, path traversal, credential exposure).
3. Performance & maintainability (unnecessary allocations, overly complex control flow).
Provide concrete, line-referenced fixes ordered by severity.

Target:`,
  },
];

/**
 * Loads bundled `SKILL.md` definitions through the same `parseSkillMarkdown`
 * parser as user disk skills, ensuring bilingual frontmatter metadata is live
 * across both packaged desktop/mobile builds and dev runs.
 */
export function loadBundledSkills(): CustomSkill[] {
  const out: CustomSkill[] = [];
  for (const doc of BUNDLED_SKILL_DOCS) {
    const parsed = parseSkillMarkdown(doc.raw, doc.id, "builtin");
    if (parsed) out.push(parsedSkillToCustomSkill(parsed));
  }
  return out;
}
