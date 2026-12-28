const SECRET_PATTERNS: Array<{ name: string; re: RegExp }> = [
  { name: "PRIVATE_KEY", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: "OPENAI_KEY", re: /\bsk-(?:proj-|ant-api\d{2}-|or-v1-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g },
  { name: "STRIPE_KEY", re: /\b(?:rk|pk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g },
  { name: "SLACK_TOKEN", re: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/g },
  { name: "GITHUB_TOKEN", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: "GITHUB_PAT", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: "GOOGLE_API_KEY", re: /\bAIza[0-9A-Za-z_-]{25,}\b/g },
  { name: "AWS_ACCESS_KEY", re: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: "BEARER_TOKEN", re: /((?:Authorization:\s*)?Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/gi },
  { name: "URI_CREDENTIAL", re: /(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis|amqp):\/\/[^:\s/]+:)[^@\s/]+(@)/gi },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { name: "ENV_SECRET", re: /\b([A-Za-z0-9_]*(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|SECRET_ACCESS_KEY|PASSWORD)\s*[:=]\s*)(["']?)[^\s"',}]{12,}\2/gi },
];

/**
 * Redacts recognized credentials before outbound Cloud API requests.
 * 100% local turns are never altered.
 */
export function maskSecretsForCloud(text: string): { text: string; maskedCount: number } {
  let out = text;
  let maskedCount = 0;

  for (const { name, re } of SECRET_PATTERNS) {
    out = out.replace(re, (...args) => {
      maskedCount++;
      if (name === "BEARER_TOKEN" || name === "ENV_SECRET") {
        return `${String(args[1] ?? "")}[REDACTED_${name}]`;
      }
      if (name === "URI_CREDENTIAL") {
        return `${String(args[1] ?? "")}[REDACTED_${name}]${String(args[2] ?? "")}`;
      }
      return `[REDACTED_${name}]`;
    });
  }

  return { text: out, maskedCount };
}

/**
 * Deeply redacts recognized credentials in arbitrary JSON-like request payloads,
 * skipping base64 image data URIs to avoid unnecessary scans or false positives.
 */
export function maskSecretsInPayload(val: unknown): unknown {
  if (typeof val === "string") {
    if (val.startsWith("data:image/")) return val;
    return maskSecretsForCloud(val).text;
  }
  if (Array.isArray(val)) return val.map(maskSecretsInPayload);
  if (val && typeof val === "object") {
    return Object.fromEntries(
      Object.entries(val).map(([k, v]) => [k, maskSecretsInPayload(v)]),
    );
  }
  return val;
}

/**
 * Detects canonical context-window overflow errors returned by llama-server
 * or OpenAI-compatible Cloud endpoints so Stoa can compact and retry in-place.
 */
export function isContextOverflowError(errMsg: string): boolean {
  return /exceeds the available context size|context_length_exceeded|maximum context length|too many tokens|prompt is too long|n_ctx/i.test(
    errMsg,
  );
}
