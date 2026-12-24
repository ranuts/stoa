import { Text, View } from "nsh";
import type { ApprovalDecision, ApprovalRequest } from "../harness";
import type { UiStrings } from "../i18n";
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
  resolve: (d: ApprovalDecision) => void;
}

export interface ApprovalModalProps {
  t: () => UiStrings;
  pending: () => PendingApprovalState | null;
}

export function ApprovalModal(props: ApprovalModalProps) {
  return (
    <View class="absolute inset-0 items-center justify-center p-6">
      <View
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.35)" }}
      />
      <View class="w-[460px] max-w-full rounded-[20px] bg-background border border-border shadow-2xl p-5 flex-col gap-3">
        <View class="flex-row items-center gap-2">
          <Icon name="terminal" size={16} tone="accent" />
          <Text class="text-[15px] font-medium text-foreground">
            {props.t().approvalTitle}
          </Text>
        </View>
        <Text class="text-[13px] text-muted-foreground">
          {props.pending()?.req.summary} ({props.pending()?.req.toolName})
        </Text>
        <View class="p-3 rounded-[12px] bg-secondary border border-border">
          <Text
            class="text-[12px] text-foreground"
            style={getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {}}
          >
            {props.pending()?.req.detail ?? ""}
          </Text>
        </View>
        <View class="flex-row justify-end gap-2 pt-1">
          <View
            role="button"
            class="px-3 py-1.5 rounded-[10px] bg-secondary border border-border focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.pending()?.resolve("deny")}
          >
            <Text class="text-[12px] text-foreground">{props.t().deny}</Text>
          </View>
          <View
            role="button"
            class="px-3 py-1.5 rounded-[10px] bg-muted border border-border focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.pending()?.resolve("allow-session")}
          >
            <Text class="text-[12px] font-medium text-foreground">
              {props.t().allowSession}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-1.5 rounded-[10px] bg-primary focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.pending()?.resolve("allow-once")}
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
