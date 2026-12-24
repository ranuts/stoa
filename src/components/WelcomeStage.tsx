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
    <View class="flex-1 items-center justify-center px-6 pb-16">
      <View class="w-full max-w-[680px] items-center">
        <Image src={appIcon} class="w-[38px] h-[38px] rounded-[10px] mb-4" />
        <Text class="text-[22px] font-medium text-foreground mb-1.5 tracking-tight">
          {props.t().welcomeTitle}
        </Text>
        <Text class="text-[13px] text-muted-foreground/85 mb-8">{props.t().welcomeSub}</Text>

        {props.children}

        {/* Feather-light Borderless Starter Chips */}
        <View class="flex-row flex-wrap items-center justify-center gap-2 mt-4">
          <Each of={props.t().starterChips}>
            {(chip) => (
              <View
                role="button"
                class="px-3 py-1.5 rounded-full bg-secondary/75 hover:bg-muted/80 active:scale-[0.96] flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
                onPress={() => props.onSelectStarter(chip().prompt)}
              >
                <Icon name={chip().icon} size={13} tone="muted" />
                <Text class="text-[12px] text-foreground/90">{chip().label}</Text>
              </View>
            )}
          </Each>
        </View>
      </View>
    </View>
  );
}
