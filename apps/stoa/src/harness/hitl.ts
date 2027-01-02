import * as fs from "fs/promises";
import { untracked } from "nsh";
import path from "path";
import { safeHomedir } from "../platform";
import { MAX_BACKUP_BYTES } from "./write-backups";
import type { RiskReasonCode } from "./tools/registry";
import { hasDestructiveName, isExternalTool, isMutatingTool, toolDisplayName } from "./tools/schema";
import {
  globMatchesSensitiveName,
  hiddenCredentialPath,
  isSensitivePath,
  normalizePosixPath,
  resolveSymlinkTarget,
  resolveToolPath,
  runsLater,
} from "./tools/sandbox";

export type { RiskReasonCode };
export type RiskLevel = "normal" | "high";

export interface ToolRiskAssessment {
  level: RiskLevel;
  code?: RiskReasonCode;
  reason?: string;
}

// Where a command name can start: the line, after a separator, or inside quotes / $(…) passed to
// another shell, optionally behind wrappers such as `env`, `xargs` or `VAR=1`, or a path prefix.
// Shell words and wrappers that put the command right after their own dash options
const PLAIN_PREFIX =
  "(?:(?:(?:/[^\\s]*/)?(?:command|builtin|nohup|time|setsid)|if|elif|while|until|then|do|else)\\b(?:\\s+-\\S+)*|!|\\w+=\\S*)\\s+";
// These also take values before the command (`xargs -n 1 rm`, `timeout 5 rm`)
const VALUE_PREFIX =
  "(?:/[^\\s]*/)?(?:env|exec|timeout|nice|ionice|stdbuf|caffeinate|xargs|watch|parallel)\\b(?:\\s+-\\S+)*(?:\\s+[^\\s;&|]+){0,6}?\\s+";
const cmdStart = (separators: string, valuePrefix: string) =>
  `(?:^|[${separators}])[^\\S\\n\\r]*(?:${PLAIN_PREFIX})*(?:${valuePrefix}(?:${PLAIN_PREFIX})*){0,4}(?:/[^\\s]*/)?`;
const CMD_START = cmdStart(";&|\\n\\r`(\"'{)", VALUE_PREFIX);
const ARGS = "[^;&|\\n]*";

const GIT_PREFIX = "git(?:\\s+(?:-[Cc]\\s+\\S+|-\\S+))*\\s+";
const HIGH_RISK_COMMANDS = [
  "(?:sudo|doas|mkfs(?:\\.\\w+)?|shutdown|reboot|halt|poweroff|shred|truncate|eval)(?=$|[\\s;&|<>()\"'`}])",
  `rm\\s${ARGS}(?:-\\w*r|--recursive)`,
  "dd\\s+(?:if|of)=",
  `find\\s${ARGS}\\s-(?:delete|exec|execdir|ok|okdir)\\b`,
  "chmod\\s+(?:-R\\s+)?0?777\\b",
  `(?:chmod|chown)\\s${ARGS}(?:-\\w*R|--recursive)`,
  "diskutil\\s+(?:erase|partition|apfs\\s+delete)",
  "crontab\\s+-r",
  `${GIT_PREFIX}reset\\s${ARGS}--hard`,
  `${GIT_PREFIX}clean\\s${ARGS}(?:-\\w*f|--force)`,
  `${GIT_PREFIX}push\\b${ARGS}\\s(?:--force|--delete|--mirror|-\\w*[fd]\\b|[+:]\\S)`,
  `${GIT_PREFIX}branch\\s${ARGS}(?:-\\w*D|--delete)`,
  `${GIT_PREFIX}checkout\\s(?:${ARGS}\\s)?(?:--|\\.|-f)(?:\\s|$)`,
  `${GIT_PREFIX}(?:restore|filter-branch|filter-repo)\\b`,
  `${GIT_PREFIX}stash\\s+(?:drop|clear)`,
  // Code that is only known once it runs
  `(?:ba|z|da|k|fi)?sh\\s${ARGS}-\\w*c\\s+["']?(?:\\$\\(|\`)`,
  `(?:curl|wget|base64)\\b[^\\n]*\\|\\s*(?:/[^\\s]*/)?(?:(?:ba|z|da)?sh|python3?|node|perl|ruby|bun)\\b`,
  // Windows PowerShell / CMD destructive, registry, and dynamic-execution primitives
  `remove-item\\s${ARGS}-(?:recurse|r|force|fo)\\b`,
  `(?:del|erase|rmdir|rd)\\s${ARGS}/(?:s|q)\\b`,
  `(?:invoke-expression|iex)(?=$|[\\s;&|<>()\"'\`}])`,
  `(?:invoke-webrequest|invoke-restmethod|iwr|irm)\\b[^\\n]*\\|\\s*(?:invoke-expression|iex)\\b`,
  `(?:format-volume|clear-disk|stop-computer|restart-computer)\\b`,
  `reg(?:\\.exe)?\\s+(?:add|delete|import|export)\\b`,
  `certutil(?:\\.exe)?\\s${ARGS}-(?:urlcache|decode|encode)\\b`,
];
const HIGH_RISK_SHELL_RE = new RegExp(`${CMD_START}(?:${HIGH_RISK_COMMANDS.join("|")})`, "i");
// Matching grows with the square of the length on hostile input; a command this long deserves a look anyway
const MAX_CHECKED_COMMAND_CHARS = 4000;

