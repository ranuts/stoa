import { mount, signal, Text, View } from "nsh";
import { isAvailable as isPhone } from "nsh/mobile";
import process from "process";
import { MessageList } from "./components/MessageList";
import { ActionMenuHost } from "./components/ui/ActionMenu";
import { getStrings } from "./i18n";
import type { ChatMessage } from "./types";

const TABLE = "| Item | State |\n| --- | --- |\n| Scope | open |";
const code = (lang: string, text: string) => `\`\`\`${lang}\n${text}\n\`\`\``;

/** One request with its answer, and what the actions asked for so far. */
function App() {
  const log = signal<string[]>([]);
  const note = (entry: string) => log.update((list) => [...list, entry]);
  const messages = signal<ChatMessage[]>([
    { id: "u1", role: "user", content: "What is missing?" },
    {
      id: "a1",
      role: "assistant",
      content: ["Two things.", TABLE, code("ts", "const a = 1;"), code("html", "<b>hi</b>")].join("\n\n"),
      modelName: "claude-sonnet-4-5-20250929",
    },
  ]);
  const readOnly = signal(false);
  const changeReply = (over: Partial<ChatMessage>) =>
    messages.update((list) => list.map((m) => (m.role === "assistant" ? { ...m, ...over } : m)));
  const changes: Array<[label: string, apply: () => void]> = [
    ["fail", () => changeReply({ content: "Error: No answer", error: "No answer", errorFix: "settings" })],
    ["fail midway", () => changeReply({ content: "Half", error: "No answer" })],
    ["stop midway", () => changeReply({ content: "Half", interrupted: true })],
    ["cut short", () => changeReply({ truncated: true })],
    ["redo stopped", () => changeReply({ content: "", interrupted: true, versions: [{ content: "Good" }, { content: "" }], activeVersionIndex: 1 })],
    ["changed a file", () => changeReply({ deliverables: [{ path: "src/login.ts", action: "edited", toolCallId: "t", timestamp: 1 }] })],
    ["undid the file", () => changeReply({ deliverables: [{ path: "src/login.ts", action: "edited", toolCallId: "t", timestamp: 1, undone: true }] })],
    ["read only", () => readOnly.set(true)],
  ];
  return (
    <View class="flex-1 bg-background">
      <MessageList
        t={() => getStrings("en")}
        locale={() => "en"}
        messages={messages}
        isGenerating={() => false}
        progressDots={() => ""}
        onEditAndBranch={(id, text) => note(`edit:${id}:${text}`)}
        onForkFromMessage={(id) => note(`fork:${id}`)}
        onQuoteReply={() => note("quote")}
        onRegenerate={(id) => note(`regenerate:${id}`)}
        onSwitchVersion={(id, index) => note(`version:${id}:${index}`)}
        onOpenModels={() => note("models")}
        readOnly={readOnly}
        onQuickPrompt={() => note("continue")}
        onOpenArtifact={(art) => note(`preview:${art.title}`)}
        onCopied={note}
      />
      <View class="flex-row flex-wrap gap-2">
        {changes.map(([label, apply]) => (
          <View role="button" onPress={apply}>
            <Text class="text-xs text-muted-foreground">{label}</Text>
          </View>
        ))}
      </View>
      <Text class="text-xs text-muted-foreground">{`log ${log().join(",")}`}</Text>
      <ActionMenuHost locale={() => "en"} />
    </View>
  );
}

// A headless run reports the machine it runs on, not the platform the test opened
if (isPhone) Object.defineProperty(process, "platform", { value: "ios" });
mount(() => <App />);
