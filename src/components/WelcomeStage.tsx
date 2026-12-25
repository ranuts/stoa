import { Image, Text, View } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import appIcon from "../../assets/logo-mark.png";
import type { UiStrings } from "../i18n";
import { Icon } from "./Icon";

export interface WelcomeStageProps {
  t: () => UiStrings;
  children?: JSX.Element;
  onSelectStarter: (prompt: string) => void;
}

export function WelcomeStage(props: WelcomeStageProps) {
  return (
    <View class="flex-1 items-center justify-start pt-[14%] px-6 pb-8">
      <View class="w-full max-w-2xl items-center">
        <Image src={appIcon} class="w-9 h-9 rounded-lg mb-4" />
        <Text class="text-2xl font-medium text-foreground mb-7 tracking-tight">
          {props.t().welcomeTitle}
        </Text>

        {props.children}

        {/* Borderless Tonal Starter Chips (consistent with Surface-over-Stroke system) */}
        <View class="flex-row flex-wrap items-center justify-center gap-2 mt-4">
          <Each of={props.t().starterChips}>
            {(chip) => (
              <View
                role="button"
                class="h-8 px-3.5 rounded-full bg-secondary/85 hover:bg-muted active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
                onPress={() => props.onSelectStarter(chip().prompt)}
              >
                <Icon name={chip().icon} size={13} tone="muted" />
                <Text class="text-xs leading-none text-foreground/85">{chip().label}</Text>
              </View>
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}
