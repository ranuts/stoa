import { keyboardFrame, safeArea, Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../i18n";
import { Icon } from "./Icon";

export type WebSetupDecision = "connect-chrome" | "open-settings" | "local-only";

export interface PendingWebSetupState {
  query: string;
  resolve: (decision: WebSetupDecision) => void;
}

export interface WebSetupModalProps {
  locale: () => Locale;
  pending: () => PendingWebSetupState | null;
}

export function WebSetupModal(props: WebSetupModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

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
        role="button"
        focusable={false}
        accessibilityLabel="Dismiss web search setup"
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.35)" }}
        onPress={() => props.pending()?.resolve("local-only")}
      />
      <View class="w-[460px] max-w-full rounded-[20px] bg-background border border-border shadow-2xl p-5 flex-col gap-3">
        <View class="flex-row items-center gap-2">
          <Icon name="plug" size={16} tone="accent" />
          <Text class="text-[15px] font-medium text-foreground">
            {L("hitl.webSetupTitle")}
          </Text>
        </View>

        <Text class="text-[13px] leading-[20px] text-muted-foreground">
          {L("hitl.webSetupBody", { query: props.pending()?.query ?? "" })}
        </Text>

        <View class="p-3 rounded-[12px] bg-secondary border border-border">
          <Text class="text-[12px] leading-[18px] text-muted-foreground">
            {L("hitl.webSetupNote")}
          </Text>
        </View>

        <View class="flex-row flex-wrap justify-end gap-2 pt-1">
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] bg-secondary border border-border hover:bg-muted/80 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.pending()?.resolve("local-only")}
          >
            <Text class="text-[12px] text-foreground">{L("hitl.webSetupLocalOnly")}</Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] bg-muted border border-border hover:bg-muted/80 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.pending()?.resolve("open-settings")}
          >
            <Text class="text-[12px] font-medium text-foreground">
              {L("hitl.webSetupSettings")}
            </Text>
          </View>
          <View
            role="button"
            class="px-3 py-2 rounded-[10px] bg-primary hover:opacity-90 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => props.pending()?.resolve("connect-chrome")}
          >
            <Text class="text-[12px] font-medium text-primary-foreground">
              {L("hitl.webSetupConnect")}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
