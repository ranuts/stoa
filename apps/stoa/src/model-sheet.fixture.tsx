import { mount, signal, Text, View } from "nsh";
import { RemoteModelSheet } from "./components/RemoteModelSheet";
import type { RemoteAvailableModel } from "./gateway";

const cli = (name: string, id: string, older?: boolean): RemoteAvailableModel => ({
  id: `cloud:claude-cli:${id}`,
  label: name,
  provider: "Claude Code CLI",
  kind: "cli",
  active: false,
  older,
});

/** The phone's model list for a computer whose subscription has current and superseded models. */
function App() {
  const picked = signal("");
  return (
    <View class="flex-1 bg-background">
      <Text>{`picked ${picked()}`}</Text>
      <RemoteModelSheet
        open={() => true}
        locale={() => "en"}
        desktopName={() => "Mac"}
        autoRoute={() => true}
        onSelectAuto={() => undefined}
        models={() => [cli("Opus 5.6", "opus"), cli("Sonnet 5.6", "sonnet"), cli("Opus 5.5", "claude-opus-5-5", true)]}
        onSelectModel={(m) => picked.set(m.id)}
        onClose={() => undefined}
      />
    </View>
  );
}

mount(() => <App />);
