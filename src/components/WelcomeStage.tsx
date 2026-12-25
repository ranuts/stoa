import { Image, keyboardFrame, Scroll, Text, View } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import appIcon from "../../assets/logo-mark.png";
import type { UiStrings } from "../i18n";
import { Icon } from "./Icon";

export interface WelcomeStageProps {
  t: () => UiStrings;
  desktop?: boolean;
  children?: JSX.Element;
  readinessLabel?: () => string;
  isReady?: () => boolean;
  onOpenModels?: () => void;
  onSelectStarter: (prompt: string) => void;
}

export function WelcomeStage(props: WelcomeStageProps) {
  const mobileKeyboardOpen = () => !props.desktop && keyboardFrame().height > 0;

  return (
    <Scroll
      class="flex-1"
      contentClass={
        mobileKeyboardOpen()
          ? "grow items-center justify-center px-5 py-4"
          : props.desktop
            ? "grow items-center justify-center px-6 py-10"
            : "grow items-center justify-center px-5 py-6"
      }
    >
      <View class="w-full max-w-2xl items-center">
        <If when={props.desktop || !mobileKeyboardOpen()}>
          <Image src={appIcon} class="w-11 h-11 rounded-2xl mb-4 shadow-xs" />
        </If>
        <Text
          class={
            mobileKeyboardOpen()
              ? "text-lg font-semibold text-foreground mb-1 tracking-tight text-center"
              : "text-2xl font-semibold text-foreground mb-2 tracking-tight text-center"
          }
        >
          {props.t().welcomeTitle}
        </Text>
        <If when={!mobileKeyboardOpen()}>
          <Text class="text-sm text-muted-foreground mb-5 text-center">
            {props.t().welcomeSub}
          </Text>

          {/* Ambient First-Run Onboarding Pill (only shown when no model is ready, avoiding duplication with Composer pill) */}
          <If when={Boolean(props.readinessLabel?.()) && !props.isReady?.()}>
            <View
              role="button"
              class="h-8 px-3.5 mb-5 rounded-full flex-row items-center gap-1.5 transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring bg-amber-500/15 hover:bg-amber-500/20 border border-amber-500/35"
              onPress={() => props.onOpenModels?.()}
            >
              <View class="w-1.5 h-1.5 rounded-full bg-amber-500" />
              <Text class="text-xs font-medium text-foreground">{props.readinessLabel?.()}</Text>
              <Icon name="chevron-right" size={11} tone="foreground" />
            </View>
          </If>
        </If>

        <If when={Boolean(props.children)}>
          <View class="w-full relative z-20">{props.children}</View>
        </If>

        {/* Elevated hairline Starter Chips (Claude Desktop / Linear surface craft) */}
        <If when={!mobileKeyboardOpen()}>
          <View class="flex-row flex-wrap items-center justify-center gap-2 mt-4">
            <Each of={props.t().starterChips} key={(c) => c.label}>
              {(chip) => (
                <View
                  role="button"
                  class={`${props.desktop ? "h-8" : "h-10"} px-3.5 rounded-full bg-card border border-border shadow-xs hover:border-foreground/25 hover:bg-secondary/50 active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring`}
                  onPress={() => props.onSelectStarter(chip().prompt)}
                >
                  <Icon name={chip().icon} size={14} tone="muted" />
                  <Text class="text-xs leading-4 font-medium text-foreground">{chip().label}</Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
