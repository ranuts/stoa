import { Text, View } from "nsh";
import { hapticSelection } from "../mobile-haptics";
import { Icon } from "./Icon";

/** Title row of a page that covers the conversation on phones. */
export function PageHeader(props: {
  title: () => string;
  backLabel: () => string;
  onBack: () => void;
}) {
  return (
    <View class="h-11 flex-row items-center">
      <View
        role="button"
        accessibilityLabel={props.backLabel()}
        class="w-11 h-11 rounded-full items-center justify-center active:bg-muted transition-colors"
        onPress={() => {
          hapticSelection();
          props.onBack();
        }}
      >
        <Icon name="chevron-left" size={20} tone="foreground" />
      </View>
      <Text
        class="flex-1 min-w-0 text-base font-semibold text-foreground text-center"
        style={{ numberOfLines: 1 }}
      >
        {props.title()}
      </Text>
      <View class="w-11" />
    </View>
  );
}
