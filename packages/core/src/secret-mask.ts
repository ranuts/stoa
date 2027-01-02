const SECRET_PATTERNS: Array<{ name: string; re: RegExp; inCode?: boolean }> = [
  { name: "PRIVATE_KEY", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g },
  { name: "OPENAI_KEY", re: /\bsk-(?:proj-|ant-api\d{2}-|or-v1-|live-|test-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g },
  { name: "STRIPE_KEY", re: /\b(?:sk|rk|pk)_(?:live|test)_[A-Za-z0-9]{20,}\b/g },
  { name: "SLACK_TOKEN", re: /\bxox[baprs]-[0-9A-Za-z-]{10,}(?![0-9A-Za-z-])/g },
  { name: "GITHUB_TOKEN", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g },
  { name: "GITHUB_PAT", re: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g },
  { name: "GOOGLE_API_KEY", re: /\bAIza[0-9A-Za-z_-]{25,}(?![0-9A-Za-z_-])/g },
  { name: "AWS_ACCESS_KEY", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { name: "BEARER_TOKEN", re: /((?:Authorization:\s*)?Bearer\s+)[A-Za-z0-9._~+/=-]{20,}/gi },
  { name: "URI_CREDENTIAL", re: /(\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|rediss?|amqps?|https?|s?ftp):\/\/[^:\s/]+:)[^@\s/]+(@)/gi },
  { name: "JWT", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g },
  { name: "GITLAB_TOKEN", re: /\bglpat-[A-Za-z0-9_-]{20,}/g },
  { name: "WEBHOOK_SECRET", re: /\bwhsec_[A-Za-z0-9+/=]{16,}/g },
  // A line of an env file: the names are upper case and nothing stands around the `=`
  { name: "ENV_SECRET", re: /\b((?:[A-Z0-9_]*(?:API_?KEY|SECRET(?:_?KEY)?|TOKEN|PRIVATE_KEY|ACCESS_KEY|PASSWORD|PASSWD)|(?:[A-Z0-9_]*_)?PASS|[A-Z0-9_]*_PWD)=(?!=))("[^"\n]{4,}"|'[^'\n]{4,}'|[^\s"'`,;)}]{4,})/g },
  { name: "ENV_SECRET", inCode: true, re: /\b([A-Za-z0-9_]*(?:API_KEY|SECRET_KEY|ACCESS_TOKEN|REFRESH_TOKEN|PRIVATE_KEY|SECRET_ACCESS_KEY|PASSWORD)["']?\s*[:=]\s*)(["']?)[^\s"',}]{12,}\2/gi },
];

/**
 * Whether what follows a name like `API_KEY` only refers to a secret or is code, such as
 * `process.env.API_KEY`, `$API_KEY` or `z.string()`. Replacing it would change source code that a
 * coding tool sends and then edits.
 */
function isReference(name: string, raw: string, next: string, inCode = false): boolean {
  const value = raw.replace(/^["']|["']$/g, "");
  if (/^(?:true|false|null|none|undefined|\[REDACTED_\w+\]?)$/i.test(value)) return true;
  // `$name` with digits in it is more likely a password, unless it is written like a variable
  if (/^\$(?:[A-Za-z_]+$|[A-Z_][A-Z0-9_]*$|[({])|^<[A-Za-z _-]*>?$/.test(value)) return true;
  if (/TOKENS?\s*[:=]\s*$/i.test(name) && /^\d{1,9};?$/.test(value)) return true;
  if (/^["']/.test(raw)) return false;
  if (/^(?:process\.env|import\.meta|os\.environ|Deno\.env|Bun\.env)\b/.test(value)) return true;
  if (!inCode) return false;
  const chain = /^[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*/.exec(value)?.[0] ?? "";
  // Random tokens with dots have digits in them; names in code rarely do
  const rest = value.slice(chain.length);
  return chain !== "" && (isCall(rest, next) || (chain.includes(".") && !/\d/.test(chain) && /^[;)]*$/.test(rest)));
}

/** `rest` follows a name: calls and members to the end, or one cut off where its arguments go on. */
function isCall(rest: string, next: string): boolean {
  if (!/^[([]/.test(rest)) return false;
  const open = rest.replace(/^(?:\([^()]*\)|\[[^\]]*\]|\??\.[A-Za-z_$][\w$]*)*/, "");
  if (/^[;)]*$/.test(open)) return true;
  return /^[([]/.test(open) && (/[)\]];?$/.test(open) || /["',\s}]/.test(next));
}

/**
 * Redacts recognized credentials before outbound Cloud API requests.
 * 100% local turns are never altered.
 */
export function maskSecretsForCloud(text: string): { text: string; maskedCount: number } {
  let out = text;
  let maskedCount = 0;

  for (const { name, re, inCode } of SECRET_PATTERNS) {
    out = out.replace(re, (...args) => {
      if (name === "ENV_SECRET") {
        const [all, prefix] = [String(args[0]), String(args[1])];
        const rawVal = all.slice(prefix.length);
        const end = Number(args[args.length - 2]) + all.length;
        const next = String(args[args.length - 1]).charAt(end);
        if (isReference(prefix, rawVal, next, inCode)) return all;
        maskedCount++;
        const quote =
          inCode && rawVal.length >= 2 && (rawVal[0] === '"' || rawVal[0] === "'") && rawVal[rawVal.length - 1] === rawVal[0]
            ? rawVal[0]
            : "";
        return `${prefix}${quote}[REDACTED_${name}]${quote}`;
      }
      maskedCount++;
      if (name === "BEARER_TOKEN") {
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
const PURE_IMAGE_DATA_URI_RE = /^data:image\/[a-z0-9.+-]+;base64,[A-Za-z0-9+/=]+$/i;

export function maskSecretsInPayload(val: unknown): unknown {
  if (typeof val === "string") {
    if (PURE_IMAGE_DATA_URI_RE.test(val)) return val;
    return maskSecretsForCloud(val).text;
  }
  if (Array.isArray(val)) return val.map(maskSecretsInPayload);
  if (val && typeof val === "object") {
    const obj = val as Record<string, unknown>;
    // Preserve Anthropic signed thinking blocks and OpenRouter encrypted reasoning intact
    if (
      obj.type === "thinking" ||
      obj.type === "redacted_thinking" ||
      obj.type === "reasoning.encrypted"
    ) {
      return val;
    }
    // Preserve raw base64 media payloads (Anthropic image/document `source: { type: "base64", data }`)
    if (obj.type === "base64" && typeof obj.data === "string") {
      return val;
    }
    return Object.fromEntries(
      Object.entries(obj).map(([k, v]) => [
        k,
        k === "extra_content" || k === "signature" ? v : maskSecretsInPayload(v),
      ]),
    );
  }
  return val;
}

/** Codes that mean nothing else, whatever stands around them. */
const OVERFLOW_CODE = /context_length_exceeded|exceed_context_size/i;

/** The words of OpenAI, Anthropic, Gemini, Groq, xAI, Moonshot, GLM, Qwen, vLLM and llama-server. */
const OVERFLOW_WORDS =
  /exceeds the available context size|max(?:imum)? (?:context|prompt) length|exceeds? (?:the |this |your )?(?:model(?:'s)? )?(?:maximum )?context (?:window|limit|length)|context window exceeds|too many tokens|prompt (?:is )?too long|prompt exceeds max length|reduce the length of the (?:messages|prompt|input)|input token count.{0,60}exceeds the maximum|exceeded model token limit|range of input length|input is too long|prompt_tokens.{0,40}must be less than max_seq_len|n_ctx/i;

/** Limits that a shorter conversation does not lift: those over time, and those of the answer. */
const OTHER_LIMIT =
  /HTTP 429|please wait|rate[\s_-]?limit|tokens[\s_-]per[\s_-]|per[\s_-]minute|max_(?:completion_|output_|new_)?tokens\W{0,3}(?:is )?too (?:large|high|big)/i;

/**
 * Whether an error says that the conversation does not fit into the model's context window,
 * so that Stoa can compact it and try again.
 */
export function isContextOverflowError(errMsg: string): boolean {
  return OVERFLOW_CODE.test(errMsg) || (OVERFLOW_WORDS.test(errMsg) && !OTHER_LIMIT.test(errMsg));
}

/** The account has nothing left to pay with. Gemini's "exceeded your current quota" also means a limit per minute. */
export const OUT_OF_CREDIT =
  /insufficient[\s_-]?(?:quota|balance|funds|credits?)|credit balance|exceeded_current_quota_error|billing[\s_]hard[\s_]limit|balance is (?:insufficient|not enough|too low)|used all available credits|(?:doesn't|does not) have any credits|余额不足|arrearage|AccountOverdue/i;
