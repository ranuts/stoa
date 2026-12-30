import { mount, signal, Text, View } from "nsh";
import { RunningSteps } from "./components/task/RunningSteps";
import { TaskTitle } from "./components/task/TaskTitle";
import type { ChatMessage } from "./types";

/** A reply that is being written, and the name of its conversation. */
function App() {
  const reply = signal<ChatMessage>({ id: "a", role: "assistant", content: "" });
  const written = signal(0);
  const renaming = signal(false);
  const saved = signal("");
  const step = () =>
    reply.update((r) => ({
      ...r,
      toolCalls: [...(r.toolCalls ?? []), { id: `t${r.toolCalls?.length ?? 0}`, name: "Read", args: "{}", result: "" }],
    }));
  const buttons: Array<[label: string, press: () => void]> = [
    ["write", () => written.update((n) => n + 10)],
    ["step", step],
    ["save", () => reply.update((r) => ({ ...r, content: "saved so far" }))],
    ["rename", () => renaming.set(true)],
  ];
  return (
    <View class="flex-1 bg-background">
      <TaskTitle
        locale={() => "en"}
        title={() => "A long question that was cut"}
        meta={() => ""}
        renaming={renaming}
        onStartRename={() => renaming.set(true)}
        onRename={(title) => {
          renaming.set(false);
          saved.set(`saved ${title}`);
        }}
      />
      <RunningSteps
        locale={() => "en"}
        reply={reply}
        reasoning={() => ""}
        written={written}
        processView={() => "open"}
        toggled={() => null}
        onToggle={() => undefined}
      />
      {buttons.map(([label, press]) => (
        <View role="button" onPress={press}>
          <Text class="text-xs text-foreground">{label}</Text>
        </View>
      ))}
      <Text class="text-xs text-foreground">{saved()}</Text>
    </View>
  );
}

mount(() => <App />);
