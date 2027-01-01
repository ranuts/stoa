import { cleanup, computed, effect, keymap, Scroll, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import { createCardDrafts } from "../../card-drafts";
import type { ApprovalOutcome } from "../../harness";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { detectPlatform, isDesktopPlatform } from "../../platform";
import { getMonoFontFamily } from "../../theme";
import type { PendingApprovalState } from "../../harness/approvals";
import { approvalImpact, approvalQuestion } from "./approval-text";
import { DiffLines } from "./DiffLines";

interface Draft {
  feedback: string;
  wantsOther: boolean;
  remember: boolean;
}

const EMPTY_DRAFT: Draft = { feedback: "", wantsOther: false, remember: false };

/** Answers begun but not given, by request: opening another conversation unmounts the card. */
const drafts = createCardDrafts<Draft>();

export function ApprovalCard(props: {
  locale: () => Locale;
  pending: () => PendingApprovalState | null;
  /** Something is drawn over the card, so the keyboard must not answer it unseen. */
  covered: () => boolean;
}) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const draft = signal<Draft>(EMPTY_DRAFT);
  const change = (part: Partial<Draft>) => {
    const next = { ...untracked(draft), ...part };
    draft.set(next);
    const id = props.pending()?.id;
    if (id) drafts.set(id, next);
  };
  const feedback = computed(() => draft().feedback);
  const wantsOther = () => draft().wantsOther;
  const remember = () => draft().remember;
  const req = () => props.pending()?.req;
  const isHighRisk = () => req()?.riskLevel === "high";
  const canRemember = () => Boolean(req()?.scopeKey) && !isHighRisk();
  const isDiff = () => req()?.toolName === "edit_file" || req()?.toolName === "write_text_file";
  const desktop = isDesktopPlatform();
  const keys = detectPlatform() === "macos" ? "⌘↵" : "Ctrl+↵";
  const button = desktop ? "h-8 rounded-lg" : "h-11 flex-1 rounded-xl";

  const quietButton = `${button} px-3 hover:bg-muted items-center justify-center active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring ${
    desktop ? "" : "bg-secondary"
  }`;

  const finish = (decision: ApprovalOutcome["decision"]) => {
    const asked = props.pending();
    if (!asked) return;
    asked.resolve({ decision, feedback: (wantsOther() && feedback().trim()) || undefined });
  };
  const allow = () => finish(remember() && canRemember() ? "allow-session" : "allow-once");

  /** A dangerous step is allowed by pressing its button; the keys only send a reply about it. */
  const hasShortcut = () =>
    props.pending() !== null && !props.covered() && (!isHighRisk() || wantsOther());

  effect(() => {
    draft.set(drafts.of(props.pending()?.id) ?? EMPTY_DRAFT);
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

  const otherWay = () => (
    <View role="button" class={quietButton} onPress={() => change({ wantsOther: !wantsOther() })}>
      <Text class="text-sm text-foreground">{wantsOther() ? L("common.cancel") : L("task.otherWay")}</Text>
    </View>
  );

  return (
    <View
      class={`rounded-2xl bg-card border overflow-hidden flex-col ${
        isHighRisk() ? "border-destructive/50" : "border-amber-500/40"
      }`}
    >
      <View class="px-4 pt-3.5 pb-3 flex-col gap-1">
        <Text class="text-sm font-semibold text-foreground">{approvalQuestion(req(), props.locale())}</Text>
        <Text class={`text-xs leading-5 ${isHighRisk() ? "text-destructive" : "text-muted-foreground"}`}>
          {approvalImpact(req(), props.locale())}
        </Text>
      </View>
      <Scroll keyboardShouldPersistTaps="handled" class={`${desktop ? "max-h-60" : "max-h-44"} bg-secondary/60 border-y border-border/70`} contentClass="px-4 py-3">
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
          <DiffLines locale={props.locale} text={() => req()?.detail ?? ""} />
        </If>
      </Scroll>
      <View class="px-4 py-3 flex-col gap-3">
        <If when={wantsOther()}>
          <Input
            autoFocus
            class="w-full px-3 py-2 rounded-lg bg-background border border-input text-sm text-foreground placeholder:text-muted-foreground"
            placeholder={L("task.otherWayPlaceholder")}
            value={feedback()}
            onChange={(e) => change({ feedback: e.value })}
            onSubmit={() => finish("deny")}
          />
        </If>
        <If when={canRemember() && !wantsOther()}>
          <View
            role="checkbox"
            accessibilityLabel={L("task.rememberScope", { scope: req()?.scopeLabel ?? "" })}
            accessibilityState={{ checked: remember() }}
            class={`${desktop ? "" : "min-h-11 "}self-start max-w-full flex-row items-center gap-2 rounded-md focus-visible:ring-2 focus-visible:ring-ring`}
            onPress={() => change({ remember: !remember() })}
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
            <Text class="shrink min-w-0 text-xs text-muted-foreground">
              {L("task.rememberScope", { scope: req()?.scopeLabel ?? "" })}
            </Text>
          </View>
        </If>
        <View class="flex-row items-center justify-end gap-2">
          <If when={desktop || wantsOther()}>{otherWay()}</If>
          <If when={!wantsOther()}>
            <View role="button" class={quietButton} onPress={() => finish("deny")}>
              <Text class="text-sm text-foreground">{L("task.deny")}</Text>
            </View>
          </If>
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
                class={`text-xs ${
                  isHighRisk() && !wantsOther() ? "text-destructive-foreground" : "opacity-60 text-primary-foreground"
                }`}
              >
                {keys}
              </Text>
            </If>
          </View>
        </View>
        {/* Three buttons in a row do not fit on a small phone */}
        <If when={!desktop && !wantsOther()}>
          <View class="flex-row">{otherWay()}</View>
        </If>
      </View>
    </View>
  );
}
