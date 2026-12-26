import { keyboardFrame, safeArea, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
import { hapticSelection } from "../mobile-haptics";
import { isDesktopPlatform } from "../platform";
import { Icon } from "./Icon";

export interface PendingAskUserState {
  id: string;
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

  const desktop = isDesktopPlatform();
  const dismiss = () =>
    props.pending()?.resolve("User skipped the question. Proceed with your best judgment.");

  return (
    <View
      class={`absolute inset-0 ${desktop ? "items-center justify-center p-4" : "justify-end"}`}
      style={{
        zIndex: 100,
        paddingTop: Math.max(safeArea().top, 16),
        paddingBottom: desktop ? Math.max(keyboardFrame().height, safeArea().bottom, 16) : 0,
      }}
    >
      <View
        role="button"
        focusable={false}
        accessibilityLabel={L("a11y.dismissQuestion")}
        class="absolute inset-0"
        style={{ backgroundColor: desktop ? "rgba(0, 0, 0, 0.35)" : "rgba(0, 0, 0, 0.5)" }}
        onPress={dismiss}
      />
      <View
        class={`w-full max-h-full ${desktop ? "max-w-md rounded-3xl border p-5" : "rounded-t-3xl border-t px-4 pt-3"} bg-card border-border shadow-2xl flex-col gap-3 overflow-hidden`}
        style={
          !desktop
            ? { paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom, 20) }
            : undefined
        }
        onPanEnd={
          !desktop
            ? (e) => {
                if (
                  !e.cancelled &&
                  e.translation.y > 56 &&
                  Math.abs(e.translation.y) > Math.abs(e.translation.x) * 1.3
                ) {
                  hapticSelection();
                  dismiss();
                }
              }
            : undefined
        }
      >
        <If when={!desktop}>
          <View class="items-center pb-1">
            <View class="w-9 h-1 rounded-full bg-muted-foreground/30" />
          </View>
        </If>
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <Icon name="sparkles" size={16} tone="accent" />
            <Text class="text-base font-medium text-foreground">
              {L("hitl.askUserTitle")}
            </Text>
          </View>
          <View
            role="button"
            accessibilityLabel={L("a11y.skipQuestion")}
            class="px-2 py-1 rounded-md bg-secondary hover:bg-muted/80 active:scale-95"
            onPress={dismiss}
          >
            <Text class="text-xs text-muted-foreground">
              {desktop ? `${L("common.cancel")} (Esc)` : L("common.cancel")}
            </Text>
          </View>
        </View>

        <Scroll class="max-h-72">
          <View class="flex-col gap-3">
            <Text class="text-sm leading-5 text-foreground">
              {props.pending()?.question ?? ""}
            </Text>

            <If when={(props.pending()?.options.length ?? 0) > 0}>
              <View class="flex-col gap-1.5">
                <Each of={props.pending()?.options ?? []} key={(opt, idx) => `${idx}:${opt}`}>
                  {(opt) => (
                    <View
                      role="button"
                      class={`px-3.5 ${desktop ? "py-2" : "py-2.5"} rounded-xl bg-secondary border border-border hover:bg-muted/80 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring transition-all duration-150`}
                      onPress={() => {
                        customInput.set("");
                        props.pending()?.resolve(opt());
                      }}
                    >
                      <Text class="text-sm font-medium text-foreground">{opt()}</Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>
          </View>
        </Scroll>

        <View class="flex-row items-center gap-2 pt-1">
          <Input
            autoFocus={desktop}
            class="flex-1 px-3 py-2 rounded-xl bg-card border border-input text-sm text-foreground placeholder:text-muted-foreground"
            placeholder={L("hitl.askUserPlaceholder")}
            value={customInput()}
            onChange={(e) => customInput.set(e.value)}
            onSubmit={submitCustom}
          />
          <View
            role="button"
            class={`px-3.5 py-2 rounded-xl bg-primary active:scale-95 focus-visible:ring-2 focus-visible:ring-ring transition-all ${
              customInput().trim() ? "hover:opacity-90" : "opacity-50"
            }`}
            onPress={submitCustom}
          >
            <Text class="text-xs font-medium text-primary-foreground">
              {L("common.reply")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
