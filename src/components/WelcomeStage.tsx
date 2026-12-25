import { Image, keyboardFrame, Scroll, Text, View } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import appIcon from "../../assets/logo-mark.png";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import { isWebPlatform, openDownloadPage } from "../platform";
import { Icon } from "./Icon";

export interface WelcomeStageProps {
  t: () => UiStrings;
  locale?: () => Locale;
  desktop?: boolean;
  children?: JSX.Element;
  readinessLabel?: () => string;
  isReady?: () => boolean;
  onOpenModels?: () => void;
  onPastePairDesktop?: () => void;
  onOpenNetwork?: () => void;
  onSelectStarter: (prompt: string) => void;
}

export function WelcomeStage(props: WelcomeStageProps) {
  const L = (k: I18nKey) => tr(props.locale?.() ?? "en", k);
  const isWeb = isWebPlatform();
  const mobileKeyboardOpen = () => !props.desktop && !isWeb && keyboardFrame().height > 0;
  const showMobileOnboarding = () =>
    !props.desktop && !isWeb && !props.isReady?.() && !mobileKeyboardOpen();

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
          <Image src={appIcon} class="w-11 h-11 rounded-2xl mb-3.5 shadow-xs" />
        </If>
        <If
          when={showMobileOnboarding()}
          else={
            <>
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

                {/* Ambient First-Run Onboarding Pill (Desktop & Web) */}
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
                {/* Subtle native-app download strip on Web */}
                <If when={isWeb}>
                  <View
                    role="button"
                    accessibilityLabel={tr(props.locale?.() ?? "en", "web.getNativeApp")}
                    class="mt-5 px-3.5 py-2 rounded-full bg-secondary/70 border border-border/70 hover:border-foreground/25 active:scale-95 flex-row flex-wrap items-center justify-center gap-1 transition-all duration-150"
                    onPress={openDownloadPage}
                  >
                    <Text class="text-xs text-muted-foreground">
                      {tr(props.locale?.() ?? "en", "web.welcomeNativeHint")}
                    </Text>
                    <Text class="text-xs font-medium text-foreground">
                      {tr(props.locale?.() ?? "en", "web.welcomeNativeLink")}
                    </Text>
                  </View>
                </If>
              </If>
            </>
          }
        >
          {/* Mobile Companion First-Run 2-Path Onboarding */}
          <Text class="text-xl font-semibold text-foreground mb-1 tracking-tight text-center">
            {L("mobileOnboard.title")}
          </Text>
          <Text class="text-xs text-muted-foreground mb-5 text-center leading-5">
            {L("mobileOnboard.subtitle")}
          </Text>

          <View class="w-full flex-col gap-3">
            {/* Path 1 (Recommended): Connect to Desktop Stoa */}
            <View class="w-full rounded-2xl bg-card border border-border p-4 flex-col gap-3">
              <View class="flex-row items-center justify-between gap-2">
                <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                  <View class="w-8 h-8 rounded-xl bg-accent/15 items-center justify-center shrink-0">
                    <Icon name="share" size={16} tone="accent" />
                  </View>
                  <View class="flex-col flex-1 min-w-0">
                    <Text class="text-sm font-semibold text-foreground">
                      {L("mobileOnboard.desktopTitle")}
                    </Text>
                    <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                      {L("mobileOnboard.desktopSub")}
                    </Text>
                  </View>
                </View>
                <View class="px-2 py-0.5 rounded-full bg-accent/15 shrink-0">
                  <Text class="text-xs font-medium text-accent">
                    {L("mobileOnboard.recommended")}
                  </Text>
                </View>
              </View>

              <View class="rounded-xl bg-secondary/70 px-3 py-2.5 flex-col gap-1">
                <Text class="text-xs text-foreground leading-5">{L("mobileOnboard.step1")}</Text>
                <Text class="text-xs text-foreground leading-5">{L("mobileOnboard.step2")}</Text>
                <Text class="text-xs text-foreground leading-5">{L("mobileOnboard.step3")}</Text>
              </View>

              <View
                role="button"
                class="w-full h-11 rounded-xl bg-accent items-center justify-center active:opacity-85 transition-all"
                onPress={() => props.onPastePairDesktop?.()}
              >
                <Text class="text-sm font-semibold text-white">
                  {L("settings.mobilePastePair")}
                </Text>
              </View>

              <View
                role="button"
                class="py-1 items-center justify-center active:opacity-70"
                onPress={() => props.onOpenNetwork?.()}
              >
                <Text class="text-xs text-muted-foreground">
                  {L("mobileOnboard.manualPairLink")}
                </Text>
              </View>
            </View>

            {/* Path 2: Standalone Cloud API */}
            <View
              role="button"
              class="w-full rounded-2xl bg-card border border-border px-4 py-3.5 flex-row items-center justify-between gap-3 active:bg-muted/70 transition-all"
              onPress={() => props.onOpenModels?.()}
            >
              <View class="flex-row items-center gap-3 flex-1 min-w-0">
                <View class="w-8 h-8 rounded-xl bg-secondary items-center justify-center shrink-0">
                  <Icon name="cpu" size={16} tone="foreground" />
                </View>
                <View class="flex-col flex-1 min-w-0">
                  <Text class="text-sm font-medium text-foreground">
                    {L("mobileOnboard.cloudTitle")}
                  </Text>
                  <Text class="text-xs text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
                    {L("mobileOnboard.cloudSub")}
                  </Text>
                </View>
              </View>
              <Icon name="chevron-right" size={15} tone="muted" />
            </View>
          </View>
        </If>
      </View>
    </Scroll>
  );
}
