import { Image, Text, View } from "nsh";
import type { JSX } from "nsh/jsx-runtime";
import appIcon from "../../assets/icon.png";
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
      <View class="w-full max-w-[680px] items-center">
        <Image src={appIcon} class="w-[36px] h-[36px] rounded-[9px] mb-4" />
        <Text class="text-[26px] font-medium text-foreground mb-7 tracking-tight">
          {props.t().welcomeTitle}
        </Text>

        {props.children}

        {/* Whisper-quiet Starter Chips */}
        <View class="flex-row flex-wrap items-center justify-center gap-2 mt-4">
          <Each of={props.t().starterChips}>
            {(chip) => (
              <View
                role="button"
                class="px-3.5 py-1.5 rounded-full bg-card border border-border/70 hover:bg-secondary hover:border-foreground/15 active:scale-[0.96] flex-row items-center gap-1.5 shadow-xs transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
                onPress={() => props.onSelectStarter(chip().prompt)}
              >
                <Icon name={chip().icon} size={13} tone="muted" />
                <Text class="text-[12px] text-foreground/85">{chip().label}</Text>
              </View>
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}
