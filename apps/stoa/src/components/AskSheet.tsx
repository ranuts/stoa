import { keyboardFrame, safeArea, View } from "nsh";
import type { PendingApprovalState, PendingAskUserState } from "../harness/approvals";
import type { Locale } from "../i18n";
import { isDesktopPlatform } from "../platform";
import { ApprovalCard } from "./task/ApprovalCard";
import { QuestionCard } from "./task/QuestionCard";
import { Z_LAYER } from "./ui/layers";

/** The same cards the conversation shows, laid over whatever page hides it. */
export function AskSheet(props: {
  locale: () => Locale;
  approval: () => PendingApprovalState | null;
  question: () => PendingAskUserState | null;
}) {
  const desktop = isDesktopPlatform();
  return (
    <View
      role="alertdialog"
      accessibilityLiveRegion="assertive"
      class={`absolute inset-0 items-center ${desktop ? "justify-center p-6" : "justify-end px-3"}`}
      style={{
        zIndex: Z_LAYER.ASK,
        backgroundColor: "rgba(0, 0, 0, 0.35)",
        paddingTop: desktop ? 24 : Math.max(safeArea().top, 12),
        paddingBottom: desktop ? 24 : Math.max(keyboardFrame().height, safeArea().bottom) + 12,
      }}
    >
      <View class="w-full max-w-xl max-h-full shadow-2xl rounded-r-xl overflow-hidden">
        <If
          when={props.approval() !== null}
          else={<QuestionCard locale={props.locale} pending={props.question} />}
        >
          <ApprovalCard locale={props.locale} pending={props.approval} covered={() => false} />
        </If>
      </View>
    </View>
  );
}
