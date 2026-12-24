import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
import { Icon } from "./Icon";

export interface PendingAskUserState {
  question: string;
  options: string[];
  resolve: (answer: string) => void;
}

export interface AskUserModalProps {
  locale: () => Locale;
  pending: () => PendingAskUserState | null;
}

export function AskUserModal(props: AskUserModalProps) {
  const customInput = signal("");
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const submitCustom = () => {
    const v = customInput().trim();
    if (!v) return;
    customInput.set("");
    props.pending()?.resolve(v);
  };

  return (
    <View class="absolute inset-0 items-center justify-center p-6">
      <View
        role="button"
        focusable={false}
        accessibilityLabel="Dismiss question"
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.35)" }}
        onPress={() => props.pending()?.resolve("User skipped the question. Proceed with your best judgment.")}
      />
      <View class="w-[460px] max-w-full rounded-[20px] bg-background border border-border shadow-2xl p-5 flex-col gap-3">
        <View class="flex-row items-center gap-2">
          <Icon name="sparkles" size={16} tone="accent" />
          <Text class="text-[15px] font-medium text-foreground">
            {L("hitl.askUserTitle")}
          </Text>
        </View>

        <Text class="text-[13.5px] leading-[21px] text-foreground">
          {props.pending()?.question ?? ""}
        </Text>

        <If when={(props.pending()?.options.length ?? 0) > 0}>
          <View class="flex-col gap-1.5">
            <Each of={props.pending()?.options ?? []}>
              {(opt) => (
                <View
                  role="button"
                  class="px-3.5 py-2 rounded-[10px] bg-secondary border border-border hover:bg-muted/80 active:scale-[0.99] focus-visible:ring-2 focus-visible:ring-ring transition-all duration-150"
                  onPress={() => {
                    customInput.set("");
                    props.pending()?.resolve(opt());
                  }}
                >
                  <Text class="text-[12.5px] font-medium text-foreground">{opt()}</Text>
                </View>
              )}
            </Each>
          </View>
        </If>

        <View class="flex-row items-center gap-2 pt-1">
          <Input
            autoFocus
            class="flex-1 px-3 py-1.5 rounded-[10px] bg-card border border-input text-[12.5px] text-foreground"
            placeholder={L("hitl.askUserPlaceholder")}
            value={customInput()}
            onChange={(e) => customInput.set(e.value)}
            onSubmit={submitCustom}
          />
          <View
            role="button"
            class="px-3.5 py-1.5 rounded-[10px] bg-primary hover:opacity-90 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={submitCustom}
          >
            <Text class="text-[12px] font-medium text-primary-foreground">
              {L("common.reply")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
