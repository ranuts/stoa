import { tr, type I18nKey, type Locale } from "../../i18n";
import type { ApprovalRequest } from "../../harness";
import type { RiskReasonCode } from "../../harness/tools/registry";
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
  fetch_url: "task.askFetch",
  sim__boot_device: "task.askSimBoot",
  sim__launch_app: "task.askSimLaunch",
  sim__tap: "task.askSimInteract",
  sim__swipe: "task.askSimInteract",
  sim__type_text: "task.askSimInteract",
  sim__press_button: "task.askSimInteract",
};

/** Typed risk code -> i18n key map (primary lookup; no English prose coupling). */
const REASON_BY_CODE: Record<RiskReasonCode, I18nKey> = {
  chrome_script: "task.riskChromeScript",
  applescript: "task.riskAppleScript",
  destructive_shell: "task.riskShell",
  unconfined_command: "task.riskUnconfined",
  secret_file: "task.riskSecretFile",
  sends_files: "task.riskSendsFiles",
  uses_logins: "task.riskUsesLogins",
  outside_sandbox: "task.riskOutsideSandbox",
  runs_later: "task.riskRunsLater",
  destructive_external: "task.riskExternal",
  secret_in_address: "task.riskSecretInAddress",
  new_site: "task.riskNewSite",
  chrome_site: "task.riskChromeSite",
  write_no_workspace: "task.riskNoFolder",
  write_outside_workspace: "task.riskOutside",
  no_os_sandbox: "task.riskNoSandbox",
  read_secret: "task.riskSecret",
  read_no_workspace: "task.riskReadNoFolder",
  read_outside_workspace: "task.riskReadOutside",
};

/** For what comes without a code: phone approvals and older paired desktops. */
const REASONS: Record<string, I18nKey> = {
  "Executes arbitrary JavaScript inside a logged-in Chrome tab": "task.riskChromeScript",
  "Executes unsandboxed macOS AppleScript outside Seatbelt": "task.riskAppleScript",
  "Destructive or privileged shell command": "task.riskShell",
  "Starts apps or services that the sandbox does not confine": "task.riskUnconfined",
  "The command names a file that usually holds credentials": "task.riskSecretFile",
  "The command sends files to another machine": "task.riskSendsFiles",
  "The command signs in to other machines with your keys or saved logins": "task.riskUsesLogins",
  "The command runs outside the sandbox and can change any of your files": "task.riskOutsideSandbox",
  "Git, the terminal or the next login obeys what is in this file": "task.riskRunsLater",
  "Git, the terminal, an AI program or the next login obeys what is in this file": "task.riskRunsLater",
  "The address contains what looks like a password or key": "task.riskSecretInAddress",
  "The address may carry something the model has read to this site": "task.riskNewSite",
  "It acts in your own Chrome, where you may be signed in": "task.riskChromeSite",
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
  const code = req?.riskCode;
  const reason = req?.riskReason;
  const known = (code ? REASON_BY_CODE[code] : undefined) ?? (reason ? REASONS[reason] : undefined);
  const why = known ? tr(locale, known) : (reason ?? "");
  const effect = tr(locale, req?.riskLevel === "high" ? "task.impactHigh" : "task.impactNormal");
  return [why, effect].filter(Boolean).join(locale === "zh" ? "" : " ");
}
