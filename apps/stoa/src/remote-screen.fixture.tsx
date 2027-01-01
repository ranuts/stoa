import { mount, signal, Text, View } from "nsh";
import { RemoteScreenModal } from "./components/RemoteScreenModal";
import { decryptE2eeJson, generateE2eeKey } from "./e2ee";

const e2eeKey = generateE2eeKey();
const computer = { id: "d", name: "Mac", url: "http://192.168.1.10:11435", token: "t", e2eeKey };

const log = signal<string[]>([]);
const isLocked = signal(false);
/** The computer: notes what is typed, and answers a moment later. */
globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
  if (init?.method !== "POST") return Response.json({}, { status: 500 });
  const cmd = await decryptE2eeJson<{ text?: string; key?: string }>(JSON.parse(String(init.body)), e2eeKey, "command");
  log.update((list) => [...list, cmd?.text ?? cmd?.key ?? "?"]);
  await new Promise((r) => setTimeout(r, 300));
  return isLocked()
    ? Response.json({ ok: false, code: "locked" }, { status: 400 })
    : Response.json({ ok: true }, { status: 202 });
}) as typeof fetch;

function App() {
  const notice = signal("");
  const open = signal(false);
  return (
    <View class="flex-1 bg-background">
      <Text>{`log ${log().join(",")}`}</Text>
      <Text>{`notice ${notice()}`}</Text>
      <View role="button" onPress={() => isLocked.set(true)}>
        <Text>lock</Text>
      </View>
      <View role="button" onPress={() => open.set(true)}>
        <Text>open</Text>
      </View>
      <View class="flex-1 relative">
        <RemoteScreenModal
          open={open}
          locale={() => "en"}
          remoteConfig={() => computer}
          onClose={() => open.set(false)}
          onNotice={(text) => notice.set(text)}
        />
      </View>
    </View>
  );
}

mount(() => <App />);
