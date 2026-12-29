import { Clipboard, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { streamChat } from "./inference/client";
import { MarkdownBlocks } from "./components/MarkdownBlocks";
import { tr, type I18nKey, type Locale, type UiStrings } from "./i18n";
import { pasteClipboardImage, pickLocalImages } from "./images";
import { quickAskShortcutLabel } from "./platform";
import { parseStreamingBlocksCached } from "./stream-smooth";
import type { CloudConfig, ImageAttachment, RouteTarget, TurnMetrics } from "./types";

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
      attachments.update((list) => [...list, img]);
      if (!prompt().trim()) {
        prompt.set(L("quickAsk.screenshotPrompt"));
      }
    }
  }

  async function handlePickImage() {
    const picked = await pickLocalImages();
    if (picked.length > 0) {
      attachments.update((list) => [...list, ...picked]);
    }
  }

  async function runQuickAsk() {
    const text = prompt().trim();
    const imgs = attachments();
    if ((!text && imgs.length === 0) || running()) return;

    answer.set("");
    error.set("");
    metrics.set(null);
    copied.set(false);
    const ac = new AbortController();
    controller = ac;
    running.set(true);

    try {
      const route = props.route();
      const cloud = props.cloud();
      const result = await streamChat({
        route,
        baseUrl: route === "cloud" ? cloud.baseUrl : props.baseUrl(),
        apiKey: route === "cloud" ? cloud.apiKey : undefined,
        modelId: route === "cloud" ? cloud.model : undefined,
        systemPrompt: "Answer concisely and directly. No filler.",
        history: [
          {
            id: "qa-user",
            role: "user",
            content: text || "Describe this image concisely.",
            images: imgs.length > 0 ? imgs : undefined,
          },
        ],
        enableThinking: false,
        cachePrompt: true,
        maxTokens: 1024,
        temperature: 0.3,
        signal: ac.signal,
        onDelta: ({ content }) => {
          if (content) answer.update((prev) => prev + content);
        },
      });
      metrics.set(result.metrics);
    } catch (err) {
      if (!(err instanceof Error && err.name === "AbortError")) {
        error.set(err instanceof Error ? err.message : String(err));
      }
    } finally {
      if (controller === ac) controller = null;
      running.set(false);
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
      titleBar={{ style: "hidden", height: 40 }}
      defaultSize={{ width: 640, height: 420 }}
      defaultPosition="center"
      onOpenChange={(e) => {
        if (!e.open) {
          stop();
          props.onClose();
        }
      }}
    >
      <View class="flex-1 bg-background/85 pt-9 px-4 pb-4 gap-3">
        <View class="flex-row items-center justify-between">
          <View class="flex-row items-center gap-2">
            <Text class="text-sm font-semibold text-foreground">{props.t().quickAskTitle}</Text>
            <Text class="text-xs text-muted-foreground">{props.modelName()}</Text>
          </View>
          <View class="flex-row items-center gap-2">
            <View
              role="button"
              onPress={() => void handlePasteImage()}
              class="rounded-md border border-border px-2 py-1"
            >
              <Text class="text-xs text-foreground">{props.t().quickAskPaste}</Text>
            </View>
            <View
              role="button"
              onPress={() => void handlePickImage()}
              class="rounded-md border border-border px-2 py-1"
            >
              <Text class="text-xs text-foreground">{props.t().quickAskPick}</Text>
            </View>
          </View>
        </View>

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
            onChange={(e) => prompt.set(e.value)}
            onSubmit={() => void runQuickAsk()}
            autoFocus
            placeholder={L("quickAsk.placeholder")}
            class="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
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
                blocks={() => parseStreamingBlocksCached(answer())}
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
            <If when={!running() && !answer() && !error()}>
              <Text class="text-xs text-muted-foreground">{L("quickAsk.tip", { shortcut: quickAskShortcutLabel() })}</Text>
            </If>
          </View>
        </Scroll>

        <View class="flex-row items-center justify-between">
          <Text class="text-xs text-muted-foreground">
            {metrics()
              ? `${L("metrics.tokPerSec", { rate: (metrics()!.predTps ?? 0).toFixed(1) })} · ${L("metrics.wall", { sec: (metrics()!.wallMs / 1000).toFixed(2) })}`
              : L("quickAsk.footerDefault")}
          </Text>
          <View class="flex-row items-center gap-3">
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
    </Window>
  );
}
