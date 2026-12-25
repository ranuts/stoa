import { cleanup, effect, keymap, Scroll, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { streamChat } from "../client";
import type { Locale } from "../i18n";
import type { TurnMetrics } from "../types";

export interface CompareModelOption {
  id: string;
  label: string;
  route: "local" | "cloud";
  baseUrl: string;
  apiKey?: string;
  modelId?: string;
}

export interface CompareModalProps {
  open: () => boolean;
  locale: () => Locale;
  initialPrompt: () => string;
  options: () => CompareModelOption[];
  systemPrompt: () => string;
  onAdopt: (prompt: string, content: string, modelLabel: string) => void;
  onClose: () => void;
}

interface PaneState {
  optionIdx: number;
  content: string;
  running: boolean;
  error: string;
  metrics?: TurnMetrics;
}

export function CompareModal(props: CompareModalProps) {
  const promptDraft = signal<string>("");
  const paneA = signal<PaneState>({ optionIdx: 0, content: "", running: false, error: "" });
  const paneB = signal<PaneState>({ optionIdx: 1, content: "", running: false, error: "" });
  let abortCtrl: AbortController | null = null;

  const zh = () => props.locale() === "zh";

  effect(() => {
    if (!props.open()) return;
    const off = keymap.bind(
      "escape",
      () => {
        abortCtrl?.abort();
        props.onClose();
      },
      { when: "always", overFocused: true },
    );
    cleanup(() => off());
  });

  const runBoth = async () => {
    const opts = props.options();
    const prompt = (promptDraft() || props.initialPrompt()).trim();
    if (!prompt || opts.length === 0) return;

    abortCtrl?.abort();
    abortCtrl = new AbortController();
    const sig = abortCtrl.signal;

    const optA = opts[paneA().optionIdx % opts.length];
    const optB = opts[paneB().optionIdx % opts.length];

    paneA.set({ ...paneA(), content: "", running: true, error: "", metrics: undefined });
    paneB.set({ ...paneB(), content: "", running: true, error: "", metrics: undefined });

    const runOne = async (
      opt: CompareModelOption,
      setter: typeof paneA,
    ) => {
      let acc = "";
      try {
        const res = await streamChat({
          route: opt.route,
          baseUrl: opt.baseUrl,
          apiKey: opt.apiKey,
          modelId: opt.modelId,
          systemPrompt: props.systemPrompt(),
          history: [{ id: "cmp-u", role: "user", content: prompt }],
          enableThinking: false,
          cachePrompt: true,
          maxTokens: 1536,
          temperature: 0.7,
          signal: sig,
          onDelta: (d) => {
            if (d.content) {
              acc += d.content;
              setter.update((s) => ({ ...s, content: acc }));
            }
          },
        });
        setter.update((s) => ({ ...s, content: acc, running: false, metrics: res.metrics }));
      } catch (err) {
        setter.update((s) => ({
          ...s,
          running: false,
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    };

    await Promise.all([runOne(optA, paneA), runOne(optB, paneB)]);
  };

  const renderPane = (title: string, state: () => PaneState, setter: typeof paneA) => {
    const opts = () => props.options();
    const currentOpt = () =>
      opts().length > 0 ? opts()[state().optionIdx % opts().length] : null;
    return (
      <View class="flex-1 min-w-0 rounded-[16px] bg-card border border-border flex-col overflow-hidden">
        <View class="px-3 py-2 border-b border-border flex-row items-center justify-between gap-2 bg-secondary/40">
          <Text class="text-[12px] font-medium text-foreground">
            {title}: {currentOpt()?.label ?? "—"}
          </Text>
          <View
            role="button"
            class="px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80"
            onPress={() => {
              const len = Math.max(1, opts().length);
              setter.update((s) => ({ ...s, optionIdx: (s.optionIdx + 1) % len }));
            }}
          >
            <Text class="text-[10.5px] text-foreground">{zh() ? "切换模型" : "Switch"}</Text>
          </View>
        </View>
        <Scroll class="flex-1 p-3" style={{ minHeight: 220, maxHeight: 360 }}>
          <If when={Boolean(state().error)}>
            <Text class="text-[12px] text-destructive">{state().error}</Text>
          </If>
          <If when={!state().error}>
            <Text class="text-[12.5px] text-foreground leading-[1.6]">
              {state().content || (state().running ? (zh() ? "生成中…" : "Generating…") : "—")}
            </Text>
          </If>
        </Scroll>
        <View class="px-3 py-2 border-t border-border flex-row items-center justify-between">
          <Text class="text-[10.5px] text-muted-foreground">
            {state().metrics
              ? `${(state().metrics!.wallMs / 1000).toFixed(1)}s${
                  typeof state().metrics?.predTps === "number"
                    ? ` · ${state().metrics!.predTps!.toFixed(1)} tok/s`
                    : ""
                }`
              : state().running
                ? zh()
                  ? "流式输出中"
                  : "Streaming"
                : ""}
          </Text>
          <If when={Boolean(state().content) && !state().running}>
            <View
              role="button"
              class="px-2.5 py-1 rounded-md bg-primary"
              onPress={() => {
                const prompt = (promptDraft() || props.initialPrompt()).trim();
                props.onAdopt(prompt, state().content, currentOpt()?.label ?? title);
                props.onClose();
              }}
            >
              <Text class="text-[11px] font-medium text-primary-foreground">
                {zh() ? "采纳此回复" : "Adopt Reply"}
              </Text>
            </View>
          </If>
        </View>
      </View>
    );
  };

  return (
    <If when={props.open()}>
      <View
        class="absolute inset-0 items-center justify-center p-6"
        style={{ zIndex: 90 }}
      >
        <View
          role="button"
          focusable={false}
          accessibilityLabel="Close compare modal"
          class="absolute inset-0"
          style={{ backgroundColor: "rgba(0,0,0,0.45)" }}
          onPress={() => {
            abortCtrl?.abort();
            props.onClose();
          }}
        />
        <View class="w-full max-w-[900px] rounded-[24px] bg-background border border-border shadow-xl p-4 flex-col gap-3">
          <View class="flex-row items-center justify-between">
            <View>
              <Text class="text-[15px] font-medium text-foreground">
                {zh() ? "多模型并行对比 (Arena)" : "Side-by-Side Model Compare"}
              </Text>
              <Text class="text-[11.5px] text-muted-foreground">
                {zh()
                  ? "同时向两个本地/云端模型提问并对比速度与回答质量"
                  : "Run the same prompt across two local/cloud models in parallel"}
              </Text>
            </View>
            <View
              role="button"
              class="w-7 h-7 rounded-lg items-center justify-center hover:bg-muted"
              onPress={() => {
                abortCtrl?.abort();
                props.onClose();
              }}
            >
              <Text class="text-[15px] text-muted-foreground">×</Text>
            </View>
          </View>

          <View class="flex-row gap-2">
            <Input
              class="flex-1 px-3 py-1.5 rounded-lg bg-card border border-border text-[12.5px] text-foreground"
              placeholder={
                props.initialPrompt() ||
                (zh() ? "输入要对比的提示词…" : "Enter prompt to compare…")
              }
              value={promptDraft() || props.initialPrompt()}
              onChange={(e) => promptDraft.set(e.value)}
              onSubmit={() => void runBoth()}
            />
            <View
              role="button"
              class="px-4 py-1.5 rounded-lg bg-primary justify-center"
              onPress={() => void runBoth()}
            >
              <Text class="text-[12px] font-medium text-primary-foreground">
                {zh() ? "开始对比" : "Compare"}
              </Text>
            </View>
          </View>

          <View class="flex-row gap-3">
            {renderPane("A", paneA, paneA)}
            {renderPane("B", paneB, paneB)}
          </View>
        </View>
      </View>
    </If>
  );
}