function isHighRiskCommand(cmd: string): boolean {
  if (cmd.length > MAX_CHECKED_COMMAND_CHARS || HIGH_RISK_SHELL_RE.test(cmd)) return true;
  // The shell runs `'rm'`, `r''m`, and `\rm` like `rm`
  const unquoted = cmd.replace(/(["'])([\w./-]*)\1/g, "$2").replace(/\\(?=[a-z])/gi, "");
  return unquoted !== cmd && HIGH_RISK_SHELL_RE.test(unquoted);
}

// The sandbox confines the command itself, not the apps and services these start. `open` is an
// everyday word, so only wrapper values that cannot be a word are skipped (`xargs -n 1 open`).
const OPTION_PREFIX =
  "(?:/[^\\s]*/)?(?:env|exec|timeout|nice|caffeinate|xargs)\\b(?:\\s+(?:-[IJLnPsu]\\s+\\S+|-(?![IJLnPsu]\\s)\\S*|\\d\\S*|[A-Za-z_]\\w*=\\S*))*\\s+";
const UNCONFINED_COMMAND_RE = new RegExp(
  `${cmdStart(";&|\\n\\r`({", OPTION_PREFIX)}(?:(?:open|osascript|launchctl|docker|docker-compose|podman|nerdctl|tmux|screencapture|start-process)(?=$|[\\s;&|<>)])|curl\\s${ARGS}--(?:abstract-)?unix-socket\\b)`,
  "i",
);

// These sign in with keys and tokens that the sandbox hides, or read them
const USES_LOGINS_RE = new RegExp(
  `${CMD_START}(?:git(?:\\s+(?:-[Cc]\\s+\\S+|-\\S+))*\\s+(?:push|pull|fetch|clone|ls-remote)(?=$|[\\s;&|<>)])|gh\\s+(?!--)|ssh-add(?=$|[\\s;&|<>)])|(?:ssh|scp|sftp|security)\\s|rsync\\s${ARGS}\\s[\\w.@-]+::?\\S)`,
);

// Its settings and logins are in a folder that the sandbox hides
const USES_DOCKER_RE = /\b(?:docker|podman|nerdctl)\b/;

export interface ShellAccess {
  sandboxMode?: "unrestricted";
  sandboxExceptions: { allowAppLaunch: boolean; allowCredentials: boolean; readableCredentials: string[] };
}

/**
 * What a shell call openly needs beyond the sandbox. Each of these makes the call high risk, so
 * the user has seen and approved it; what a script does out of sight stays blocked.
 */
export function shellAccess(rawArgs: string, workspaceDir?: string): ShellAccess {
  try {
    const { command, outsideSandbox } = JSON.parse(rawArgs) as { command?: unknown; outsideSandbox?: unknown };
    const visible = asShellReads(String(command ?? "")) ?? "";
    const allowAppLaunch = UNCONFINED_COMMAND_RE.test(visible);
    return {
      ...(outsideSandbox === true ? { sandboxMode: "unrestricted" as const } : {}),
      sandboxExceptions: {
        allowAppLaunch,
        allowCredentials:
          USES_LOGINS_RE.test(visible) || (allowAppLaunch && USES_DOCKER_RE.test(visible)),
        readableCredentials: hiddenFilesNamed(visible, workspaceDir),
      },
    };
  } catch {
    return { sandboxExceptions: { allowAppLaunch: false, allowCredentials: false, readableCredentials: [] } };
  }
}

const LOCAL_ADDRESS_RE = /^(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]\S*)?$/;
const PROXY_ENV_RE = /\b(?:https?_proxy|all_proxy|no_proxy|curl_home|wgetrc)=/i;
const CURL_VALUE_OPTION_RE =
  /\s(?:-[A-Za-z]*[HoXdFTuAmwbce]|--(?:header|output|request|data(?:-\w+)*|json|form|upload-file|user|user-agent|max-time|write-out|cookie|cookie-jar|post-file|body-file|method))(?:\s+|=)\S+/g;
const CURL_REDIRECTS_RE = /\s(?:-\w*[xK]|--(?:config|connect-to|resolve|proxy|preproxy|socks\w*|url|doh-url|next))(?=[\s=]|$)/;
/** The only address in the command is this computer. A word of unknown meaning counts as another one. */
function staysLocal(part: string): boolean {
  if (PROXY_ENV_RE.test(part)) return false;
  if (
    /\b(?:nc|ncat|netcat)(?:\s+-\S+)*\s+(?:localhost|127\.0\.0\.1)\s+\d+\s*$/.test(part) &&
    !/\s(?:-[A-Za-z]*[xX]|--proxy(?:-\w+)?)(?=[\s=]|$)/.test(part)
  ) {
    return true;
  }
  const args = /\b(?:curl|wget)(\s.*)$/.exec(part)?.[1];
  if (!args || CURL_REDIRECTS_RE.test(args)) return false;
  const words = args.replace(CURL_VALUE_OPTION_RE, " ").replace(/\d*[<>]+\s*\S+/g, " ").split(/\s+/);
  if (words.some((w) => w.startsWith("-") && w.includes("://"))) return false;
  const addresses = words.filter((w) => w && !w.startsWith("-"));
  return addresses.length === 1 && LOCAL_ADDRESS_RE.test(addresses[0]);
}

const SENDS_FILES_RE = new RegExp(
  `${CMD_START}(?:curl(?=\\s)${ARGS}(?:\\s-[A-Za-z]*[TK]|--(?:upload-file|config)\\b|\\s(?:-\\w*d|--data(?:-\\w+)?|--json)[\\s=]*[@$]|\\s(?:-\\w*d|--data(?:-\\w+)?|--json)[\\s=]+["']?\\$[\\w{]|\\s--(?:data|url)-(?:urlencode|query)[\\s=]*\\S*@|\\s(?:-\\w*F|--form)[\\s=]*\\S*=[@<])|(?:curl|wget)\\s${ARGS}(?:\\$\\(|\`|\\$[\\w{]|\\$(?![\\w{]))|wget\\s${ARGS}--(?:post-file|body-file|config)\\b|(?:scp|sftp)\\s|rsync\\s${ARGS}\\s[\\w.@-]+::?\\S|(?:nc|ncat|netcat)\\s)`,
);

const SENDS_FILES_QUICK_RE = /\b(?:curl|wget|scp|sftp|rsync|nc|ncat|netcat)\b/;

/** Whether the command sends files to another machine, where nothing masks what is in them. */
function sendsFiles(visible: string): boolean {
  if (!SENDS_FILES_QUICK_RE.test(visible)) return false;
  return visible
    .split(/[;&|\n]+/)
    .some((part) => SENDS_FILES_RE.test(part) && !staysLocal(part));
}

/** Stands for a space inside one quoted path, so that the path stays one word. */
const KEPT_SPACE = "\u0001";
/** Stands for a quoted `{`, which the shell does not expand. */
const KEPT_BRACE = "\u0002";
// `${line%% #*}` is no comment; a comment comes before the quotes, as an apostrophe in it opens none
const SHELL_QUOTED_RE = /\$\{[^{}'"\\\n]*\}|(?<![^\s;&|()]|\\[\s;&|()])#[^\n]*|\\([\s\S])|\$'((?:[^'\\]|\\[\s\S])*)'|'([^']*)'|\$?"((?:[^"\\]|\\[\s\S])*)"/g;
const SHELL = "(?:ba|z|da|k|fi)?sh";
const INTERPRETER = `(?:${SHELL}|python[\\d.]*|node|bun|deno|ruby|perl|php)`;
const SHELL_CODE_ARG_RE = new RegExp(`\\b${SHELL}\\b[^;&|\\n]*\\s-\\w*c\\s*\\$?$|\\benv\\b[^;&|\\n]*\\s(?:-\\w*S|--split-string)[\\s=]*$`);
const INTERPRETER_RE = new RegExp(`\\b${INTERPRETER}\\b`);
// `… | sh`, `… | python3 -` and `sh <<< …`: the text is run, not shown
// Uses `[ \t]` (never `\s` across newlines) and is gated by a quick syntax pre-check so hostile inputs never backtrack.
const RUNS_ITS_INPUT_HINT_RE = /\||<<<|[<>]\(/;
const RUNS_ITS_INPUT_RE = new RegExp(
  `\\|&?[ \\t]*(?:[({][ \\t]*)?(?:[\\w./=-]+[ \\t]+){0,4}?(?:[\\w./-]*/)?${INTERPRETER}(?:[ \\t]+-(?!\\w*[cepr]\\b)\\S*)*(?:[ \\t]+/dev/stdin)?[ \\t]*(?=$|[;&|)<>\\n])|\\b${INTERPRETER}\\b[^;&|\\n]*<<<|(?:\\b(?:${SHELL}|source)|(?:^|[;&|\\n])[ \\t]*\\.)(?:[ \\t]+-\\S+)*[ \\t]+<\\(|\\|&?[ \\t]*[({][^)}\\n]*[ \\t;&]${SHELL}[ \\t]*[;)}]|>\\([ \\t]*${SHELL}\\b`,
);
const SCRIPT_CODE_ARG_RE = /\b(?:python[\d.]*|node|bun|deno|ruby|perl|php)\b[^;&|\n]*\s-\w*[cepr]\s*$/;
const HEREDOC_RE = /^([^\n]*?)<<-?[ \t]*(["']?)(\w+)\2([^\n]*)\n[\s\S]*?\n[ \t]*\3[ \t]*$/gm;

const MAX_SUBSTITUTION_DEPTH = 8;

/**
 * Extracts arbitrarily nested `$(...)` and `` `...` `` command substitutions with balanced-paren
 * lexing (handling quotes and backslash escapes). Marks `unbalanced = true` on unclosed or deeply
 * nested substitutions so callers fail closed.
 */
function extractCommandSubstitutions(
  input: string,
  depth = 0,
): { text: string; substitutions: string[]; unbalanced: boolean } {
  if (!input.includes("$(") && !input.includes("`")) {
    return { text: input, substitutions: [], unbalanced: false };
  }
  if (depth > MAX_SUBSTITUTION_DEPTH) {
    return { text: "", substitutions: [], unbalanced: true };
  }
  const substitutions: string[] = [];
  let out = "";
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === "\\" && i + 1 < input.length) {
      out += input.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "$" && input[i + 1] === "(") {
      let j = i + 2;
      let parens = 1;
      let inSingle = false;
      let inDouble = false;
      while (j < input.length && parens > 0) {
        const c = input[j];
        if (!inSingle && c === "\\" && j + 1 < input.length) {
          j += 2;
          continue;
        }
        if (!inDouble && c === "'") {
          inSingle = !inSingle;
          j++;
          continue;
        }
        if (!inSingle && c === '"') {
          inDouble = !inDouble;
          j++;
          continue;
        }
        if (!inSingle && !inDouble) {
          if (c === "(") parens++;
          else if (c === ")") parens--;
        }
        j++;
      }
      if (parens !== 0) return { text: out, substitutions, unbalanced: true };
      const inner = input.slice(i + 2, j - 1);
      substitutions.push(inner);
      out += "$";
      i = j;
      continue;
    }
    if (ch === "`") {
      let j = i + 1;
      let closed = false;
      while (j < input.length) {
        if (input[j] === "\\" && j + 1 < input.length) {
          j += 2;
          continue;
        }
        if (input[j] === "`") {
          closed = true;
          j++;
          break;
        }
        j++;
      }
      if (!closed) return { text: out, substitutions, unbalanced: true };
      substitutions.push(input.slice(i + 1, j - 1));
      out += "$";
      i = j;
      continue;
    }
    out += ch;
    i++;
  }
  return { text: out, substitutions, unbalanced: false };
}

const STARTS_PROGRAMS_RE = /system|popen|exec|spawn|subprocess|\brun\b|\bcall\b|\$`|%x/i;

/** The words of a script; where it can start programs, each text in it may be a command. */
function scriptWords(code: string): string {
  if (!STARTS_PROGRAMS_RE.test(code)) return code.replace(/[^\w./~-]+/g, " ");
  return code
    .split(/(["'])((?:(?!\1)[^\\\n]|\\.)*)\1/)
    .map((part, i) => (i % 3 === 1 ? "" : part.replace(/[^\w./~-]+/g, " ").trim()))
    .join(";");
}

/** The text of `$'…'`, where a character can be written as its number. */
function ansiCText(text: string): string {
  return text.replace(
    /\\(?:x([\da-fA-F]{1,2})|u([\da-fA-F]{1,4})|U([\da-fA-F]{1,8})|([0-7]{1,3})|([\s\S]))/g,
    (_all, hex?: string, short?: string, long?: string, octal?: string, other?: string) => {
      const digits = hex ?? short ?? long;
      if (digits) return String.fromCodePoint(Number.parseInt(digits, 16));
      if (other === "n") return "\n";
      if (octal) return String.fromCharCode(Number.parseInt(octal, 8));
      return other && /[abefrtv]/.test(other) ? " " : (other ?? "");
    },
  );
}

/** `server key.pem`, unlike a query that ends in a field called `.key`. */
const isSpacedFileName = (text: string) =>
  /^[\w. -]+$/.test(text) && !/\.key$/i.test(text) && isSensitivePath(`/${text}`);

/**
 * The command without the text it merely carries: quoted sentences and here-documents go,
 * quoted paths and code handed to another shell stay.
 */
function withoutQuotedText(cmd: string, depth = 0): string {
  if (depth > MAX_SUBSTITUTION_DEPTH) throw new Error("nested substitutions too deep");
  const isRun = RUNS_ITS_INPUT_HINT_RE.test(cmd) && RUNS_ITS_INPUT_RE.test(cmd);
  const noDocs = cmd.replace(HEREDOC_RE, (all, before: string, quote: string, _tag, after: string) => {
    if (isRun || INTERPRETER_RE.test(before)) return all;
    if (quote) return `${before}${after}`;
    // Without quotes around the tag the shell still runs what is in `$( )` and backticks
    const extracted = extractCommandSubstitutions(all.slice(before.length), depth);
    if (extracted.unbalanced) throw new Error("unbalanced heredoc substitution");
    const run = extracted.substitutions.map((code) => withoutQuotedText(code, depth + 1));
    return `${before}${after}${run.map((code) => `;${code};`).join("")}`;
  });
  return noDocs.replace(
    SHELL_QUOTED_RE,
    (
      all: string,
      escaped: string | undefined,
      ansiC: string | undefined,
      single: string | undefined,
      double: string | undefined,
      at: number,
    ) => {
      if (all.startsWith("${")) return all;
      // Its words stay: inside backticks a comment ends at the closing one, and what follows runs
      if (all.startsWith("#")) return all.replace(/["'\\]/g, "");
      if (escaped !== undefined) {
        if (escaped === "\n") return "";
        return /\s/.test(escaped) ? KEPT_SPACE : escaped.replace("{", KEPT_BRACE);
      }
      const inner = ansiC === undefined ? (single ?? double ?? "") : ansiCText(ansiC);
      // `.e""nv` is one word
      const around = `${noDocs[at - 1] ?? ""}${noDocs[at + all.length] ?? ""}`;
      if (!inner && /[^\s;&|<>()]/.test(around)) return "";
      const code = double === undefined ? inner : inner.replace(/\\(["\\$`])/g, "$1");
      const before = noDocs.slice(Math.max(0, at - 200), at);
      if (isRun) return `;${withoutQuotedText(code, depth + 1)};`;
      if (SHELL_CODE_ARG_RE.test(before)) return `;${withoutQuotedText(code, depth + 1)};`;
      if (SCRIPT_CODE_ARG_RE.test(before)) return scriptWords(code);
      const substituted: string[] = [];
      let text = inner;
      if (double !== undefined) {
        const extracted = extractCommandSubstitutions(inner, depth);
        if (extracted.unbalanced) throw new Error("unbalanced quoted substitution");
        text = extracted.text;
        for (const sub of extracted.substitutions) {
          substituted.push(withoutQuotedText(sub, depth + 1));
        }
        // Fail closed if any unescaped substitution marker still remains
        if (/(?:^|[^\\])(?:\$\(|`)/.test(text)) throw new Error("residual command substitution");
      }
      const isPath =
        !/[\s;&|()<>`]/.test(text) || /^[~$]|\//.test(text) || around.includes("/") || isSpacedFileName(text);
      const word = isPath ? text.replace(/[\s;&|()<>`]/g, KEPT_SPACE).replace(/(?<!\$)\{/g, KEPT_BRACE) : "";
      return `${word || (substituted.length > 0 ? "$" : "_")}${substituted.map((s) => `;${s};`).join("")}`;
    },
  );
}

/** Characters looked at while expanding braces; nothing written by hand comes near it. */
const MAX_BRACE_WORK = 100_000;
const BRACE_RANGE_RE = /(?<!\$)\{-?\w+\.\.-?\w+(?:\.\.-?\w+)?\}/g;

/** The words that the shell makes of `a{b,c}`. */
function expandWord(word: string, budget: { left: number }): string[] {
  for (let open = word.indexOf("{"); open >= 0; open = word.indexOf("{", open + 1)) {
    if (word[open - 1] === "$") continue;
    const parts: string[] = [];
    let depth = 0;
    let from = open + 1;
    for (let i = open; i < word.length; i++) {
      if (--budget.left < 0) throw new Error("too many braces");
      const char = word[i];
      if (char === "{") depth++;
      else if (char === "}") depth--;
      if ((char === "," && depth === 1) || depth === 0) {
        parts.push(word.slice(from, i));
        from = i + 1;
      }
      if (depth > 0) continue;
      if (parts.length < 2) break;
      const before = word.slice(0, open);
      const ends = expandWord(word.slice(from), budget);
      return parts
        .flatMap((part) => expandWord(part, budget))
        .flatMap((part) =>
          ends.map((end) => {
            budget.left -= before.length + part.length + end.length + 1;
            if (budget.left < 0) throw new Error("too many braces");
            return `${before}${part}${end}`;
          }),
        );
    }
  }
  return [word];
}

/**
 * The command as the shell reads it: quotes joined, braces expanded, carried text left out. Null
 * when the braces make too many words to look at.
 */
function asShellReads(cmd: string): string | null {
  if (cmd.length > MAX_CHECKED_COMMAND_CHARS) return null;
  const budget = { left: MAX_BRACE_WORK };
  try {
    const read = withoutQuotedText(cmd)
      .replace(BRACE_RANGE_RE, "*")
      .replace(/[^\s;&|<>()`]*\{[^\s;&|<>()`]*/g, (word) => expandWord(word, budget).join(" "));
    return read.length > Math.max(cmd.length, 2 * MAX_CHECKED_COMMAND_CHARS) ? null : read;
  } catch {
    return null;
  }
}

const PATTERN_COMMANDS = new Set(["grep", "egrep", "fgrep", "rg", "ag", "sed", "awk", "jq"]);
const TEMPLATE_FILE_RE = /\.(?:example|sample|template|dist)(?:\.bak)?$/i;

/** The words of the command that name a file that usually holds credentials. */
function sensitiveFilesNamed(visible: string): string[] {
  const found: string[] = [];
  const seenCandidates = new Set<string>();
  const tokens = visible.replace(/\bhttps?:\/\/\S+/gi, "_").split(/([;&|\n\r()`]+)/);
  for (let t = 0; t < tokens.length; t += 2) {
    const segment = tokens[t];
    if (!segment || !segment.trim()) continue;
    const isPipedOut = tokens[t + 1] === "|";
    const redirected = [...segment.matchAll(/[<>]\s*([^\s<>]+)/g)].map((m) => m[1]);
    const words = segment
      .replace(/\d*[<>]+\s*[^\s<>]+/g, " ")
      .replace(/\s--exclude(?:-dir)?(?:=|\s+)\S+/g, " ")
      .split(/\s+/)
      .filter(Boolean);
    const start = words.findIndex((w) => !/^\w+=/.test(w));
    const command = words[start]?.replace(/^.*\//, "") ?? "";
    let files = words;
    if ((command === "echo" || command === "printf") && !isPipedOut) {
      files = words.slice(0, Math.max(0, start));
    } else if (command === "git") {
      files = words.filter(
        (w, i) => !w.startsWith("--message=") && !/^(?:-[a-z]*m|--message)$/.test(words[i - 1] ?? ""),
      );
    } else if (PATTERN_COMMANDS.has(command)) {
      // The first argument is what to look for, not a file
      const explicit = words.findIndex((w) => /^(?:-\w*e|--regexp|--expression)$/.test(w));
      const isGiven = words.some((w) => /^(?:-\w*f$|--(?:regexp|expression)=|--file(?:=|$))/.test(w));
      const first = isGiven ? -1 : words.findIndex((w, i) => i > start && !w.startsWith("-"));
      const pattern = explicit >= 0 ? explicit + 1 : first;
      files = words.filter((_, i) => i !== pattern);
    }
    const candidates = [...files, ...redirected].flatMap((w) =>
      w
        .split(/[=,@{}\u0002]+/)
        .flatMap((part) => (/^[A-Za-z]:[/\\]/.test(part) ? [part] : part.split(":"))),
    );
    for (const candidate of candidates) {
      if (!candidate || seenCandidates.has(candidate)) continue;
      seenCandidates.add(candidate);
      const file = candidate.replaceAll(KEPT_SPACE, " ");
      if (!file || file.startsWith("!") || TEMPLATE_FILE_RE.test(file)) continue;
      const expanded = file.replace(/^\$\{HOME\}(?=[/\\]|$)|^\$HOME(?=[/\\]|$)/, "~");
      const checkPath =
        expanded === "~" || expanded.startsWith("~/") || expanded.startsWith("~\\")
          ? resolveToolPath(expanded)
          : /^[A-Za-z]:[/\\]/.test(expanded) || expanded.startsWith("/")
            ? expanded
            : `/${expanded}`;
      if (isSensitivePath(checkPath) || globMatchesSensitiveName(file)) found.push(file);
    }
  }
  return found;
}

/** The files among them that the sandbox hides; a pattern stands for the folder it looks in. */
function hiddenFilesNamed(visible: string, workspaceDir?: string): string[] {
  const files = sensitiveFilesNamed(visible.replace(/\$HOME\b|\$\{HOME\}/g, "~")).flatMap((file) => {
    const pattern = file.search(/[*?[$]/);
    const literal = pattern < 0 ? file : file.slice(0, file.lastIndexOf("/", pattern) + 1);
    const hidden = literal && hiddenCredentialPath(resolveToolPath(literal, workspaceDir ?? safeHomedir()));
    return hidden ? [hidden] : [];
  });
  return [...new Set(files)];
}

const SHELL_METACHAR_RE = /[;&|$`()<>\n\r]/;

/**
 * Only explicitly safe read-only shell commands (or safe git subcommands) may
 * be granted session-wide approval (`allow-session`). Interpreters, network
 * tools, and exec-capable binaries (`find`, `xargs`, `git -c`, `python3`, etc.)
 * must always prompt individually.
 */
const SAFE_SESSION_SHELL_BINS = new Set([
  "ls",
  "pwd",
  "cat",
  "head",
  "tail",
  "wc",
  "grep",
  "rg",
  "echo",
  "which",
  "uname",
  "date",
  "whoami",
  "tree",
  "stat",
  "file",
]);

const SAFE_GIT_SUBCOMMANDS = new Set(["status", "diff", "log", "branch", "show", "rev-parse"]);

const GIT_BRANCH_MUTATING_FLAGS = new Set([
  "-d",
  "-D",
  "-m",
  "-M",
  "-c",
  "-C",
  "-f",
  "--delete",
  "--move",
  "--copy",
  "--force",
  "--edit-description",
  "--set-upstream-to",
  "--unset-upstream",
]);

function hasUnsafeShellArgs(firstToken: string, tokens: string[]): boolean {
  const rest = tokens.slice(1);
  if (firstToken === "rg") {
    return rest.some((t) => t === "--pre" || t.startsWith("--pre="));
  }
  if (firstToken === "git") {
    const sub = tokens[1] ?? "";
    const subArgs = tokens.slice(2);
    if (sub === "diff" || sub === "log" || sub === "show") {
      return subArgs.some(
        (t) => t === "--output" || t.startsWith("--output=") || t === "--ext-diff",
      );
    }
    if (sub === "branch") {
      for (const t of subArgs) {
        if (GIT_BRANCH_MUTATING_FLAGS.has(t) || t.startsWith("--set-upstream-to=")) return true;
        // Any bare positional arg on `git branch` creates a branch unless accompanied by a query flag
        if (!t.startsWith("-")) {
          const isQuery = subArgs.some(
            (f) => f === "--list" || f === "-l" || f === "--contains" || f === "--no-contains" || f === "--merged" || f === "--no-merged",
          );
          if (!isQuery) return true;
        }
      }
    }
  }
  return false;
}

/** Whether a shell call only looks, such as `ls` or `git status`. */
export function isReadOnlyShellCall(toolName: string, rawArgs: string): boolean {
  return toolName === "run_shell" && approvalScopeKey(toolName, rawArgs).key !== null;
}

/**
 * Computes a session approval key. For `run_shell` it covers only the exact
 * command that was shown, because harmless binaries turn unsafe through their
 * arguments (`cat <any path>`, `rg --pre sh`, `git diff --output=…`). Returns
 * `null` for calls that must ALWAYS prompt individually.
 */
export function approvalScopeKey(
  toolName: string,
  rawArgs: string,
  workspaceDir?: string,
): { key: string | null; label: string } {
  const risk = assessToolRisk(toolName, rawArgs, workspaceDir);
  if (risk.level === "high") {
    return { key: null, label: "" };
  }
  if (isExternalTool(toolName)) {
    // The same tool can reach anything its arguments name, so the grant covers these arguments only
    const args = rawArgs.trim();
    const shown = args === "{}" ? "" : args;
    return {
      key: `${toolName}:${args}`,
      label: `${toolDisplayName(toolName)} ${shown.length > 80 ? `${shown.slice(0, 80)}…` : shown}`.trim(),
    };
  }
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    if (toolName === "run_shell") {
      const cmd = String(parsed.command ?? "").trim();
      if (!cmd || SHELL_METACHAR_RE.test(cmd)) {
        return { key: null, label: "" };
      }
      const tokens = cmd.split(/\s+/);
      const firstToken = tokens[0]?.replace(/^.*\//, "") ?? "";
      if (hasUnsafeShellArgs(firstToken, tokens)) {
        return { key: null, label: "" };
      }
      if (firstToken === "git") {
        const sub = tokens[1] ?? "";
        if (SAFE_GIT_SUBCOMMANDS.has(sub)) {
          return { key: `run_shell:${cmd}`, label: cmd };
        }
        return { key: null, label: "" };
      }
      if (firstToken && SAFE_SESSION_SHELL_BINS.has(firstToken)) {
        return { key: `run_shell:${cmd}`, label: cmd };
      }
      return { key: null, label: "" };
    }
    if (toolName === "write_text_file" || toolName === "edit_file") {
      if (!workspaceDir) {
        return { key: null, label: "" };
      }
      const p = String(parsed.path ?? "").trim();
      const resolved = p ? resolveToolPath(p, workspaceDir) : normalizePosixPath(workspaceDir);
      const normWs = normalizePosixPath(workspaceDir);
      const dir = path.dirname(resolved);
      return { key: `file_write:${dir}`, label: dir === normWs ? "workspace" : dir };
    }
  } catch {
    // fall through
  }
  return { key: toolName, label: toolName };
}

/**
 * Classifies whether a mutating tool call is high-risk (destructive shell
 * command, arbitrary browser JS execution, unsandboxed AppleScript, or writing
 * outside the bound workspace).
 */
export function assessToolRisk(
  toolName: string,
  rawArgs: string,
  workspaceDir?: string,
): ToolRiskAssessment {
  if (toolName === "chrome__evaluate_script") {
    return {
      level: "high",
      code: "chrome_script",
      reason: "Executes arbitrary JavaScript inside a logged-in Chrome tab",
    };
  }
  if (toolName === "run_applescript") {
    return {
      level: "high",
      code: "applescript",
      reason: "Executes unsandboxed macOS AppleScript outside Seatbelt",
    };
  }
  if (toolName === "open_app_or_url") {
    return {
      level: "high",
      code: "unconfined_command",
      reason: "Starts apps or services that the sandbox does not confine",
    };
  }
  if (toolName === "sim__launch_app") {
    return {
      level: "high",
      code: "unconfined_command",
      reason: "Installs or launches apps or URLs on a simulator or connected device",
    };
  }
  if (toolName.startsWith("sim__") && isMutatingTool(toolName)) {
    try {
      const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
      const devId = String(parsed.deviceId ?? "").trim();
      // Non-UUID, non-emulator-, non-avd: deviceId indicates a physical USB Android device
      const looksPhysicalAndroid =
        devId.length > 0 &&
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(devId) &&
        !devId.startsWith("emulator-") &&
        !devId.startsWith("avd:");
      if (looksPhysicalAndroid) {
        return {
          level: "high",
          code: "unconfined_command",
          reason: "Controls a connected physical mobile device outside the sandbox",
        };
      }
    } catch {
      // ignore malformed args
    }
  }
  if (isExternalTool(toolName) && isMutatingTool(toolName) && hasDestructiveName(toolName)) {
    return {
      level: "high",
      code: "destructive_external",
      reason: "The tool deletes, sends or publishes something",
    };
  }
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    if (toolName === "run_shell") {
      if (parsed.outsideSandbox === true) {
        return {
          level: "high",
          code: "outside_sandbox",
          reason: "The command runs outside the sandbox and can change any of your files",
        };
      }
      const cmd = String(parsed.command ?? "");
      const visible = asShellReads(cmd);
      if (visible === null || isHighRiskCommand(cmd) || (visible !== cmd && isHighRiskCommand(visible))) {
        return {
          level: "high",
          code: "destructive_shell",
          reason: "Destructive or privileged shell command",
        };
      }
      if (UNCONFINED_COMMAND_RE.test(visible)) {
        return {
          level: "high",
          code: "unconfined_command",
          reason: "Starts apps or services that the sandbox does not confine",
        };
      }
      if (sensitiveFilesNamed(visible).length > 0) {
        return {
          level: "high",
          code: "secret_file",
          reason: "The command names a file that usually holds credentials",
        };
      }
      if (sendsFiles(visible)) {
        return {
          level: "high",
          code: "sends_files",
          reason: "The command sends files to another machine",
        };
      }
      if (USES_LOGINS_RE.test(visible)) {
        return {
          level: "high",
          code: "uses_logins",
          reason: "The command signs in to other machines with your keys or saved logins",
        };
      }
    }
    if (toolName === "write_text_file" || toolName === "edit_file") {
      if (runsLater(resolveToolPath(String(parsed.path ?? ""), workspaceDir))) {
        return {
          level: "high",
          code: "runs_later",
          reason: "Git, the terminal, an AI program or the next login obeys what is in this file",
        };
      }
      if (!workspaceDir) {
        return {
          level: "high",
          code: "write_no_workspace",
          reason: "Writes to local filesystem without a bound workspace",
        };
      }
      const target = String(parsed.path ?? "").trim();
      if (target) {
        const resolvedRoot = normalizePosixPath(workspaceDir);
        const resolvedTarget = resolveToolPath(target, workspaceDir);
        const isWin = /^[A-Z]:\//.test(resolvedRoot) || /^[A-Z]:\//.test(resolvedTarget);
        const a = isWin ? resolvedTarget.toLowerCase() : resolvedTarget;
        const b = isWin ? resolvedRoot.toLowerCase() : resolvedRoot;
        if (a !== b && !a.startsWith(`${b}/`)) {
          return {
            level: "high",
            code: "write_outside_workspace",
            reason: "Writes outside bound workspace folder",
          };
        }
      }
    }
  } catch {
    // ignore malformed args
  }
  return { level: "normal" };
}

/**
 * Produces a compact unified-style `- / +` preview when overwriting an existing
 * file, or a clean new-file preview when creating one.
 */
const DIFF_CONTEXT_LINES = 2;
/** Lines of an approval preview; the card builds them page by page. */
const APPROVAL_DIFF_LINES = 5000;
/** Above this many compared pairs the changed region is shown as one replaced block. */
const MAX_DIFF_CELLS = 1_000_000;

/** Enough to read in full; beyond it the view gets slow. */
const APPROVAL_TEXT_CHARS = 20_000;

/** What an approval shows of a long text: never cut without saying how much is missing. */
export function capApprovalText(text: string): string {
  const hidden = text.length - APPROVAL_TEXT_CHARS;
  return hidden > 0
    ? `${text.slice(0, APPROVAL_TEXT_CHARS)}\n… (+${hidden} more characters not shown)`
    : text;
}

interface DiffLine {
  kind: "same" | "del" | "add";
  text: string;
}

/** Longest-common-subsequence diff, deletions before additions within a change. */
function diffLines(a: string[], b: string[]): DiffLine[] {
  const del = (text: string): DiffLine => ({ kind: "del", text });
  const add = (text: string): DiffLine => ({ kind: "add", text });
  if (a.length * b.length > MAX_DIFF_CELLS) return [...a.map(del), ...b.map(add)];
  const width = b.length + 1;
  const common = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      common[i * width + j] =
        a[i] === b[j]
          ? common[(i + 1) * width + j + 1] + 1
          : Math.max(common[(i + 1) * width + j], common[i * width + j + 1]);
    }
  }
  const out: DiffLine[] = [];
  let added: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      out.push(...added, { kind: "same", text: a[i] });
      added = [];
      i++;
      j++;
    } else if (
      j >= b.length ||
      (i < a.length && common[(i + 1) * width + j] >= common[i * width + j + 1])
    ) {
      out.push(del(a[i++]));
    } else {
      added.push(add(b[j++]));
    }
  }
  return [...out, ...added];
}

/** One run of unchanged lines, or one change with its deletions and additions. */
function groupDiff(lines: DiffLine[]): Array<{ same: string[]; del: string[]; add: string[] }> {
  const groups: Array<{ same: string[]; del: string[]; add: string[] }> = [];
  for (const line of lines) {
    const last = groups[groups.length - 1];
    const isSame = line.kind === "same";
    const group =
      last && last.same.length > 0 === isSame ? last : { same: [], del: [], add: [] };
    if (group !== last) groups.push(group);
    group[line.kind].push(line.text);
  }
  return groups;
}

/** A readable diff. When it has to be cut, deletions and additions are cut alike. */
export function buildLineDiff(
  oldText: string,
  newText: string,
  maxLines = APPROVAL_DIFF_LINES,
): string {
  const oldLines = oldText.split(/\r?\n/);
  const newLines = newText.split(/\r?\n/);
  const out: string[] = [];

  // Trim common prefix & suffix to focus on the changed region
  let start = 0;
  while (start < oldLines.length && start < newLines.length && oldLines[start] === newLines[start]) {
    start++;
  }
  let endOld = oldLines.length - 1;
  let endNew = newLines.length - 1;
  while (endOld >= start && endNew >= start && oldLines[endOld] === newLines[endNew]) {
    endOld--;
    endNew--;
  }

  if (start > 0) out.push(`  … (${start} unchanged lines)`);
  let left = maxLines;
  let hidden = 0;
  for (const g of groupDiff(
    diffLines(oldLines.slice(start, endOld + 1), newLines.slice(start, endNew + 1)),
  )) {
    if (g.same.length > 0) {
      if (left <= 0) continue;
      const skipped = g.same.length - DIFF_CONTEXT_LINES * 2;
      const shown =
        skipped > 1
          ? [
              ...g.same.slice(0, DIFF_CONTEXT_LINES).map((l) => `  ${l}`),
              `  … (${skipped} unchanged lines)`,
              ...g.same.slice(-DIFF_CONTEXT_LINES).map((l) => `  ${l}`),
            ]
          : g.same.map((l) => `  ${l}`);
      out.push(...shown);
      left -= shown.length;
      continue;
    }
    const budget = Math.max(0, left);
    const dels = Math.min(g.del.length, Math.max(Math.floor(budget / 2), budget - g.add.length));
    const adds = Math.min(g.add.length, budget - dels);
    out.push(...g.del.slice(0, dels).map((l) => `- ${l}`));
    out.push(...g.add.slice(0, adds).map((l) => `+ ${l}`));
    left -= dels + adds;
    hidden += g.del.length - dels + (g.add.length - adds);
  }
  if (hidden > 0) out.push(`  … (+${hidden} more changed lines)`);
  return out.join("\n");
}

export async function buildWriteFileDiffPreview(
  toolName: string,
  rawArgs: string,
  workspaceDir?: string,
): Promise<string | null> {
  try {
    const parsed = JSON.parse(rawArgs) as Record<string, unknown>;
    const rawPath = String(parsed.path ?? "").trim();
    if (!rawPath) return null;
    // The tool decides what happens, not the arguments: a full write may carry an `old_str` as well
    if (toolName === "edit_file") {
      const oldStr = String(parsed.old_str ?? "");
      const diff = buildLineDiff(oldStr, String(parsed.new_str ?? ""));
      const scope = parsed.replace_all
        ? await replaceAllScope(await resolveSymlinkTarget(resolveToolPath(rawPath, workspaceDir)), oldStr)
        : "";
      return `Edit: ${rawPath}${scope}\n\n${diff}`;
    }
    const newContent = String(parsed.content ?? "");
    const fullPath = resolveToolPath(rawPath, workspaceDir);
    const lines = newContent.split(/\r?\n/).length;
    const realTarget = await resolveSymlinkTarget(fullPath);
    if (isSensitivePath(realTarget)) {
      return `Blocked sensitive target: ${rawPath} (${lines} lines, ${newContent.length} bytes)`;
    }
    try {
      const st = await fs.stat(realTarget);
      if (!st.isFile()) {
        return `Modify: ${rawPath} (${lines} lines, ${newContent.length} bytes; target is not a regular file)\n\n${capApprovalText(newContent)}`;
      }
      if (st.size > MAX_BACKUP_BYTES) {
        return `Modify: ${rawPath} (${lines} lines, ${newContent.length} bytes; existing file too large for inline diff)\n\n${capApprovalText(newContent)}`;
      }
      const oldContent = await fs.readFile(realTarget, "utf8");
      const diff = buildLineDiff(oldContent, newContent);
      return `Modify: ${rawPath} (${lines} lines, ${newContent.length} bytes)\n\n${diff}`;
    } catch {
      const size = `${lines} lines, ${newContent.length} bytes`;
      const isNew = !(await fs.exists(realTarget).catch(() => false));
      return `${isNew ? "Create" : "Replace"}: ${rawPath} (${size}${isNew ? "" : "; the current content is not readable as text"})\n\n${capApprovalText(newContent)}`;
    }
  } catch {
    return null;
  }
}

/** How often an edit with `replace_all` applies; a sensitive or oversized file is not read for it. */
async function replaceAllScope(realPath: string, oldStr: string): Promise<string> {
  if (isSensitivePath(realPath) || !oldStr) return " (every occurrence)";
  const st = await fs.stat(realPath).catch(() => null);
  if (!st || !st.isFile() || st.size > MAX_BACKUP_BYTES) return " (every occurrence)";
  const text = await fs.readFile(realPath, "utf8").catch(() => null);
  return text === null
    ? " (every occurrence)"
    : ` (every occurrence: ${text.split(oldStr).length - 1})`;
}

export {
  backupsRevision,
  captureWriteBackup,
  contentBeforeWrite,
  deleteThreadBackups,
  dropBackupsIn,
  hasUndoableBackup,
  isBackupLoading,
  isEarlierTextKnown,
  isEarlierTextMissing,
  isTooLargeToUndo,
  isWriteUndone,
  loadBackups,
  MAX_BACKUP_BYTES,
  moveThreadBackups,
  onWriteUndone,
  saveWriteBackup,
  undoFileWrite,
  type UndoFileWriteResult,
  type WriteBackup,
} from "./write-backups";
