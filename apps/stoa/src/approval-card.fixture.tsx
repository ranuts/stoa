import { mount, signal, Text, View } from "nsh";
import { isAvailable as isPhone } from "nsh/mobile";
import process from "process";
import type { PendingApprovalState } from "./harness/approvals";
import { ApprovalCard } from "./components/task/ApprovalCard";

/** Two requests in a row, a dangerous one first, with the answers given so far. */
function App() {
  const answers = signal<string[]>([]);
  const request = (id: string, riskLevel: "high" | "normal"): PendingApprovalState => ({
    id,
    sessionId: "s",
    req: { toolName: "run_command", summary: id, detail: id, riskLevel },
    resolve: ({ decision, feedback }) => {
      answers.update((list) => [...list, [id, decision, feedback].filter(Boolean).join(":")]);
      pending.set(id === "danger" ? request("plain", "normal") : null);
    },
  });
  const pending = signal<PendingApprovalState | null>(request("danger", "high"));
  return (
    <View class="px-3">
      <ApprovalCard locale={() => "en"} pending={pending} covered={() => false} />
      <Text>{`answers ${answers().join(",")}`}</Text>
    </View>
  );
}

// A headless run reports the machine it runs on, not the platform the test opened
if (isPhone) Object.defineProperty(process, "platform", { value: "ios" });
mount(() => <App />);
