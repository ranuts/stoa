import { mount, signal, Text, View } from "nsh";
import type { PendingApprovalState } from "./components/ApprovalModal";
import { ApprovalCard } from "./components/task/ApprovalCard";

/** Two requests in a row, a dangerous one first, with the answers given so far. */
function App() {
  const answers = signal<string[]>([]);
  const request = (id: string, riskLevel: "high" | "normal"): PendingApprovalState => ({
    id,
    req: { toolName: "run_command", summary: id, detail: id, riskLevel },
    resolve: (outcome) => {
      answers.update((list) => [...list, `${id}:${outcome.decision}`]);
      pending.set(id === "danger" ? request("plain", "normal") : null);
    },
  });
  const pending = signal<PendingApprovalState | null>(request("danger", "high"));
  return (
    <View>
      <ApprovalCard locale={() => "en"} pending={pending} covered={() => false} />
      <Text>{`answers ${answers().join(",")}`}</Text>
    </View>
  );
}

mount(() => <App />);
