import { mount, signal, Text, View } from "nsh";
import type { PendingApprovalState, PendingAskUserState } from "./harness/approvals";
import { AskSheet } from "./components/AskSheet";

const answers = signal<string[]>([]);
const note = (text: string) => answers.update((list) => [...list, text]);

const question = signal<PendingAskUserState | null>({
  id: "q",
  sessionId: "s",
  question: "Which folder?",
  options: ["Docs"],
  resolve: (answer) => {
    note(`question:${answer}`);
    question.set(null);
  },
});
const approval = signal<PendingApprovalState | null>({
  id: "a",
  sessionId: "s",
  req: {
    toolName: "run_shell",
    summary: "Run shell command",
    detail: "$ rm -rf build",
    riskLevel: "high",
    riskReason: "Destructive or privileged shell command",
  },
  resolve: (outcome) => {
    note(`approval:${outcome.decision}`);
    approval.set(null);
  },
});

mount(() => (
  <View class="flex-1">
    <Text>{`answers ${answers().join(",")}`}</Text>
    <If when={Boolean(approval() ?? question())}>
      <AskSheet locale={() => "en"} approval={approval} question={question} />
    </If>
  </View>
));
