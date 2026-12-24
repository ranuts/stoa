const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "PRIVATE_KEY", re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { name: "OPENAI_KEY", re: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: "GITHUB_TOKEN", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: "GITHUB_PAT", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: "GOOGLE_API_KEY", re: /\bAIza[0-9A-Za-z_-]{25,}\b/g },
  { name: "AWS_ACCESS_KEY", re: /\bAKIA[0-9A-Z]{16}\b/g },
];

/**
 * Redacts recognized credentials before outbound Cloud API requests (inspired
 * by DeepSeek Harness `ui-secret-mask`). 100% local turns are never altered.
 */
export function maskSecretsForCloud(text: string): { text: string; maskedCount: number } {
  let out = text;
  let maskedCount = 0;

  for (const { name, re } of SECRET_PATTERNS) {
    out = out.replace(re, () => {
      maskedCount++;
      return `[REDACTED_${name}]`;
    });
  }

  return { text: out, maskedCount };
}

/**
 * Detects canonical context-window overflow errors returned by llama-server
 * or OpenAI-compatible Cloud endpoints so Stoa can compact and retry in-place.
 */
export function isContextOverflowError(errMsg: string): boolean {
  return /exceeds the available context size|context_length_exceeded|maximum context length|too many tokens|n_ctx/i.test(
    errMsg,
  );
}
