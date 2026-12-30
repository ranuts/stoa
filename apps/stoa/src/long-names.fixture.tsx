import { mount, Scroll, signal, Text, View } from "nsh";
import { isAvailable as isPhone } from "nsh/mobile";
import process from "process";
import { type DetectedCliAgent, detectedCliAgents } from "./cli-backend";
import { MarkdownBlocks } from "./components/MarkdownBlocks";
import { NoticeCard } from "./components/ModalHost";
import { ScheduledPage } from "./components/ScheduledPage";
import { ModelsTab } from "./components/settings/ModelsTab";
import type { SettingsModalProps } from "./components/settings/shared";
import { ChangedFiles } from "./components/task/ChangedFiles";
import { RunningSteps } from "./components/task/RunningSteps";
import { ToolActivityTimeline } from "./components/ToolActivityTimeline";
import { getStrings } from "./i18n";
import { createCustomModelSpec } from "./inference/models";
import { LONG } from "./long-names";
import { parseContentBlocks } from "./markdown";
import { isDesktopPlatform } from "./platform";
import { refreshCliStatus } from "./store/cli-status";
import { createAppStore } from "./store/useAppStore";
import type { ChatMessage } from "./types";

const nothing = () => {};
// A headless run reports the machine it runs on, not the platform the test opened
if (isPhone) Object.defineProperty(process, "platform", { value: "ios" });
const PAGES = ["scheduled", "changed files", "steps", "local models", "cloud models", "formula", "notice"] as const;

const reply: ChatMessage = {
  id: "a1",
  role: "assistant",
  content: "",
  toolCalls: [
    { id: "w1", name: "write_text_file", args: JSON.stringify({ path: LONG.path, content: "x" }), result: "ok" },
    { id: "w2", name: "write_text_file", args: JSON.stringify({ path: LONG.fileOnly, content: "x" }), result: "ok" },
    { id: "c1", name: LONG.command, args: "{}", status: "running" },
    { id: "c2", name: "run_shell", args: JSON.stringify({ command: `ls ${LONG.path}` }), result: LONG.word },
  ],
};

const cli = (
  id: "claude" | "codex" | "agy",
  authStatus: DetectedCliAgent["authStatus"],
): DetectedCliAgent => ({
  id,
  providerId: `${id}-cli`,
  baseUrl: `cli://${id}`,
  defaultModel: "sonnet",
  label: `${id} ${LONG.words}`,
  labelZh: id,
  installed: authStatus !== "unknown",
  authStatus,
  discoveredModels: [LONG.word],
  binaryPath: `/bin/${id}`,
  version: "1.0.0",
  installCmd: LONG.command,
  loginCmd: LONG.command,
});

/** Every page that shows names the user or a program chose, each with very long ones. */
function App() {
  const store = createAppStore(!isDesktopPlatform());
  const page = signal<(typeof PAGES)[number]>("scheduled");
  // A scan that never ends keeps the real one, which would start programs, from running
  void refreshCliStatus({ detect: () => new Promise(nothing) });
  detectedCliAgents.set([cli("claude", "ready"), cli("codex", "needs_login"), cli("agy", "unknown")]);
  store.customModels.set([{ ...createCustomModelSpec("/m/a.gguf", 4e9), name: LONG.word }]);
  store.cloudProviderKeys.set({ deepseek: "sk-saved" });
  store.cloudProviderUrls.set({ deepseek: `https://${LONG.word}.example.com/v1` });
  store.cloudProviderModels.set({ deepseek: [LONG.word, LONG.path] });
  const settings: Partial<SettingsModalProps> = {
    ...store,
    t: () => getStrings("en"),
    locale: () => "en",
    desktop: isDesktopPlatform(),
    isMac: true,
    modelsSubTab: () => (page() === "cloud models" ? "cloud" : "local"),
    onSelectModelsSubTab: nothing,
    onNotice: nothing,
  };
  return (
    <View class="flex-1 bg-background">
      <View class="flex-row flex-wrap gap-2">
        <Each of={PAGES} key={(p) => p}>
          {(p) => <Text onPress={() => page.set(p())}>{`open ${p()}`}</Text>}
        </Each>
      </View>
      <View testID="page" class="flex-1 flex-col">
        <If when={page() === "scheduled"}>
          <ScheduledPage
            locale={() => "en"}
            tasks={() =>
              [LONG.words, LONG.word].map((title, i) => ({
                id: String(i),
                title,
                prompt: LONG.word,
                intervalMins: 240,
                enabled: true,
                workspaceDir: `/Users/me/${LONG.word}`,
              }))
            }
            folder={() => `/Users/me/${LONG.word}`}
            onPickFolder={async () => null}
            onAddTask={nothing}
            onEditTask={nothing}
            onToggleTask={nothing}
            onRunTaskNow={nothing}
            onDeleteTask={nothing}
          />
        </If>
        <If when={page() !== "scheduled"}>
          <Scroll class="flex-1" contentClass="p-4">
            <If when={page() === "changed files"}>
              <ChangedFiles locale={() => "en"} reply={() => reply} onOpenFile={nothing} onNotice={nothing} />
            </If>
            <If when={page() === "steps"}>
              <RunningSteps
                locale={() => "en"}
                reply={() => reply}
                reasoning={() => ""}
                processView={() => "open"}
                toggled={() => true}
                onToggle={nothing}
              />
              <View testID="timeline">
                <ToolActivityTimeline
                  messageId="a1"
                  tools={() => reply.toolCalls ?? []}
                  locale={() => "en"}
                  running={() => true}
                  onNotice={nothing}
                />
              </View>
            </If>
            <If when={page() === "local models" || page() === "cloud models"}>
              <ModelsTab {...(settings as SettingsModalProps)} />
            </If>
            <If when={page() === "formula"}>
              <MarkdownBlocks
                t={() => getStrings("en")}
                blocks={() => parseContentBlocks(`$$${LONG.formula}$$\n\n$$x^2$$`)}
                isStreaming={() => false}
              />
            </If>
            <If when={page() === "notice"}>
              <View class="items-end gap-2">
                <NoticeCard text={() => "Saved"} onPress={nothing} />
                <NoticeCard text={() => `Could not save ${LONG.path}: ${LONG.words}`} onPress={nothing} />
                <NoticeCard text={() => LONG.words.repeat(20)} onPress={nothing} />
              </View>
            </If>
          </Scroll>
        </If>
      </View>
    </View>
  );
}

mount(() => <App />);
