import type { CliPermissionState } from "../cli-backend";
import { tr, type I18nKey, type Locale } from "../i18n";

const MODE_NAMES: Record<string, I18nKey> = {
  default: "perm.modeDefault",
  manual: "perm.modeAsk",
  acceptEdits: "perm.modeAcceptEdits",
  "accept-edits": "perm.modeAcceptEdits",
  auto: "perm.modeAuto",
  plan: "perm.modePlan",
  "read-only": "perm.modeReadOnly",
  bypassPermissions: "perm.modeBypass",
  "full-access": "perm.modeBypass",
};

/** How a program calls its own mode; empty when it has not told. */
export function cliModeName(locale: Locale, mode: string): string {
  return MODE_NAMES[mode] ? tr(locale, MODE_NAMES[mode]) : mode;
}

/** What a program is allowed now, in one line. */
export function cliPermissionNote(locale: Locale, cli: CliPermissionState): string {
  const mode = cliModeName(locale, cli.picked ?? cli.own);
  const params = { name: cli.name, mode };
  const now = tr(locale, cli.picked ? "perm.notePicked" : mode ? "perm.noteOwnMode" : "perm.noteOwn", params);
  return cli.canAsk ? now : `${now} ${tr(locale, "perm.noteNoAdapter", params)}`;
}
