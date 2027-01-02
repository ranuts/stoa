import { effect, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { isDesktopPlatform } from "../../platform";
import { answerDrafts as drafts } from "../../card-drafts";
import type { PendingAskUserState } from "../../harness/approvals";

/** A question the item cannot go on without, answered where the item is shown. */
export function QuestionCard(props: {
  locale: () => Locale;
  pending: () => PendingAskUserState | null;
}) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const answer = signal("");
  const desktop = isDesktopPlatform();
  const control = desktop ? "h-8 rounded-lg" : "h-11 rounded-xl";

  effect(() => {
    answer.set(drafts.of(props.pending()?.id) ?? "");
  });
  const type = (text: string) => {
    answer.set(text);
    const id = props.pending()?.id;
    if (id) drafts.set(id, text);
  };
  const reply = (text: string) => {
    props.pending()?.resolve(text);
  };
  const submit = () => {
    const text = answer().trim();
    if (text) reply(text);
  };

  return (
    <View class="rounded-r-xl bg-secondary border-l-2 border-primary px-4 py-3.5 flex-col gap-3">
      <Scroll keyboardShouldPersistTaps="handled" class="max-h-60" contentClass="flex-col gap-1.5">
        <View selectable class="pb-1">
          <Text class={`${desktop ? "text-sm leading-6" : "text-base leading-6"} font-medium text-foreground`}>
            {props.pending()?.question ?? ""}
          </Text>
        </View>
        <Each of={props.pending()?.options ?? []} key={(opt, i) => `${i}:${opt}`}>
          {(opt, idx) => (
            <View
              role="button"
              class={`${desktop ? "min-h-9 py-1.5" : "min-h-11 py-2.5"} px-2.5 rounded-lg border-b border-border/50 hover:bg-muted active:bg-muted flex-row items-center gap-2.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring`}
              onPress={() => reply(opt())}
            >
              <View class="w-5 h-5 rounded bg-background border border-border items-center justify-center shrink-0">
                <Text class="text-xs font-medium text-muted-foreground">{String(idx() + 1)}</Text>
              </View>
              <Text class="flex-1 text-sm text-foreground">{opt()}</Text>
            </View>
          )}
        </Each>
      </Scroll>
      <View class="flex-row items-center gap-2">
        <Input
          class={`flex-1 min-w-0 px-3 ${control} bg-background border border-input text-sm text-foreground placeholder:text-muted-foreground`}
          placeholder={L("task.answerPlaceholder")}
          value={answer()}
          onChange={(e) => type(e.value)}
          onSubmit={submit}
        />
        <If
          when={Boolean(answer().trim())}
          else={
            <View
              role="button"
              class={`${control} px-3 hover:bg-muted items-center justify-center active:scale-95 focus-visible:ring-2 focus-visible:ring-ring`}
              onPress={() =>
                reply("User skipped the question. Proceed with your best judgment.")
              }
            >
              <Text class="text-sm text-muted-foreground">{L("task.answerSkip")}</Text>
            </View>
          }
        >
          <View
            role="button"
            class={`${control} px-3.5 bg-primary items-center justify-center active:scale-95 focus-visible:ring-2 focus-visible:ring-ring`}
            onPress={submit}
          >
            <Text class="text-sm font-medium text-primary-foreground">{L("common.reply")}</Text>
          </View>
        </If>
      </View>
    </View>
  );
}
