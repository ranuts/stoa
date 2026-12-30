import { mount, signal, Text, View } from "nsh";
import { TurnView } from "./components/task/TurnView";
import { getStrings, tr } from "./i18n";
import type { ChatMessage } from "./types";

const nothing = () => {};

/** A good answer whose redo failed, or was stopped before its first word. */
function App() {
  const log = signal("");
  const reply = signal<ChatMessage>({
    id: "a",
    role: "assistant",
    content: "Error: No answer",
    error: "No answer",
    versions: [{ content: "Good" }, { content: "Error: No answer" }],
    activeVersionIndex: 1,
  });
  return (
    <View class="flex-1 bg-background p-4">
      <TurnView
        t={() => getStrings("en")}
        locale={() => "en"}
        turn={() => ({ id: "t", user: { id: "u", role: "user", content: "Hi" }, reply: reply() })}
        running={() => false}
        isLast={() => true}
        busy={() => false}
        overlay={() => null}
        speakingMsgId={() => null}
        processView={() => "auto"}
        actions={{
          onRegenerate: nothing,
          onEditAndBranch: nothing,
          onFork: nothing,
          onQuote: nothing,
          onSwitchVersion: (id, index) => log.set(`version:${id}:${index}`),
          onToggleSpeak: nothing,
          onContinue: nothing,
          onEnableWebAndRetry: nothing,
          onOpenModels: nothing,
          onOpenArtifact: nothing,
          onOpenFile: nothing,
          onToggleSources: nothing,
          onNotice: (text) => log.set(text),
        }}
      />
      <View
        role="button"
        onPress={() => reply.update((r) => ({ ...r, content: "", error: undefined, interrupted: true }))}
      >
        <Text class="text-foreground">stop instead</Text>
      </View>
      <View role="button" onPress={() => reply.update((r) => ({ ...r, content: "Good", error: undefined }))}>
        <Text class="text-foreground">answer</Text>
      </View>
      <View
        role="button"
        onPress={() =>
          reply.update((r) => ({ ...r, error: tr("en", "errors.cliLogin", { name: "Claude Code", command: "claude login" }) }))
        }
      >
        <Text class="text-foreground">sign out</Text>
      </View>
      <Text class="text-foreground">{`log ${log()}`}</Text>
    </View>
  );
}

mount(() => <App />);
