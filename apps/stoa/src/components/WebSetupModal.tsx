import { Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../i18n";
import { isDesktopPlatform } from "../platform";
import { Icon } from "./Icon";
import { Z_LAYER } from "./ui/layers";
import { OverlayModal } from "./ui/OverlayModal";

export type WebSetupDecision = "connect-chrome" | "open-settings" | "local-only";

export interface PendingWebSetupState {
  sessionId: string;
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
    <OverlayModal
      zIndex={Z_LAYER.WEB_SETUP}
      dismissLabel={L("a11y.dismissWebSearchSetup")}
      respectKeyboard
      onDismiss={() => props.pending()?.resolve("local-only")}
    >
      <View
        focusable={false}
        accessible={false}
        class="w-full max-w-md rounded-3xl bg-background border border-border shadow-2xl p-5 flex-col gap-3"
        onPress={() => {}}
      >
        <View class="flex-row items-center gap-2">
          <Icon name="plug" size={16} tone="accent" />
          <Text class="text-base font-medium text-foreground">
            {L("hitl.webSetupTitle")}
          </Text>
        </View>

        <Text class="text-sm leading-5 text-muted-foreground">
          {L("hitl.webSetupBody", { query: props.pending()?.query ?? "" })}
        </Text>

        <View class="p-3 rounded-xl bg-secondary border border-border">
          <Text class="text-xs leading-4 text-muted-foreground">
            {L("hitl.webSetupNote")}
          </Text>
        </View>

        <View class="flex-row flex-wrap justify-end gap-2 pt-1">
          <View
            role="button"
            class={`px-3 ${isDesktopPlatform() ? "py-2" : "min-h-11 justify-center"} rounded-xl bg-secondary border border-border hover:bg-muted/80 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring`}
            onPress={() => props.pending()?.resolve("local-only")}
          >
            <Text class="text-xs text-foreground">{L("hitl.webSetupLocalOnly")}</Text>
          </View>
          <View
            role="button"
            class={`px-3 ${isDesktopPlatform() ? "py-2" : "min-h-11 justify-center"} rounded-xl bg-muted border border-border hover:bg-muted/80 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring`}
            onPress={() => props.pending()?.resolve("open-settings")}
          >
            <Text class="text-xs font-medium text-foreground">
              {L("hitl.webSetupSettings")}
            </Text>
          </View>
          <View
            role="button"
            class={`px-3 ${isDesktopPlatform() ? "py-2" : "min-h-11 justify-center"} rounded-xl bg-primary hover:opacity-90 active:scale-95 transition-all focus-visible:ring-2 focus-visible:ring-ring`}
            onPress={() => props.pending()?.resolve("connect-chrome")}
          >
            <Text class="text-xs font-medium text-primary-foreground">
              {L("hitl.webSetupConnect")}
            </Text>
          </View>
        </View>
      </View>
    </OverlayModal>
  );
}
