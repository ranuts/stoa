import { batch, Clipboard, computed, effect, keyboardFrame, safeArea, Scroll, signal, Text, untracked, View } from "nsh";
import { Input } from "nsh/base";
import { streamChat } from "../inference/client";
import { getStrings, tr, type I18nKey, type Locale } from "../i18n";
import { isDesktopPlatform } from "../platform";
import { parseStreamingBlocksCached } from "../stream-smooth";
import type { ProviderProtocol, TurnMetrics } from "../types";
import { MarkdownBlocks } from "./MarkdownBlocks";
import { openActionMenu } from "./ui/ActionMenu";
import { SegmentedControl } from "./ui/SegmentedControl";
import { Z_LAYER } from "./ui/layers";

export interface CompareModelOption {
  id: string;
  label: string;
  route: "local" | "cloud";
  baseUrl: string;
  apiKey?: string;
  modelId?: string;
  protocol?: ProviderProtocol;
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
  /** The answer reached the length limit, so its end is missing. */
  isCut?: boolean;
}

export function CompareModal(props: CompareModalProps) {
  const promptDraft = signal<string>("");
  const paneA = signal<PaneState>({ optionIdx: 0, content: "", running: false, error: "" });
  const paneB = signal<PaneState>({ optionIdx: 1, content: "", running: false, error: "" });
  let abortCtrl: AbortController | null = null;

  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const desktop = isDesktopPlatform();
  const activeMobilePane = signal<"A" | "B">("A");

  // Reset draft and pane outputs cleanly on open, and abort active streams on close (including Escape)
  effect(() => {
    if (!props.open()) {
      abortCtrl?.abort();
      abortCtrl = null;
      return;
    }
    abortCtrl?.abort();
    batch(() => {
      promptDraft.set(untracked(() => props.initialPrompt()));
      paneA.set({ optionIdx: 0, content: "", running: false, error: "" });
      paneB.set({
        optionIdx: untracked(() => props.options().length) > 1 ? 1 : 0,
        content: "",
        running: false,
        error: "",
      });
    });
  });

  const runBoth = async () => {
    const opts = props.options();
    const prompt = promptDraft().trim();
    if (!prompt || opts.length === 0) return;

    abortCtrl?.abort();
    const myCtrl = new AbortController();
    abortCtrl = myCtrl;
    const sig = myCtrl.signal;

    const optA = opts[paneA().optionIdx % opts.length];
    const optB = opts[paneB().optionIdx % opts.length];

    batch(() => {
      paneA.set({ ...paneA(), content: "", running: true, error: "", metrics: undefined, isCut: false });
      paneB.set({ ...paneB(), content: "", running: true, error: "", metrics: undefined, isCut: false });
    });

    const runOne = async (
      opt: CompareModelOption,
      setter: typeof paneA,
    ) => {
      let acc = "";
      let flushTimer: ReturnType<typeof setTimeout> | null = null;
      const flushAcc = () => {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (abortCtrl !== myCtrl) return;
        setter.update((s) => (s.content === acc ? s : { ...s, content: acc }));
      };
      try {
        const res = await streamChat({
          route: opt.route,
          baseUrl: opt.baseUrl,
          apiKey: opt.apiKey,
          modelId: opt.modelId,
          protocol: opt.protocol,
          systemPrompt: props.systemPrompt(),
          history: [{ id: "cmp-u", role: "user", content: prompt }],
          enableThinking: false,
          cachePrompt: true,
          maxTokens: 3072,
          temperature: 0.7,
          signal: sig,
          onDelta: (d) => {
            if (abortCtrl !== myCtrl) return;
            if (d.content) {
              acc += d.content;
              if (!flushTimer) {
                flushTimer = setTimeout(flushAcc, 60);
              }
            }
          },
        });
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (abortCtrl !== myCtrl) return;
        setter.update((s) => ({
          ...s,
          content: acc,
          running: false,
          metrics: res.metrics,
          isCut: res.structuredFinishReason === "length",
        }));
      } catch (err) {
        if (flushTimer) {
          clearTimeout(flushTimer);
          flushTimer = null;
        }
        if (abortCtrl !== myCtrl) return;
        const isAbort =
          sig.aborted || (err instanceof Error && err.name === "AbortError");
        setter.update((s) => ({
          ...s,
          running: false,
          error: isAbort ? "" : err instanceof Error ? err.message : String(err),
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
      <View class="flex-1 min-w-0 min-h-0 rounded-2xl bg-card border border-border flex-col overflow-hidden">
        <View class="px-3 py-2 border-b border-border flex-row items-center justify-between gap-2 bg-secondary/40">
          <View class="flex-row items-center gap-1.5 flex-1 min-w-0">
            <Text class="text-xs font-medium text-foreground shrink min-w-0" style={{ numberOfLines: 1 }}>
              {title}: {currentOpt()?.label ?? "—"}
            </Text>
            <If when={Boolean(currentOpt())}>
              <View class="shrink-0 px-1.5 py-0.5 rounded bg-muted">
                <Text class="text-xs text-muted-foreground">
                  {currentOpt()?.route === "cloud" ? L("common.cloud") : L("common.local")}
                </Text>
              </View>
            </If>
          </View>
          <View
            role="button"
            class={`shrink-0 px-2.5 rounded-md bg-muted hover:bg-muted/80 justify-center ${desktop ? "py-0.5" : "min-h-11"}`}
            onPress={(e) => {
              const all = opts();
              if (state().running || all.length <= 1) return;
              openActionMenu({
                anchor: e.pagePosition,
                items: all.map((opt, idx) => ({
                  id: opt.id,
                  label: opt.label,
                  checked: idx === state().optionIdx % all.length,
                  onSelect: () => {
                    if (idx === state().optionIdx % all.length) return;
                    setter.set({
                      optionIdx: idx,
                      content: "",
                      running: false,
                      error: "",
                    });
                  },
                })),
              });
            }}
          >
            <Text class="text-xs text-foreground">{L("compare.switchModel")}</Text>
          </View>
        </View>
        <Scroll
          class="flex-1 min-h-0"
          contentClass="p-3"
          style={desktop ? { minHeight: 220, maxHeight: 360 } : undefined}
        >
          <If when={Boolean(state().error)}>
            <Text class="text-xs text-destructive">{state().error}</Text>
          </If>
          <If when={!state().error}>
            <If
              when={Boolean(state().content)}
              else={
                <Text class="text-sm text-muted-foreground leading-6">
                  {state().running ? L("compare.generating") : "—"}
                </Text>
              }
            >
              <MarkdownBlocks
                t={() => getStrings(props.locale())}
                locale={props.locale}
                blocks={computed(() => parseStreamingBlocksCached(state().content, `compare:${title}`))}
                isStreaming={() => state().running}
              />
            </If>
          </If>
        </Scroll>
        <View class="px-3 py-2 border-t border-border flex-row items-center justify-between">
          <Text class="text-xs text-muted-foreground">
            {state().metrics
              ? `${(state().metrics!.wallMs / 1000).toFixed(1)}s${
                  typeof state().metrics?.predTps === "number"
                    ? ` · ${L("metrics.tokPerSec", { rate: state().metrics!.predTps!.toFixed(1) })}`
                    : ""
                }`
              : state().running
                ? L("compare.streaming")
                : ""}
          </Text>
          <If when={Boolean(state().isCut)}>
            <Text class="text-xs text-muted-foreground flex-1 px-2" style={{ numberOfLines: 1 }}>
              {L("compare.cutOff")}
            </Text>
          </If>
          <If when={Boolean(state().content) && !state().running}>
            <View class="flex-row items-center gap-1.5">
              <View
                role="button"
                class={`px-2 rounded-md bg-muted hover:bg-muted/80 justify-center ${desktop ? "py-1" : "min-h-11"}`}
                onPress={() => {
                  void Clipboard.writeText(state().content);
                }}
              >
                <Text class="text-xs text-foreground">{L("common.copy")}</Text>
              </View>
              <View
                role="button"
                class={`px-2.5 rounded-md bg-primary justify-center ${desktop ? "py-1" : "min-h-11"}`}
                onPress={() => {
                  const prompt = (promptDraft() || props.initialPrompt()).trim();
                  props.onAdopt(prompt, state().content, currentOpt()?.label ?? title);
                  props.onClose();
                }}
              >
                <Text class="text-xs font-medium text-primary-foreground">
                  {L("compare.adoptReply")}
                </Text>
              </View>
            </View>
          </If>
        </View>
      </View>
    );
  };

  return (
    <If when={props.open()}>
      <View
        class={`absolute inset-0 items-center justify-center ${desktop ? "p-6" : "p-3"}`}
        style={{
          zIndex: Z_LAYER.MODAL,
          paddingTop: desktop ? 24 : Math.max(safeArea().top, 12),
          paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom, 12),
        }}
      >
        <View
          role="button"
          focusable={false}
          accessibilityLabel={L("a11y.closeCompareModal")}
          class="absolute inset-0"
          style={{ backgroundColor: "rgba(0,0,0,0.45)" }}
          onPress={() => {
            abortCtrl?.abort();
            props.onClose();
          }}
        />
        <View
          role="dialog"
          accessibilityLabel={L("compare.title")}
          focusable={false}
          accessible={false}
          class={`w-full max-w-4xl ${desktop ? "max-h-full" : "h-full"} rounded-3xl bg-background border border-border shadow-xl p-4 flex-col gap-3`}
          onPress={() => {}}
        >
          <View class="flex-row items-center justify-between gap-2">
            <View class="flex-1 min-w-0">
              <Text class="text-sm font-medium text-foreground">
                {L("compare.title")}
              </Text>
              <Text class="text-xs text-muted-foreground">
                {props.options().length < 2
                  ? L("compare.singleModelHint")
                  : L("compare.subtitle")}
              </Text>
            </View>
            <View
              role="button"
              accessibilityLabel={L("a11y.closeCompareModal")}
              class={`shrink-0 ${desktop ? "w-7 h-7" : "w-11 h-11"} rounded-lg items-center justify-center hover:bg-muted active:scale-95`}
              onPress={() => {
                abortCtrl?.abort();
                props.onClose();
              }}
            >
              <Text class="text-base text-muted-foreground">×</Text>
            </View>
          </View>

          <View class="flex-row gap-2">
            <Input
              accessibilityLabel={L("compare.placeholder")}
              class={`flex-1 min-w-0 px-3 rounded-lg bg-card border border-border text-sm text-foreground placeholder:text-muted-foreground ${desktop ? "py-1.5" : "min-h-11"}`}
              placeholder={L("compare.placeholder")}
              value={promptDraft()}
              onChange={(e) => promptDraft.set(e.value)}
              onSubmit={() => void runBoth()}
            />
            <View
              role="button"
              class={`shrink-0 px-4 ${desktop ? "py-1.5" : "min-h-11"} rounded-lg justify-center active:scale-95 transition-all ${
                paneA().running || paneB().running
                  ? "bg-destructive"
                  : promptDraft().trim()
                    ? "bg-primary"
                    : "bg-primary opacity-50"
              }`}
              onPress={() => {
                if (paneA().running || paneB().running) {
                  abortCtrl?.abort();
                } else {
                  void runBoth();
                }
              }}
            >
              <Text
                class={`text-xs font-medium ${
                  paneA().running || paneB().running
                    ? "text-destructive-foreground"
                    : "text-primary-foreground"
                }`}
              >
                {paneA().running || paneB().running ? getStrings(props.locale()).stop : L("compare.runBtn")}
              </Text>
            </View>
          </View>

          <If when={!desktop}>
            <SegmentedControl
              options={() => [
                { id: "A" as const, label: L("compare.modelA") },
                { id: "B" as const, label: L("compare.modelB") },
              ]}
              value={activeMobilePane}
              onChange={(v) => activeMobilePane.set(v)}
            />
          </If>

          <If
            when={desktop}
            else={
              <View class="flex-1 min-h-0 flex-col">
                <If when={activeMobilePane() === "A"} else={renderPane("B", paneB, paneB)}>
                  {renderPane("A", paneA, paneA)}
                </If>
              </View>
            }
          >
            <View class="flex-row gap-3">
              {renderPane("A", paneA, paneA)}
              {renderPane("B", paneB, paneB)}
            </View>
          </If>
        </View>
      </View>
    </If>
  );
}
