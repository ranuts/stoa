import { mount, signal, Text, View } from "nsh";
import { ComposerPopovers, type ComposerPopoversProps } from "./components/ComposerPopovers";
import type { ModelSpec } from "./inference/models";

const model = (id: string, name: string) => ({ id, name, sizeLabel: "4 GB" }) as ModelSpec;

/** The model menu of a computer with two downloaded models. */
function App() {
  const picked = signal("nothing");
  const isOpen = signal(false);
  const menu: Partial<ComposerPopoversProps> = {
    locale: () => "en",
    desktop: true,
    popoverPlacement: "down",
    activePopover: () => (isOpen() ? "model" : null),
    onClosePopover: () => undefined,
    atMentionMatches: () => [],
    slashMatches: () => [],
    allModels: () => [model("a", "Alpha"), model("b", "Beta")],
    cachedModels: () => ({ a: { modelPath: "/a.gguf" }, b: { modelPath: "/b.gguf" } }),
    runningModelId: () => null,
    routeTarget: () => "cloud",
    cloudConfig: () => ({ baseUrl: "", model: "", apiKey: "" }),
    cloudProviderKeys: () => ({}),
    cloudProviderUrls: () => ({}),
    cloudProviderModels: () => ({}),
    onSelectLocalModel: (m) => picked.set(m.name),
  };
  return (
    <View class="w-96">
      <Text>{`picked ${picked()}`}</Text>
      <View role="button" onPress={() => isOpen.set(true)}>
        <Text>open menu</Text>
      </View>
      <ComposerPopovers {...(menu as ComposerPopoversProps)} />
    </View>
  );
}

mount(() => <App />);
