import { keymap, mount, Scroll, signal, Text, View } from "nsh";
import { DiffLines } from "./components/task/DiffLines";
import { WorkspacePanel } from "./components/WorkspacePanel";
import type { DeliverableFile, Session, ToolCallRecord } from "./types";

const edit = (id: string, path: string, old_str: string, new_str: string): ToolCallRecord => ({
  id,
  name: "edit_file",
  args: JSON.stringify({ path, old_str, new_str }),
  result: "OK",
});

function conversation(id: string, toolCalls: ToolCallRecord[]): Session {
  const deliverables = toolCalls.map((c): DeliverableFile => ({
    path: String(JSON.parse(c.args).path),
    action: "edited",
    toolCallId: c.id,
    timestamp: 1,
  }));
  return { id, title: id, messages: [{ id: `${id}-m`, role: "assistant", content: "", toolCalls, deliverables }] };
}

/** Two conversations that changed the same file, and what the app outside the panel gets to see. */
function App() {
  const first = signal(
    conversation("first", [
      edit("w1", "/work/src/a.ts", "const a = 1", "const a = 2"),
      edit("w2", "/work/b.ts", "let b", "let c"),
    ]),
  );
  const second = conversation("second", [edit("w3", "/work/src/a.ts", "const a = 1", "const a = 2")]);
  const isFirst = signal(true);
  const session = () => (isFirst() ? first() : second);
  const sent = signal("");
  const escapes = signal(0);
  keymap.bind("escape", () => escapes.update((n) => n + 1), { when: "always", overFocused: true });
  const long = Array.from({ length: 1000 }, (_, i) => `+ row ${i + 1}`).join("\n");
  return (
    <View class="flex-row h-full">
      <View>
        <Text>{`sent ${sent()}`}</Text>
        <Text>{`escapes ${escapes()}`}</Text>
        <View role="button" onPress={() => isFirst.update((v) => !v)}><Text>switch</Text></View>
        <View
          role="button"
          onPress={() => first.set(conversation("first", [edit("w9", "/work/src/a.ts", "other", "text")]))}
        >
          <Text>rewrite</Text>
        </View>
        <Scroll class="h-80">
          <DiffLines locale={() => "en"} text={() => long} />
        </Scroll>
      </View>
      <WorkspacePanel
        locale={() => "en"}
        rootDir={() => "/work"}
        activeTab={() => "changes"}
        onSelectTab={() => undefined}
        artifact={() => null}
        deliverables={() => session().messages[0].deliverables ?? []}
        session={session}
        onSendComments={(text) => sent.set(text)}
        onChooseFolder={() => undefined}
        onInsertMention={() => undefined}
        onNotice={() => undefined}
        onClose={() => undefined}
      />
    </View>
  );
}

mount(() => <App />);
