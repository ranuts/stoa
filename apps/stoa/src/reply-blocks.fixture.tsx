import { mount, Scroll, Text, View } from "nsh";
import { MarkdownBlocks } from "./components/MarkdownBlocks";
import { getStrings } from "./i18n";
import { parseContentBlocks } from "./markdown";

const STEPS = [
  "1. Install the tools",
  "2. Set them up",
  "   - pick a folder",
  "     - or make one",
  "3. Start it",
  "",
  "   ```sh",
  "   make start",
  "   ```",
  "",
  "4. Look at the result",
  "",
  "- [x] written",
  "- [ ] tested",
].join("\n");
const SMALL = "| Item | State |\n| --- | --- |\n| Scope | open |";
const columns = Array.from({ length: 12 }, (_, i) => `Column ${i + 1}`);
const WIDE = `| ${columns.join(" | ")} |\n|${columns.map(() => " --- |").join("")}\n| ${columns.map(() => "cell").join(" | ")} |`;

mount(() => (
  <Scroll class="flex-1 bg-background" contentClass="p-4 gap-4">
    {[STEPS, SMALL, WIDE].map((source, i) => (
      <View testID={["steps", "small", "wide"][i]}>
        <MarkdownBlocks
          t={() => getStrings("en")}
          blocks={() => parseContentBlocks(source)}
          isStreaming={() => false}
        />
      </View>
    ))}
    <Text>end</Text>
  </Scroll>
));
