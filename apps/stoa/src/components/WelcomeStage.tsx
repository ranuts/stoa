import { Image, keyboardFrame, Scroll, Text, View, type JSX } from "nsh";
import appIcon from "../../assets/logo-mark.png";
import { greetingKey } from "./task/HomeIntro";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import { MOTION_SNAPPY_STYLE } from "./ui/Enter";

export interface WelcomeStageProps {
  t: () => UiStrings;
  locale?: () => Locale;
  isReady?: () => boolean;
  onOpenModels?: () => void;
  onOpenNetwork?: () => void;
  /** What to go on with, under the greeting. */
  children?: JSX.Element;
}

export function WelcomeStage(props: WelcomeStageProps) {
  const L = (k: I18nKey) => tr(props.locale?.() ?? "en", k);
  const mobileKeyboardOpen = () => keyboardFrame().height > 0;
  const showMobileOnboarding = () => !props.isReady?.() && !mobileKeyboardOpen();

  return (
    <Scroll
      keyboardShouldPersistTaps="handled"
      class="flex-1"
      contentClass={
        mobileKeyboardOpen()
          ? "grow items-center justify-center px-5 py-4"
          : showMobileOnboarding()
            ? "grow items-center justify-center px-5 py-6"
            : "grow items-center justify-end px-5 pt-6 pb-2"
      }
    >
      <View class="w-full max-w-2xl items-center">
        <If when={showMobileOnboarding()}>
          <Image src={appIcon} class="w-11 h-11 rounded-2xl mb-3.5" />
        </If>
        <If
          when={showMobileOnboarding()}
          else={
            <View class="w-full flex-col">
              <Text
                class={
                  mobileKeyboardOpen()
                    ? "text-lg font-semibold text-foreground mb-1 tracking-tight text-center"
                    : "px-1 text-2xl font-semibold text-foreground mb-2 tracking-tight"
                }
              >
                {L(greetingKey(new Date().getHours()))}
              </Text>
              <If when={!mobileKeyboardOpen()}>{props.children}</If>
            </View>
          }
        >
          <Text class="text-xl font-semibold text-foreground mb-1.5 tracking-tight text-center">
            {L("mobileOnboard.title")}
          </Text>
          <Text class="text-sm text-muted-foreground mb-7 text-center leading-5 px-4">
            {L("mobileOnboard.subtitle")}
          </Text>
          <View
            role="button"
            class="w-full max-w-xs h-12 rounded-full bg-primary items-center justify-center active:opacity-85 active:scale-95 transition-opacity"
            style={MOTION_SNAPPY_STYLE}
            onPress={() => props.onOpenNetwork?.()}
          >
            <Text class="text-base font-semibold text-primary-foreground">
              {L("mobileOnboard.desktopTitle")}
            </Text>
          </View>
          <View
            role="button"
            class="min-h-11 mt-2 px-4 items-center justify-center active:opacity-70"
            onPress={() => props.onOpenModels?.()}
          >
            <Text class="text-sm text-muted-foreground">{L("mobileOnboard.cloudTitle")}</Text>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
