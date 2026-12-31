import { isContextOverflowError, OUT_OF_CREDIT } from "@stoa/core";
import { CLI_AGENT_DEFINITIONS } from "../cli-backend";
import { OUT_OF_MEMORY } from "../inference/engine";
import { type I18nKey, type Locale, tr } from "../i18n";

export interface ExplainedError {
  text: string;
  /** Where the person can put it right. */
  fix?: "settings";
}

/** Known by their status, but not what that status usually means. */
const NOT_AS_USUAL = /unsupported_country|not supported in your|no endpoints found/i;
const NOT_SIGNED_IN = /HTTP 401|\b401\b|authenticat|invalid api key|not logged in|\/login/i;

/** llama.cpp and the services say it in their own ways, some only by refusing the field. */
const CANNOT_SEE =
  /image[^.]{0,40}(not supported|unsupported)|not support[^.]{0,40}(image|vision|multimodal)|unknown variant `image_url`|mmproj/i;

const DETAIL_CHARS = 200;
const withDetail = (text: string, raw: string) =>
  `${text}\n${raw.length > DETAIL_CHARS ? `${raw.slice(0, DETAIL_CHARS)}…` : raw}`;

interface Rule {
  when: RegExp;
  key: I18nKey;
  fix?: "settings";
}

/** The first that fits counts: a spent balance often comes with the status of a rate limit. */
const LIMIT_RULES: Rule[] = [
  { when: OUT_OF_CREDIT, key: "errors.noCredit", fix: "settings" },
  { when: /HTTP 402/i, key: "errors.noCredit", fix: "settings" },
  { when: /usage[\s_-]?limit|hit your limit|(hour|weekly|session) limit/i, key: "errors.usageLimit", fix: "settings" },
  { when: /HTTP 429|rate[\s_-]?limit|too many requests/i, key: "errors.tooMany" },
];

const SERVICE_RULES: Rule[] = [
  { when: /HTTP 401|invalid[\s_-]?(x-)?api[\s_-]?key|incorrect api key|authentication_error/i, key: "errors.keyRefused", fix: "settings" },
  { when: /HTTP 403|permission_error/i, key: "errors.notAllowed", fix: "settings" },
  { when: /model[\s_-]?not[\s_-]?found|HTTP 404|model .{0,80}does not exist/i, key: "errors.modelGone", fix: "settings" },
  { when: /HTTP 5\d\d|overloaded|temporarily unavailable/i, key: "errors.serviceDown" },
  { when: /timed? ?out|stream stalled/i, key: "errors.timeout" },
];

const programName = (label: string) => label.replace(/ CLI\b.*$/, "");

function signInText(command: string): { name: string; command: string } {
  const program = Object.values(CLI_AGENT_DEFINITIONS).find((d) => d.loginCmd === command);
  return { name: programName(program?.label ?? command.split(" ")[0]), command };
}

/** The command that puts a missing or signed-out program right, found in what `explainError` said. */
export function commandInError(text: string): { kind: "install" | "login"; command: string } | null {
  const said = text.split("\n")[0];
  const programs = Object.values(CLI_AGENT_DEFINITIONS);
  const missing = programs.find((d) => said.includes(d.installCmd));
  if (missing) return { kind: "install", command: missing.installCmd };
  const signedOut = programs.find((d) => said.includes(d.loginCmd));
  return signedOut ? { kind: "login", command: signedOut.loginCmd } : null;
}

/** Says what went wrong and what to do about it, with the program's own words behind it. Null when it is not known. */
export function explainError(raw: string, opts: { locale: Locale; cloud: boolean; model: string; cliLogin?: string }): ExplainedError | null {
  const say = (key: I18nKey, params?: Record<string, string>, fix?: "settings"): ExplainedError => ({
    text: withDetail(tr(opts.locale, key, params), raw),
    fix,
  });
  const missing = raw.match(/^(.+?) not found on this machine\. Install via `(.+?)` and sign in with `(.+?)`/);
  if (missing) return say("errors.cliMissing", { name: programName(missing[1]), install: missing[2], login: missing[3] }, "settings");
  const byRule = (rules: Rule[]) => {
    const rule = opts.cloud ? rules.find((r) => r.when.test(raw)) : undefined;
    return rule ? say(rule.key, { model: opts.model }, rule.fix) : null;
  };
  const limit = byRule(LIMIT_RULES);
  if (limit) return limit;
  const login = raw.match(/\(Run `(.+?)` in Terminal first\)/);
  if (login) return say("errors.cliLogin", signInText(login[1]), "settings");
  if (opts.cliLogin && NOT_SIGNED_IN.test(raw)) return say("errors.cliLogin", signInText(opts.cliLogin), "settings");
  if (isContextOverflowError(raw)) return say("errors.tooLong");
  if (CANNOT_SEE.test(raw)) return say("errors.cannotSee", { model: opts.model }, "settings");
  return NOT_AS_USUAL.test(raw) ? null : byRule(SERVICE_RULES);
}

const CONNECTION_LOST = [5, 6, 7, 18, 28, 35, 56];

/** Why a model file did not arrive. What curl and Hugging Face say stays behind it as the detail. */
export function explainDownloadError(raw: string, locale: Locale): string {
  const curlCode = Number(raw.match(/^curl(?: exited with code |: \()(\d+)/)?.[1] ?? 0);
  const key: I18nKey | null =
    curlCode === 23
      ? "errors.diskFull"
      : CONNECTION_LOST.includes(curlCode)
        ? "errors.downloadCut"
        : /\bHTTP 40[14]\b|returned error: 40[14]\b/.test(raw)
          ? "errors.fileGone"
          : null;
  return key ? withDetail(tr(locale, key), raw) : raw;
}

/** Why a local model did not start, with the engine's own words behind it. */
export function explainStartError(raw: string, isEngineStopped: boolean, locale: Locale): string {
  const key: I18nKey | null = OUT_OF_MEMORY.test(raw)
    ? "errors.outOfMemory"
    : /already used by another server|server on this port runs|address already in use|couldn't bind/i.test(raw)
      ? "errors.portTaken"
      : isEngineStopped
        ? "errors.engineStopped"
        : /^Timed out waiting/.test(raw)
          ? "errors.startTimeout"
          : null;
  return key ? withDetail(tr(locale, key), raw) : raw;
}
