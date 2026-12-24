import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { ApprovalOutcome, ApprovalRequest } from "../harness";
import type { Locale, UiStrings } from "../i18n";
import { getMonoFontFamily } from "../theme";
import { Icon } from "./Icon";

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
  } catch {
    // Fall back to raw JSON preview when arguments are malformed.
  }
  return raw.slice(0, 600);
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
  const zh = () => props.locale() === "zh";
  const isHighRisk = () => props.pending()?.req.riskLevel === "high";
  const canAllowSession = () => Boolean(props.pending()?.req.scopeKey) && !isHighRisk();

  const finish = (decision: ApprovalOutcome["decision"]) => {
    const note = feedback().trim();
    feedback.set("");
    props.pending()?.resolve({ decision, feedback: note || undefined });
  };

  return (
    <View class="absolute inset-0 items-center justify-center p-6">
      <View
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.35)" }}
      />
      <View class="w-[500px] max-w-full rounded-[20px] bg-background border border-border shadow-2xl p-5 flex-col gap-3">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <Icon name="terminal" size={16} tone="accent" />
            <Text class="text-[15px] font-medium text-foreground">
              {props.t().approvalTitle}
            </Text>
          </View>
          <If when={isHighRisk()}>
            <View class="px-2 py-0.5 rounded-[6px] bg-destructive">
              <Text class="text-[11px] font-medium text-destructive-foreground">
                {zh() ? "高危操作 · 必须单次确认" : "High Risk · Confirm Once"}
              </Text>
            </View>
          </If>
        </View>

        <Text class="text-[13px] text-muted-foreground">
          {props.pending()?.req.summary} ({props.pending()?.req.toolName})
          {props.pending()?.req.riskReason ? ` · ${props.pending()?.req.riskReason}` : ""}
        </Text>

        <View class="p-3 rounded-[12px] bg-secondary border border-border max-h-[220px]">
          <Text
            class="text-[12px] leading-[18px] text-foreground"
            style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
          >
            {props.pending()?.req.detail ?? ""}
          </Text>
        </View>

        <Input
          class="w-full px-3 py-1.5 rounded-[10px] bg-card border border-input text-[12px] text-foreground"
          placeholder={
            zh()
              ? "可选：拒绝时附带修改建议（将直接反馈给模型继续调整）…"
              : "Optional: add guidance if denying (fed back to the model)…"
          }
          value={feedback()}
          onChange={(e) => feedback.set(e.value)}
          onSubmit={() => finish("deny")}
        />

        <View class="flex-row justify-end gap-2 pt-1">
          <View
            role="button"
            class="px-3 py-1.5 rounded-[10px] bg-secondary border border-border focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => finish("deny")}
          >
            <Text class="text-[12px] text-foreground">
              {feedback().trim() ? (zh() ? "带反馈拒绝" : "Deny w/ Feedback") : props.t().deny}
            </Text>
          </View>
          <If when={canAllowSession()}>
            <View
              role="button"
              class="px-3 py-1.5 rounded-[10px] bg-muted border border-border focus-visible:ring-2 focus-visible:ring-ring"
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
            class="px-3 py-1.5 rounded-[10px] bg-primary focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => finish("allow-once")}
          >
            <Text class="text-[12px] font-medium text-primary-foreground">
              {props.t().allowOnce}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
