import { mount, signal, Text, View } from "nsh";
import { isAvailable as isPhone } from "nsh/mobile";
import process from "process";
import { MobileRemoteHub } from "./components/MobileRemoteHub";
import { PairLinkModal } from "./components/PairLinkModal";
import { WelcomeStage } from "./components/WelcomeStage";
import type { PendingPairLink } from "./controllers/remote-bridge";
import { getStrings } from "./i18n";
import { ActionMenuHost } from "./components/ui/ActionMenu";
import type { RemoteDesktopConfig } from "./remote-client";

/** A phone's way from the first screen to a connected computer, with what it asked for so far. */
function App() {
  const log = signal<string[]>([]);
  const note = (entry: string) => log.update((list) => [...list, entry]);
  const page = signal<"welcome" | "connect">("welcome");
  const connected = signal(false);
  const problem = signal("The computer is offline.");
  const permission = signal<"readonly" | "ask" | "auto">("ask");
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
          />
        }
      >
        <MobileRemoteHub
          locale={() => "en"}
          devices={devices}
          activeDevice={() => devices()[0] ?? null}
          connected={connected}
          lastError={problem}
          permissionMode={permission}
          workspaceDir={() => "/Users/me/project"}
          onSetPermission={(mode) => {
            note(`permission:${mode}`);
            permission.set(mode);
          }}
          waitingTitle={() => null}
          onPairDesktop={(raw) => {
            note(`link:${raw}`);
            if (!raw.startsWith("stoa://")) return false;
            devices.set([{ id: "d1", name: "Mac Studio", url: "http://192.168.1.10:11435", token: "t" }]);
            connected.set(raw.includes("awake"));
            return true;
          }}
          onPairByPin={async (host, pin) => {
            note(`pin:${host}:${pin}`);
            return false;
          }}
          onRetryConnection={() => problem.set("")}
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
      <ActionMenuHost locale={() => "en"} />
      <Text class="text-xs text-muted-foreground">{`log ${log().join(",")}`}</Text>
    </View>
  );
}

// A headless run reports the machine it runs on, not the platform the test opened
if (isPhone) Object.defineProperty(process, "platform", { value: "ios" });
mount(() => <App />);
