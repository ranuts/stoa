import { computed, Text, View } from "nsh";
import { getMonoFontFamily } from "../../theme";
import { classifyDiffLine } from "../MarkdownBlocks";

export function DiffLines(props: { text: () => string }) {
  const lines = computed(() => props.text().split("\n").filter((l, i, all) => l || i < all.length - 1));
  const mono = () => (getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {});
  return (
    <View selectable class="flex-col">
      <Each of={lines()} key="index">
        {(line) => {
          const kind = () => classifyDiffLine(line());
          return (
            <View
              class={`px-2 rounded-sm ${
                kind() === "add" ? "bg-emerald-500/10" : kind() === "del" ? "bg-destructive/10" : ""
              }`}
            >
              <Text
                class={`text-xs leading-5 ${
                  kind() === "ctx" ? "text-muted-foreground" : "text-foreground"
                }`}
                style={mono()}
              >
                {line() || " "}
              </Text>
            </View>
          );
        }}
      </Each>
    </View>
  );
}
