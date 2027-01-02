import { Clipboard, computed, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { currentWindow, Window } from "nsh/desktop";
import { desktopShellClass, GLASS_PILL_STYLE, glassClusterClass, titleBarInsets } from "./components/ui/glass";
import { explainError } from "./harness/error-help";
import { isUnreachableError } from "./inference/provider-pool";
import { isCutOff, isRefusal, streamChat } from "./inference/client";
import { MarkdownBlocks } from "./components/MarkdownBlocks";
import { tr, type I18nKey, type Locale, type UiStrings } from "./i18n";
import { pasteClipboardImage, pickLocalImages } from "./images";
import { quickAskShortcutLabel } from "./platform";
import { parseStreamingBlocksCached } from "./stream-smooth";
import type { ChatMessage, CloudConfig, ImageAttachment, RouteTarget, TurnMetrics } from "./types";

const SYSTEM_PROMPT = "Answer concisely and directly. No filler.";
/** Stops a local model that never ends. A service gets its own limit (0), as thinking may count towards it. */
const LOCAL_MAX_TOKENS = 8192;

/** Asks a program on this computer. It may look, but not change anything: nobody could answer it here. */
async function askCli(
  cloud: CloudConfig,
  history: ChatMessage[],
  signal: AbortSignal,
  onDelta: (delta: { content?: string }) => void,
) {
  const { lookOnlyMode, parseCliBaseUrl, streamCliBackend } = await import("./cli-backend");
  const agent = parseCliBaseUrl(cloud.baseUrl);
  if (!agent) throw new Error(`Unknown program: ${cloud.baseUrl}`);
  return streamCliBackend({
    agent,
    modelId: cloud.model,
    history,
    systemPrompt: SYSTEM_PROMPT,
    mode: () => lookOnlyMode(agent),
    signal,
    onDelta,
    onPermissionRequest: async () => "deny",
  });
}

export interface QuickAskProps {
  t: () => UiStrings;
  locale?: () => Locale;
  open: () => boolean;
  onClose: () => void;
  route: () => RouteTarget;
  baseUrl: () => string;
  cloud: () => CloudConfig;
  modelName: () => string;
}

export function QuickAskPanel(props: QuickAskProps) {
  const prompt = signal<string>("");
  const attachments = signal<ImageAttachment[]>([]);
  const answer = signal<string>("");
  const error = signal<string>("");
  /** Why the answer is missing or not whole. */
  const shortfall = signal<string>("");
  const running = signal<boolean>(false);
  const metrics = signal<TurnMetrics | null>(null);
  const copied = signal<boolean>(false);
  const L = (k: I18nKey, p?: Record<string, string | number>) =>
    tr(props.locale?.() ?? "en", k, p);

  let controller: AbortController | null = null;

  function stop() {
    controller?.abort();
    controller = null;
    running.set(false);
  }

  async function handlePasteImage() {
    const img = await pasteClipboardImage();
    if (img) {
      error.set("");
      attachments.update((list) => [...list, img]);
      if (!prompt().trim()) {
        prompt.set(L("quickAsk.screenshotPrompt"));
      }
    } else {
      error.set(L("notices.noClipboardImage"));
    }
  }

  async function handlePickImage() {
    const picked = await pickLocalImages();
    if (picked.length > 0) {
      attachments.update((list) => [...list, ...picked]);
    }
  }

  function shortfallOf(result: { finishReason?: string; incomplete?: boolean }): string {
    const isEmpty = !answer().trim();
    if (isRefusal(result.finishReason)) return L("notices.modelRefused");
    if (isCutOff(result.finishReason)) return L(isEmpty ? "quickAsk.emptyCutOff" : "quickAsk.cutOff");
    if (result.finishReason === "repetition_loop") return L("notices.repetitionLoopStopped");
    if (result.incomplete) return L("quickAsk.brokeOff");
    return isEmpty ? L("quickAsk.empty", { model: props.modelName() }) : "";
  }

  async function runQuickAsk() {
    const text = prompt().trim();
    const imgs = attachments();
    if ((!text && imgs.length === 0) || running()) return;

    answer.set("");
    error.set("");
    shortfall.set("");
    metrics.set(null);
    copied.set(false);
    const ac = new AbortController();
    controller = ac;
    running.set(true);

    try {
      const route = props.route();
      const cloud = props.cloud();
      const history: ChatMessage[] = [
        {
          id: "qa-user",
          role: "user",
          content: text || L("quickAsk.screenshotPrompt"),
          images: imgs.length > 0 ? imgs : undefined,
        },
      ];
      const onDelta = ({ content }: { content?: string }) => {
        if (content && controller === ac) answer.update((prev) => prev + content);
      };
      const isCli = route === "cloud" && cloud.baseUrl.toLowerCase().startsWith("cli://");
      const result = isCli ? await askCli(cloud, history, ac.signal, onDelta) : await streamChat({
        route,
        baseUrl: route === "cloud" ? cloud.baseUrl : props.baseUrl(),
        apiKey: route === "cloud" ? cloud.apiKey : undefined,
        modelId: route === "cloud" ? cloud.model : undefined,
        systemPrompt: SYSTEM_PROMPT,
        history,
        enableThinking: false,
        cachePrompt: true,
        maxTokens: route === "cloud" ? 0 : LOCAL_MAX_TOKENS,
        temperature: 0.3,
        signal: ac.signal,
        onDelta,
      });
      if (controller === ac) {
        metrics.set(result.metrics);
        shortfall.set(shortfallOf(result));
      }
    } catch (err) {
      if (!ac.signal.aborted) {
        const raw = err instanceof Error ? err.message : String(err);
        const cliLogin = (await import("./cli-backend")).cliLoginCommand(props.cloud().baseUrl);
        const isCloud = props.route() === "cloud";
        const model = props.modelName();
        error.set(
          isUnreachableError(raw)
            ? L(isCloud ? "task.cloudUnreachable" : "quickAsk.localOffline", { model })
            : (explainError(raw, { locale: props.locale?.() ?? "en", cloud: isCloud, model, cliLogin: isCloud ? cliLogin : undefined })?.text ?? raw),
        );
      }
    } finally {
      // After a stop another question may be running already
      if (controller === ac) {
        controller = null;
        running.set(false);
      }
    }
  }

  async function copyAnswer() {
    if (!answer()) return;
    try {
      await Clipboard.writeText(answer());
      copied.set(true);
      setTimeout(() => copied.set(false), 1500);
    } catch {
      // ignore
    }
  }

  return (
    <Window
      id="quick-ask"
      kind="panel"
      level="floating"
      title={props.t().quickAskTitle}
      open={props.open()}
      closeOnEscape={true}
      backdrop="hud"
      titleBar={{ style: "hidden", height: 44 }}
      smoothWheel={true}
      defaultSize={{ width: 640, height: 420 }}
      defaultPosition="center"
      onOpenChange={(e) => {
        if (!e.open) {
          stop();
          props.onClose();
        }
      }}
    >
      <View class={`flex-1 flex-col ${desktopShellClass()}`}>
        <View
          desktop={{ windowDrag: true }}
          class="h-11 flex-row items-center justify-between gap-2"
          style={{
            paddingLeft: Math.max(16, titleBarInsets(currentWindow()).left + 8),
            paddingRight: Math.max(16, titleBarInsets(currentWindow()).right + 8),
          }}
        >
          <View class="flex-row items-center gap-2 flex-1 min-w-0">
            <Text class="text-sm font-semibold text-foreground shrink-0">{props.t().quickAskTitle}</Text>
            <Text class="text-xs text-muted-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
              {props.modelName()}
            </Text>
          </View>
          <View
            class={`shrink-0 h-8 px-1 rounded-xl flex-row items-center gap-1 ${glassClusterClass()}`}
            style={GLASS_PILL_STYLE}
          >
            <View
              role="button"
              onPress={() => void handlePasteImage()}
              class="h-6 px-2 rounded-lg hover:bg-background/50 items-center justify-center active:scale-95 transition-all"
            >
              <Text class="text-xs text-foreground">{props.t().quickAskPaste}</Text>
            </View>
            <View
              role="button"
              onPress={() => void handlePickImage()}
              class="h-6 px-2 rounded-lg hover:bg-background/50 items-center justify-center active:scale-95 transition-all"
            >
              <Text class="text-xs text-foreground">{props.t().quickAskPick}</Text>
            </View>
          </View>
        </View>
        <View class="flex-1 px-4 pb-4 gap-3">

        <If when={attachments().length > 0}>
          <View class="flex-row gap-2 flex-wrap">
            <Each of={attachments()} key={(img) => img.id}>
              {(img) => (
                <View class="flex-row items-center gap-1.5 rounded-md border border-border bg-muted/30 p-1">
                  <Image src={img().dataUrl} class="w-10 h-10 rounded" />
                  <View
                    role="button"
                    accessibilityLabel={L("a11y.removeImage")}
                    onPress={() =>
                      attachments.update((list) => list.filter((x) => x.id !== img().id))
                    }
                    class="w-6 h-6 items-center justify-center rounded-md hover:bg-muted"
                  >
                    <Text class="text-xs text-muted-foreground">×</Text>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>

        <View class="flex-row items-center gap-2">
          <Input
            value={prompt()}
            accessibilityLabel={L("quickAsk.placeholder")}
            onChange={(e) => prompt.set(e.value)}
            onSubmit={() => void runQuickAsk()}
            autoFocus
            placeholder={L("quickAsk.placeholder")}
            class="flex-1 min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          />
          <If
            when={running()}
            else={
              <View
                role="button"
                onPress={() => void runQuickAsk()}
                class={`rounded-lg bg-primary px-3.5 py-2 active:scale-95 transition-all ${
                  prompt().trim() || attachments().length > 0 ? "hover:opacity-90" : "opacity-50"
                }`}
              >
                <Text class="text-xs font-medium text-primary-foreground">
                  {props.t().quickAskSend}
                </Text>
              </View>
            }
          >
            <View
              role="button"
              accessibilityLabel={L("composer.stopGeneration")}
              onPress={stop}
              class="rounded-lg bg-destructive px-3.5 py-2"
            >
              <Text class="text-xs font-medium text-destructive-foreground">
                {props.t().stop}
              </Text>
            </View>
          </If>
        </View>

        <Scroll class="flex-1 rounded-lg border border-border bg-muted/20">
          <View selectable class="p-3 gap-2">
            <If when={Boolean(answer())}>
              <MarkdownBlocks
                blocks={computed(() => parseStreamingBlocksCached(answer(), "quick-ask"))}
                locale={() => props.locale?.() ?? "en"}
                t={props.t}
                isStreaming={running}
              />
            </If>
            <If when={running() && !answer()}>
              <View class="flex-row items-center gap-2 py-1">
                <View class="w-1.5 h-1.5 rounded-full bg-accent" />
                <Text class="text-xs text-muted-foreground">
                  {L("quickAsk.thinking")}
                </Text>
              </View>
            </If>
            <If when={Boolean(error())}>
              <Text class="text-xs text-destructive">
                {error()}
              </Text>
            </If>
            <If when={Boolean(shortfall())}>
              <Text class="text-xs text-muted-foreground">{shortfall()}</Text>
            </If>
            <If when={!running() && !answer() && !error() && !shortfall()}>
              <Text class="text-xs text-muted-foreground">{L("quickAsk.tip", { shortcut: quickAskShortcutLabel() })}</Text>
            </If>
          </View>
        </Scroll>

        <View class="flex-row items-center justify-between gap-2">
          <Text class="text-xs text-muted-foreground flex-1 min-w-0" style={{ numberOfLines: 1 }}>
            {metrics()
              ? `${L("metrics.tokPerSec", { rate: (metrics()!.predTps ?? 0).toFixed(1) })} · ${L("metrics.wall", { sec: (metrics()!.wallMs / 1000).toFixed(2) })}`
              : props.route() === "cloud"
                ? L("quickAsk.footerCloud", { model: props.modelName() })
                : L("quickAsk.footerLocal")}
          </Text>
          <View class="shrink-0 flex-row items-center gap-3">
            <If when={Boolean(answer())}>
              <View role="button" accessibilityLabel={L("a11y.copyAnswer")} onPress={() => void copyAnswer()}>
                <Text class="text-xs font-medium text-accent">
                  {copied() ? props.t().copied : props.t().copy}
                </Text>
              </View>
            </If>
            <View role="button" onPress={props.onClose}>
              <Text class="text-xs text-muted-foreground">{L("common.closeEsc")}</Text>
            </View>
          </View>
        </View>
        </View>
      </View>
    </Window>
  );
}
