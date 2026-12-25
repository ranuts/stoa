import { cleanup, effect, keyboardFrame, keymap, safeArea, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { ApprovalOutcome, ApprovalRequest } from "../harness";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import { detectPlatform, isDesktopPlatform } from "../platform";
import { getMonoFontFamily } from "../theme";
import { Icon, type IconName } from "./Icon";

/**
 * Formats a human-readable preview of a mutating tool call's arguments
 * for the approval dialog.
 */
export function formatApprovalDetail(name: string, raw: string): string {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (name === "run_shell") return `$ ${String(parsed.command ?? "")}`;
    if (name === "run_applescript") return String(parsed.script ?? "").slice(0, 600);
    if (name === "open_app_or_url") return `open ${String(parsed.target ?? "")}`;
    if (name === "write_text_file") {
      const p = String(parsed.path ?? "");
      const c = String(parsed.content ?? "");
      const lines = c.split(/\r?\n/).length;
      return `File: ${p} (${lines} lines, ${c.length} bytes)\n\n${c.slice(0, 520)}${c.length > 520 ? "\n…" : ""}`;
    }
    if (name === "edit_file") {
      const p = String(parsed.path ?? "");
      const oldStr = String(parsed.old_str ?? "");
      const newStr = String(parsed.new_str ?? "");
      const oldLines = oldStr.split(/\r?\n/).map((l) => `- ${l}`).join("\n");
      const newLines = newStr.split(/\r?\n/).map((l) => `+ ${l}`).join("\n");
      return `Edit: ${p}\n\n${oldLines.slice(0, 320)}\n${newLines.slice(0, 320)}`;
    }
  } catch {
    // Fall back to raw JSON preview when arguments are malformed.
  }
  return raw.slice(0, 600);
}

function approvalToolIcon(toolName?: string): IconName {
  if (!toolName) return "shield";
  if (toolName === "write_text_file" || toolName === "edit_file") return "pen-line";
  if (toolName === "run_shell" || toolName === "run_applescript") return "terminal";
  if (toolName.startsWith("chrome__") || toolName.startsWith("mcp__") || toolName.startsWith("gmail__")) {
    return "plug";
  }
  return "shield";
}

export interface PendingApprovalState {
  req: ApprovalRequest;
  resolve: (outcome: ApprovalOutcome) => void;
}

export interface ApprovalModalProps {
  t: () => UiStrings;
  locale: () => Locale;
  pending: () => PendingApprovalState | null;
}

export function ApprovalModal(props: ApprovalModalProps) {
  const feedback = signal("");
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const isHighRisk = () => props.pending()?.req.riskLevel === "high";
  const canAllowSession = () => Boolean(props.pending()?.req.scopeKey) && !isHighRisk();

  const finish = (decision: ApprovalOutcome["decision"]) => {
    const note = feedback().trim();
    feedback.set("");
    props.pending()?.resolve({ decision, feedback: note || undefined });
  };

  const desktop = isDesktopPlatform();
  const isMac = detectPlatform() === "macos";

  effect(() => {
    if (!props.pending()) return;
    const offCmdEnter = keymap.bind("cmd+enter", () => finish("allow-once"), {
      when: "always",
      overFocused: true,
    });
    const offCtrlEnter = keymap.bind("ctrl+enter", () => finish("allow-once"), {
      when: "always",
      overFocused: true,
    });
    cleanup(() => {
      offCmdEnter();
      offCtrlEnter();
    });
  });

  return (
    <View
      class="absolute inset-0 items-center justify-center p-4"
      style={{
        zIndex: 100,
        paddingTop: Math.max(safeArea().top, 16),
        paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom, 16),
      }}
    >
      <View
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.35)" }}
      />
      <View
        class={`w-[520px] max-w-full rounded-[20px] bg-background border shadow-2xl p-5 flex-col gap-3 ${
          isHighRisk() ? "border-destructive/60" : "border-border"
        }`}
      >
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <View
              class={`w-6 h-6 rounded-md items-center justify-center ${
                isHighRisk() ? "bg-destructive" : "bg-accent/15"
              }`}
            >
              <Icon
                name={approvalToolIcon(props.pending()?.req.toolName)}
                size={14}
                tone={isHighRisk() ? "destructive-foreground" : "accent"}
              />
            </View>
            <Text class="text-[15px] font-medium text-foreground">
              {props.t().approvalTitle}
            </Text>
          </View>
          <If when={isHighRisk()}>
            <View class="px-2 py-0.5 rounded-[6px] bg-destructive">
              <Text class="text-[11px] font-medium text-destructive-foreground">
                {L("hitl.highRiskBadge")}
              </Text>
            </View>
          </If>
        </View>

        <Text class="text-[13px] text-muted-foreground">
          {props.pending()?.req.summary} ({props.pending()?.req.toolName})
          {props.pending()?.req.riskReason ? ` · ${props.pending()?.req.riskReason}` : ""}
        </Text>

        <Scroll class="max-h-[240px] rounded-[12px] bg-secondary border border-border" contentClass="p-3">
          <Text
            class="text-[12px] leading-[18px] text-foreground"
            style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
          >
            {props.pending()?.req.detail ?? ""}
          </Text>
        </Scroll>

        <Input
          class="w-full px-3 py-1.5 rounded-[10px] bg-card border border-input text-[12px] text-foreground"
          placeholder={L("hitl.denyFeedbackPlaceholder")}
          value={feedback()}
          onChange={(e) => feedback.set(e.value)}
          onSubmit={() => finish("deny")}
        />

        <View class="flex-row flex-wrap items-center justify-between gap-2 pt-1">
          <If when={desktop}>
            <Text class="text-[11px] text-muted-foreground/75">
              {isMac ? "Esc · ⌘↵" : "Esc · Ctrl+↵"}
            </Text>
          </If>
          <View class="flex-row flex-wrap justify-end gap-2 flex-1">
            <View
              role="button"
              class={`px-3 ${desktop ? "py-1.5" : "py-2.5"} rounded-[10px] bg-secondary border border-border hover:bg-muted/80 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring`}
              onPress={() => finish("deny")}
            >
              <Text class="text-[12px] text-foreground">
                {feedback().trim() ? L("hitl.denyWithFeedback") : props.t().deny}
              </Text>
            </View>
            <If when={canAllowSession()}>
              <View
                role="button"
                class={`px-3 ${desktop ? "py-1.5" : "py-2.5"} rounded-[10px] bg-muted border border-border hover:bg-muted/80 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring`}
                onPress={() => finish("allow-session")}
              >
                <Text class="text-[12px] font-medium text-foreground">
                  {props.pending()?.req.scopeLabel
                    ? `${props.t().allowSession} (${props.pending()?.req.scopeLabel})`
                    : props.t().allowSession}
                </Text>
              </View>
            </If>
            <View
              role="button"
              class={`px-3 ${desktop ? "py-1.5" : "py-2.5"} rounded-[10px] hover:opacity-90 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring ${
                isHighRisk() ? "bg-destructive" : "bg-primary"
              }`}
              onPress={() => finish("allow-once")}
            >
              <Text
                class={`text-[12px] font-medium ${
                  isHighRisk() ? "text-destructive-foreground" : "text-primary-foreground"
                }`}
              >
                {props.t().allowOnce}
              </Text>
            </View>
          </View>
        </View>
      </View>
    </View>
  );
}
