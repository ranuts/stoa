import * as fs from "fs/promises";
import process from "process";
import artifactSkillUrl from "../skills/artifact/SKILL.md?url";
import codeReviewSkillUrl from "../skills/code-review/SKILL.md?url";
import explainSkillUrl from "../skills/explain/SKILL.md?url";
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

  if (trimmed.startsWith("---")) {
    const endIdx = trimmed.indexOf("\n---", 3);
    if (endIdx > 0) {
      const fmBlock = trimmed.slice(3, endIdx).trim();
      body = trimmed.slice(endIdx + 4).trim();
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
  }

  if (!body) return null;
  const name = (meta.name || fallbackId).trim();
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const rawCmd = (meta.command || `/${slug || fallbackId}`).trim().toLowerCase();
  const command = rawCmd.startsWith("/") ? rawCmd : `/${rawCmd}`;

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

const BUILTIN_SKILL_ASSETS: Array<{ id: string; url: string }> = [
  { id: "artifact", url: artifactSkillUrl },
  { id: "code-review", url: codeReviewSkillUrl },
  { id: "explain", url: explainSkillUrl },
];

/**
 * Loads bundled `skills/<name>/SKILL.md` files shipped as NSH assets.
 */
export async function loadBuiltinSkillsFromAssets(): Promise<ParsedSkillFile[]> {
  const out: ParsedSkillFile[] = [];
  for (const item of BUILTIN_SKILL_ASSETS) {
    try {
      const res = await fetch(item.url);
      if (!res.ok) continue;
      const text = await res.text();
      const parsed = parseSkillMarkdown(text, item.id, "builtin");
      if (parsed) out.push(parsed);
    } catch {
      // Headless test runner without asset:/ fetch handler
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
  const root = `${process.dataDir}/skills`;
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
      if (!(await fs.exists(skillPath))) continue;
      const raw = await fs.readFile(skillPath, "utf8");
      const parsed = parseSkillMarkdown(raw, name, "user");
      if (!parsed) continue;
      out.push({
        id: parsed.id,
        command: parsed.command,
        label: parsed.label,
        prompt: `${parsed.body}\n\n`,
      });
    } catch {
      // skip unreadable skill folder
    }
  }
  return out;
}
