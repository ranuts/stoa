import type { CliPermission } from "@stoa/core/protocol";
import type { DetectedCliAgent } from "../cli-backend";
import { tr, type I18nKey, type Locale } from "../i18n";

const MODE_NAMES: Record<string, I18nKey> = {
  default: "perm.modeDefault",
  manual: "perm.modeDefault",
  acceptEdits: "perm.modeAcceptEdits",
  auto: "perm.modeAuto",
  plan: "perm.modePlan",
  bypassPermissions: "perm.modeBypass",
};

/** How a program calls its own mode; empty when it has not told. */
export function cliModeName(locale: Locale, mode: string | undefined): string {
  if (!mode) return "";
  return MODE_NAMES[mode] ? tr(locale, MODE_NAMES[mode]) : mode;
}

export const shortCliName = (cli: DetectedCliAgent) => cli.label.replace(/ CLI\b.*$/, "");

/** What the chosen setting means for the model in use. */
export function permissionNote(
  locale: Locale,
  choice: CliPermission,
  cli: DetectedCliAgent | null,
  ownMode: string | undefined,
): string {
  const params = { name: cli ? shortCliName(cli) : "CLI", mode: cliModeName(locale, ownMode) };
  if (choice === "readonly") return tr(locale, "composer.permReadonlyDesc");
  if (choice === "own") return tr(locale, ownMode ? "perm.noteOwnMode" : "perm.noteOwn", params);
  if (!cli) return tr(locale, choice === "auto" ? "composer.permAutoDesc" : "composer.permAskDesc");
  if (choice === "auto") return tr(locale, "perm.noteAutoCli", params);
  return tr(locale, cli.transport === "cli" ? "perm.noteAskNoAdapter" : "composer.permAskDesc", params);
}
