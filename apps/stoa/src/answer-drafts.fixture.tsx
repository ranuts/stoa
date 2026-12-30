import { mount, signal, Text, View } from "nsh";
import { ApprovalCard } from "./components/task/ApprovalCard";
import { QuestionCard } from "./components/task/QuestionCard";
import type { PendingApprovalState, PendingAskUserState } from "./harness/approvals";

/** A question and a request that wait in one conversation, while the user looks at another. */
function App() {
  const answers = signal<string[]>([]);
  const note = (entry: string) => answers.update((list) => [...list, entry]);
  const isHere = signal(true);
  const ask = (id: string): PendingAskUserState => ({
    id,
    sessionId: "s",
    question: `Which folder (${id})?`,
    options: [],
    resolve: (answer) => {
      note(`${id}:${answer}`);
      question.set(ask("q2"));
    },
  });
  const question = signal<PendingAskUserState | null>(ask("q1"));
  const approval = signal<PendingApprovalState | null>({
    id: "a1",
    sessionId: "s",
    req: { toolName: "run_command", summary: "ls", detail: "ls", riskLevel: "normal" },
    resolve: ({ decision, feedback }) => note(`a1:${decision}:${feedback}`),
  });
  return (
    <View class="px-3 flex-col gap-3">
      <If when={isHere()}>
        <QuestionCard locale={() => "en"} pending={question} />
        <ApprovalCard locale={() => "en"} pending={approval} covered={() => false} />
      </If>
      <View role="button" onPress={() => isHere.update((v) => !v)}>
        <Text>switch conversation</Text>
      </View>
      <Text>{`answers ${answers().join(",")}`}</Text>
    </View>
  );
}

mount(() => <App />);
