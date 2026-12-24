import { Clipboard, Image, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { Window } from "nsh/desktop";
import { streamChat } from "./client";
import type { Locale, UiStrings } from "./i18n";
import { pasteClipboardImage, pickLocalImages } from "./images";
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
  const zh = () => (props.locale?.() ?? "en") === "zh";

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
        prompt.set(
          zh()
            ? "请简洁描述这张截图并提取关键文字信息。"
            : "Describe this screenshot and extract key text concisely.",
        );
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
            <Each of={attachments()}>
              {(img) => (
                <View class="flex-row items-center gap-1.5 rounded-md border border-border bg-muted/30 p-1">
                  <Image src={img().dataUrl} class="w-10 h-10 rounded" />
                  <View
                    role="button"
                    accessibilityLabel="Remove image"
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
            placeholder={
              zh()
                ? "输入问题或粘贴截图…（回车发送，Esc 关闭）"
                : "Ask anything or paste a screenshot… (Return to run, Esc to close)"
            }
            class="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
          />
          <If
            when={running()}
            else={
              <View
                role="button"
                onPress={() => void runQuickAsk()}
                class="rounded-lg bg-primary px-3.5 py-2"
              >
                <Text class="text-xs font-medium text-primary-foreground">
                  {props.t().quickAskSend}
                </Text>
              </View>
            }
          >
            <View
              role="button"
              accessibilityLabel={zh() ? "停止生成" : "Stop generation"}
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
          <View class="p-3 gap-2">
            <If when={Boolean(answer())}>
              <Text class="text-sm text-foreground">{answer()}</Text>
            </If>
            <If when={Boolean(error())}>
              <Text class="text-xs text-destructive">
                {error()}
              </Text>
            </If>
            <If when={!answer() && !error()}>
              <Text class="text-xs text-muted-foreground">
                {zh()
                  ? "提示：在任意应用中按 ⌘⇧K 随时唤起快捷提问，支持直接粘贴剪贴板截图离线识图。"
                  : "Tip: Press ⌘⇧K from any app to open Quick Ask. Paste a screenshot for instant offline vision."}
              </Text>
            </If>
          </View>
        </Scroll>

        <View class="flex-row items-center justify-between">
          <Text class="text-xs text-muted-foreground">
            {metrics()
              ? zh()
                ? `${(metrics()!.predTps ?? 0).toFixed(1)} 字/秒 · ${(metrics()!.wallMs / 1000).toFixed(2)}s`
                : `${(metrics()!.predTps ?? 0).toFixed(1)} tok/s · ${(metrics()!.wallMs / 1000).toFixed(2)}s`
              : zh()
                ? "极速直出 · KV 缓存已开启"
                : "Fast Reply · KV Cache ON"}
          </Text>
          <View class="flex-row items-center gap-3">
            <If when={Boolean(answer())}>
              <View role="button" accessibilityLabel="Copy answer" onPress={() => void copyAnswer()}>
                <Text class="text-xs font-medium text-accent">
                  {copied() ? props.t().copied : props.t().copy}
                </Text>
              </View>
            </If>
            <View role="button" onPress={props.onClose}>
              <Text class="text-xs text-muted-foreground">
                {zh() ? "关闭 (Esc)" : "Close (Esc)"}
              </Text>
            </View>
          </View>
        </View>
      </View>
    </Window>
  );
}
