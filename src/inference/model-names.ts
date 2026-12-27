/** Brands as their makers write them, by the first part of a model id, and what joins them to the version. */
const FAMILIES: Record<string, { brand: string; join: " " | "-" }> = {
  claude: { brand: "Claude", join: " " },
  gpt: { brand: "GPT", join: "-" },
  chatgpt: { brand: "ChatGPT", join: "-" },
  gemini: { brand: "Gemini", join: " " },
  deepseek: { brand: "DeepSeek", join: " " },
  grok: { brand: "Grok", join: " " },
  glm: { brand: "GLM", join: "-" },
  kimi: { brand: "Kimi", join: " " },
};

/** What a subscription's command line tool calls Anthropic's models. */
const CLAUDE_ALIASES = ["sonnet", "opus", "haiku"];

/** OpenAI writes these sizes in lower case. */
const LOWERCASE_WORDS = ["mini", "nano"];

/** Release dates and channels, at the end of an id. */
const RELEASE_SUFFIX = /[-@](latest|\d{8}|\d{4}-\d{2}-\d{2}|\d{4}|\d{3}|\d{2}-\d{2})$/;

function isShortNumber(part: string | undefined): boolean {
  return part !== undefined && /^\d{1,2}$/.test(part);
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/** Turns a provider's model id into the name people know; anything else comes back as it was. */
export function friendlyModelName(raw: string): string {
  // Ids are lower case: a capital means somebody already named it
  if (raw !== raw.toLowerCase()) return raw;
  const id = raw.slice(raw.lastIndexOf("/") + 1);
  if (CLAUDE_ALIASES.includes(id)) return `Claude ${capitalize(id)}`;

  const [head, ...parts] = id.replace(RELEASE_SUFFIX, "").split("-");
  const family = Object.hasOwn(FAMILIES, head) ? FAMILIES[head] : undefined;
  // gpt-oss is the published name of the open models
  if (!family || parts.length === 0 || parts[0] === "oss") return raw;

  const words: string[] = [];
  for (const [i, part] of parts.entries()) {
    if (isShortNumber(part) && isShortNumber(parts[i - 1])) words[words.length - 1] += `.${part}`;
    else if (head === "gpt" && LOWERCASE_WORDS.includes(part)) words.push(part);
    else words.push(i === 0 && family.join === "-" ? part : capitalize(part));
  }
  return `${family.brand}${family.join}${words.join(" ")}`;
}
