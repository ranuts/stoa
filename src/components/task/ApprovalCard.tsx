import { cleanup, effect, keymap, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { ApprovalOutcome } from "../../harness";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { detectPlatform, isDesktopPlatform } from "../../platform";
import { getMonoFontFamily } from "../../theme";
import type { PendingApprovalState } from "../ApprovalModal";
import { DiffLines } from "./DiffLines";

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
  open_app_or_url: "task.askOpen",
};

/** The reasons `hitl.ts`, `sandbox.ts` and `tool-loop.ts` attach to a request. */
const REASONS: Record<string, I18nKey> = {
  "Executes arbitrary JavaScript inside a logged-in Chrome tab": "task.riskChromeScript",
  "Executes unsandboxed macOS AppleScript outside Seatbelt": "task.riskAppleScript",
  "Destructive or privileged shell command": "task.riskShell",
  "Writes to local filesystem without a bound workspace": "task.riskNoFolder",
  "Writes outside bound workspace folder": "task.riskOutside",
  "No OS sandbox on this machine confines the command": "task.riskNoSandbox",
  "Sensitive credential or system container path — requires explicit approval": "task.riskSecret",
  "No workspace folder bound — approve local filesystem read": "task.riskReadNoFolder",
  "Path is outside the bound workspace folder": "task.riskReadOutside",
};

export function ApprovalCard(props: {
  locale: () => Locale;
  pending: () => PendingApprovalState | null;
  /** Something is drawn over the card, so the keyboard must not answer it unseen. */
  covered: () => boolean;
}) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const feedback = signal("");
  const wantsOther = signal(false);
  const remember = signal(false);
  const req = () => props.pending()?.req;
  const isHighRisk = () => req()?.riskLevel === "high";
  const canRemember = () => Boolean(req()?.scopeKey) && !isHighRisk();
  const isDiff = () => req()?.toolName === "edit_file" || req()?.toolName === "write_text_file";
  const desktop = isDesktopPlatform();
  const keys = detectPlatform() === "macos" ? "⌘↵" : "Ctrl+↵";
  const button = desktop ? "h-8 rounded-lg" : "h-11 flex-1 rounded-xl";

  const question = () => {
    const name = req()?.toolName ?? "";
    const key = QUESTIONS[name];
    return key ? L(key) : L("task.askTool", { tool: name.replace(/^(?:chrome|mcp|gmail)__/, "") });
  };
  const impact = () => {
    const reason = req()?.riskReason;
    const known = reason ? REASONS[reason] : undefined;
    const why = known ? L(known) : (reason ?? "");
    return [why, L(isHighRisk() ? "task.impactHigh" : "task.impactNormal")].filter(Boolean).join(" ");
  };

  const finish = (decision: ApprovalOutcome["decision"]) => {
    props.pending()?.resolve({ decision, feedback: feedback().trim() || undefined });
  };
  const allow = () => finish(remember() && canRemember() ? "allow-session" : "allow-once");

  /** A dangerous step is allowed by pressing its button; the keys only send a reply about it. */
  const hasShortcut = () =>
    props.pending() !== null && !props.covered() && (!isHighRisk() || wantsOther());

  effect(() => {
    props.pending()?.id;
    feedback.set("");
    wantsOther.set(false);
    remember.set(false);
  });
  effect(() => {
    if (!hasShortcut()) return;
    const offs = ["cmd+enter", "ctrl+enter"].map((k) =>
      keymap.bind(k, () => (wantsOther() ? finish("deny") : allow()), {
        when: "always",
        overFocused: true,
      }),
    );
    cleanup(() => offs.forEach((off) => off()));
  });

  return (
    <View
      class={`rounded-2xl bg-card border overflow-hidden flex-col ${
        isHighRisk() ? "border-destructive/50" : "border-amber-500/40"
      }`}
    >
      <View class="px-4 pt-3.5 pb-3 flex-col gap-1">
        <Text class="text-sm font-semibold text-foreground">{question()}</Text>
        <Text class={`text-xs leading-5 ${isHighRisk() ? "text-destructive" : "text-muted-foreground"}`}>
          {impact()}
        </Text>
      </View>
      <Scroll class={`${desktop ? "max-h-60" : "max-h-44"} bg-secondary/60 border-y border-border/70`} contentClass="px-4 py-3">
        <If
          when={isDiff()}
          else={
            <View selectable>
              <Text
                class="text-xs leading-5 text-foreground"
                style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
              >
                {req()?.detail ?? ""}
              </Text>
            </View>
          }
        >
          <DiffLines text={() => req()?.detail ?? ""} />
        </If>
      </Scroll>
      <View class="px-4 py-3 flex-col gap-3">
        <If when={wantsOther()}>
          <Input
            autoFocus
            class="w-full px-3 py-2 rounded-lg bg-background border border-input text-sm text-foreground placeholder:text-muted-foreground"
            placeholder={L("task.otherWayPlaceholder")}
            value={feedback()}
            onChange={(e) => feedback.set(e.value)}
            onSubmit={() => finish("deny")}
          />
        </If>
        <If when={canRemember() && !wantsOther()}>
          <View
            role="checkbox"
            accessibilityLabel={L("task.rememberScope", { scope: req()?.scopeLabel ?? "" })}
            class="self-start flex-row items-center gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => remember.update((v) => !v)}
          >
            <View
              class={`w-4 h-4 rounded border items-center justify-center ${
                remember() ? "bg-primary border-primary" : "border-muted-foreground/50"
              }`}
            >
              <If when={remember()}>
                <Text class="text-xs font-bold text-primary-foreground">✓</Text>
              </If>
            </View>
            <Text class="text-xs text-muted-foreground">
              {L("task.rememberScope", { scope: req()?.scopeLabel ?? "" })}
            </Text>
          </View>
        </If>
        <View class="flex-row items-center justify-end gap-2">
          <View
            role="button"
            class={`${button} px-3 hover:bg-muted items-center justify-center active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring ${
              desktop ? "" : "bg-secondary"
            }`}
            onPress={() => wantsOther.update((v) => !v)}
          >
            <Text class="text-sm text-foreground">
              {wantsOther() ? L("common.cancel") : L("task.otherWay")}
            </Text>
          </View>
          <View
            role="button"
            class={`${button} px-3.5 flex-row items-center justify-center gap-2 hover:opacity-90 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring ${
              isHighRisk() && !wantsOther() ? "bg-destructive" : "bg-primary"
            }`}
            onPress={() => (wantsOther() ? finish("deny") : allow())}
          >
            <Text
              class={`text-sm font-medium ${
                isHighRisk() && !wantsOther() ? "text-destructive-foreground" : "text-primary-foreground"
              }`}
            >
              {wantsOther() ? L("task.otherWaySend") : L("task.allow")}
            </Text>
            <If when={desktop && hasShortcut()}>
              <Text
                class={`text-xs opacity-60 ${
                  isHighRisk() && !wantsOther() ? "text-destructive-foreground" : "text-primary-foreground"
                }`}
              >
                {keys}
              </Text>
            </If>
          </View>
        </View>
      </View>
    </View>
  );
}
