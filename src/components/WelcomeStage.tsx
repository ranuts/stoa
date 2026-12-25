import { Image, keyboardFrame, Text, View } from "nsh";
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
    <View
      class={
        mobileKeyboardOpen()
          ? "flex-1 items-center justify-end px-3 pb-3 pt-2"
          : props.desktop
            ? "flex-1 items-center justify-start pt-[12%] px-6 pb-8"
            : "flex-1 items-center justify-start pt-[10%] px-4 pb-6"
      }
    >
      <View class="w-full max-w-2xl items-center">
        <If when={!mobileKeyboardOpen()}>
          <Image src={appIcon} class="w-10 h-10 rounded-xl mb-3.5 shadow-xs" />
        </If>
        <Text
          class={
            mobileKeyboardOpen()
              ? "text-lg font-medium text-foreground mb-2 tracking-tight"
              : "text-2xl font-medium text-foreground mb-1.5 tracking-tight"
          }
        >
          {props.t().welcomeTitle}
        </Text>
        <If when={!mobileKeyboardOpen()}>
          <Text class="text-sm text-muted-foreground/85 mb-4">
            {props.t().welcomeSub}
          </Text>

          {/* Ambient Model Readiness / First-Run Onboarding Pill */}
          <If when={Boolean(props.readinessLabel?.())}>
            <View
              role="button"
              class={`h-7 px-3 mb-5 rounded-full flex-row items-center gap-1.5 transition-all duration-150 active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
                props.isReady?.()
                  ? "bg-secondary/80 hover:bg-muted/80"
                  : "bg-amber-500/10 hover:bg-amber-500/15 border border-amber-500/25"
              }`}
              onPress={() => props.onOpenModels?.()}
            >
              <View
                class={`w-1.5 h-1.5 rounded-full ${
                  props.isReady?.() ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              <Text class="text-xs text-muted-foreground">{props.readinessLabel?.()}</Text>
              <If when={!props.isReady?.()}>
                <Icon name="chevron-right" size={11} tone="muted" />
              </If>
            </View>
          </If>
        </If>

        <View class="w-full relative z-20">{props.children}</View>

        {/* Borderless Tonal Starter Chips (consistent with Surface-over-Stroke system) */}
        <If when={!mobileKeyboardOpen()}>
          <View class="flex-row flex-wrap items-center justify-center gap-2 mt-4">
            <Each of={props.t().starterChips} key={(c) => c.label}>
              {(chip) => (
                <View
                  role="button"
                  class="h-8 px-3.5 rounded-full bg-secondary/85 hover:bg-muted active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
                  onPress={() => props.onSelectStarter(chip().prompt)}
                >
                  <Icon name={chip().icon} size={13} tone="muted" />
                  <Text class="text-xs leading-4 text-foreground/85">{chip().label}</Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </View>
    </View>
  );
}
