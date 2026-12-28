import { tr, type I18nKey, type Locale } from "../../i18n";
import type { ApprovalRequest } from "../../harness";
import { toolDisplayName } from "../../harness/tools/schema";

const QUESTIONS: Record<string, I18nKey> = {
  run_shell: "task.askShell",
  run_applescript: "task.askScript",
  write_text_file: "task.askWrite",
  edit_file: "task.askWrite",
  read_text_file: "task.askRead",
  list_directory: "task.askRead",
  search_workspace: "task.askRead",
  glob_files: "task.askRead",
  read_clipboard: "task.askClipboard",
  read_chrome_tab: "task.askChromeTab",
  open_app_or_url: "task.askOpen",
};

/** The reasons `hitl.ts`, `sandbox.ts` and `tool-loop.ts` attach to a request. */
const REASONS: Record<string, I18nKey> = {
  "Executes arbitrary JavaScript inside a logged-in Chrome tab": "task.riskChromeScript",
  "Executes unsandboxed macOS AppleScript outside Seatbelt": "task.riskAppleScript",
  "Destructive or privileged shell command": "task.riskShell",
  "Starts apps or services that the sandbox does not confine": "task.riskUnconfined",
  "The command names a file that usually holds credentials": "task.riskSecretFile",
  "The tool deletes, sends or publishes something": "task.riskExternal",
  "Writes to local filesystem without a bound workspace": "task.riskNoFolder",
  "Writes outside bound workspace folder": "task.riskOutside",
  "No OS sandbox on this machine confines the command": "task.riskNoSandbox",
  "Sensitive credential or system container path — requires explicit approval": "task.riskSecret",
  "No workspace folder bound — approve local filesystem read": "task.riskReadNoFolder",
  "Path is outside the bound workspace folder": "task.riskReadOutside",
};

/** What the person is asked, in their language. */
export function approvalQuestion(req: ApprovalRequest | undefined, locale: Locale): string {
  const name = req?.toolName ?? "";
  const key = QUESTIONS[name];
  return key ? tr(locale, key) : tr(locale, "task.askTool", { tool: toolDisplayName(name) });
}

/** Why it needs care, and what follows from allowing it. */
export function approvalImpact(req: ApprovalRequest | undefined, locale: Locale): string {
  const reason = req?.riskReason;
  const known = reason ? REASONS[reason] : undefined;
  const why = known ? tr(locale, known) : (reason ?? "");
  const effect = tr(locale, req?.riskLevel === "high" ? "task.impactHigh" : "task.impactNormal");
  return [why, effect].filter(Boolean).join(locale === "zh" ? "" : " ");
}
