import { mount, signal, Text, View } from "nsh";
import { MobileRemoteHub } from "./components/MobileRemoteHub";
import { PairLinkModal } from "./components/PairLinkModal";
import { WelcomeStage } from "./components/WelcomeStage";
import type { PendingPairLink } from "./controllers/remote-bridge";
import { getStrings } from "./i18n";
import type { RemoteDesktopConfig } from "./remote-client";

/** A phone's way from the first screen to a connected computer, with what it asked for so far. */
function App() {
  const log = signal<string[]>([]);
  const note = (entry: string) => log.update((list) => [...list, entry]);
  const page = signal<"welcome" | "connect">("welcome");
  const devices = signal<RemoteDesktopConfig[]>([]);
  const pending = signal<PendingPairLink | null>(null);
  const ask = () =>
    pending.set({
      name: "Mac Studio",
      host: "relay.example.com",
      isRelay: true,
      replaces: "Mac Studio",
      sameName: null,
      resolve: (accepted) => {
        note(`consent:${accepted}`);
        pending.set(null);
      },
    });
  return (
    <View class="flex-1 bg-background">
      <If
        when={page() === "connect"}
        else={
          <WelcomeStage
            t={() => getStrings("en")}
            locale={() => "en"}
            onOpenNetwork={() => page.set("connect")}
            onOpenModels={() => note("cloud")}
            onSelectStarter={() => {}}
          />
        }
      >
        <MobileRemoteHub
          locale={() => "en"}
          devices={devices}
          activeDevice={() => devices()[0] ?? null}
          connected={() => false}
          lastError={() => "The computer is offline."}
          waitingTitle={() => null}
          onPairDesktop={(raw) => {
            note(`link:${raw}`);
            devices.set([{ id: "d1", name: "Mac Studio", url: "http://192.168.1.10:11435", token: "t" }]);
          }}
          onPairByPin={async (host, pin) => {
            note(`pin:${host}:${pin}`);
            return false;
          }}
          onRetryConnection={() => note("retry")}
          onSelectDevice={() => {}}
          onUnpairDevice={() => {}}
          onOpenRemoteScreen={() => {}}
          onShowWaiting={() => {}}
          onBack={ask}
          onNotice={note}
        />
      </If>
      <If when={pending() !== null}>
        <PairLinkModal locale={() => "en"} pending={pending} />
      </If>
      <Text class="text-xs text-muted-foreground">{`log ${log().join(",")}`}</Text>
    </View>
  );
}

mount(() => <App />);
