import { mount, signal, Text, View } from "nsh";
import { WorkCopyBar } from "./components/task/WorkCopyBar";

function App() {
  const waitingFor = signal<"merge" | "discard" | null>(null);
  return (
    <View class="flex-1 bg-background">
      <WorkCopyBar
        locale={() => "en"}
        sessionId={() => "s"}
        copy={() => ({ changed: 2 })}
        busy={() => waitingFor() !== null}
        waitingFor={waitingFor}
        large
        onMerge={() => waitingFor.set("merge")}
        onResolve={() => undefined}
        onDiscard={() => waitingFor.set("discard")}
      />
      <Text onPress={() => waitingFor.set(null)}>told</Text>
    </View>
  );
}

mount(() => <App />);
