import { cleanup, computed, effect, Scroll, Text, View, signal } from "nsh";
import { parseContentBlocks } from "@stoa/core/markdown";
import { tr, type Locale, type UiStrings } from "../i18n";
import { isDesktopPlatform } from "../platform";
import type { ProcessView } from "../storage";
import { clearStreamingBlockCache, parseStreamingBlocksCached } from "../stream-smooth";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem, PlanStep, ToolCallRecord, TurnMetrics } from "../types";
import { Icon } from "./Icon";
import { MarkdownBlocks } from "./MarkdownBlocks";
import { ToolActivityTimeline } from "./ToolActivityTimeline";
import { LiveDot, ReasoningPeekLines } from "./ui/Enter";

/**
 * Strips optional leading `<signature>...</signature>` metadata blocks from
 * reasoning streams without regexes.
 */
export function cleanReasoningText(raw: string): string {
  if (!raw) return "";
  const opening = "<signature>";
  if (raw.startsWith(opening)) {
    const closing = "</signature>";
    const end = raw.indexOf(closing, opening.length);
    if (end === -1) return "";
    let start = end + closing.length;
    while (start < raw.length && (raw[start] === "\n" || raw[start] === "\r")) {
      start++;
    }
    return raw.slice(start);
  }
  return raw;
}

function stripInlineMarkers(line: string): string {
  let s = line.trim();
  while (s.startsWith("#") || s.startsWith("-") || s.startsWith("*") || s.startsWith(">")) {
    s = s.slice(1).trimStart();
  }
  return s.replaceAll("**", "").replaceAll("__", "").replaceAll("`", "").trim();
}

/** Extracts the latest `maxLines` cleaned non-empty lines for live progressive-fade reasoning peek. */
export function extractReasoningPeek(raw: string, maxLines = 3): string[] {
  const cleaned = cleanReasoningText(raw);
  if (!cleaned.trim()) return [];
  const lines: string[] = [];
  for (const rawLine of cleaned.split("\n")) {
    const stripped = stripInlineMarkers(rawLine);
    if (stripped) lines.push(stripped);
  }
  return lines.slice(-maxLines);
}

/**
 * Extracts a crisp single-line summary for the collapsed reasoning row:
 * - While streaming: advances to the first line of the latest completed paragraph.
 * - Once settled: shows the first non-empty line.
 */
export function extractReasoningSummary(raw: string, running: boolean): string {
  const text = cleanReasoningText(raw);
  if (!text) return "";

  if (!running) {
    let at = 0;
    while (at < text.length) {
      const nl = text.indexOf("\n", at);
      const end = nl < 0 ? text.length : nl;
      const cleaned = stripInlineMarkers(text.slice(at, end));
      if (cleaned) return cleaned;
      if (nl < 0) break;
      at = nl + 1;
    }
    return "";
  }

  // While streaming, scan backward for paragraph starts instead of split("\n")ing the entire buffer.
  let pos = text.length;
  let fallback = "";
  while (pos > 0) {
    // Skip trailing blank/whitespace-only lines
    while (pos > 0 && (text[pos - 1] === "\n" || text[pos - 1] === "\r" || text[pos - 1] === " " || text[pos - 1] === "\t")) {
      pos--;
    }
    if (pos === 0) break;
    // Walk back to the start of this paragraph (preceded by a blank line or index 0)
    let paraStart = pos;
    while (paraStart > 0) {
      const prevNl = text.lastIndexOf("\n", paraStart - 1);
      if (prevNl < 0) {
        paraStart = 0;
        break;
      }
      const lineStart = prevNl + 1;
      // Check if the line immediately before `prevNl` is blank
      const prevPrevNl = prevNl > 0 ? text.lastIndexOf("\n", prevNl - 1) : -1;
      const prevLine = text.slice(prevPrevNl + 1, prevNl);
      if (!prevLine.trim()) {
        paraStart = lineStart;
        break;
      }
      paraStart = prevNl;
    }
    const firstNl = text.indexOf("\n", paraStart);
    const isCompleteLine = firstNl >= 0 && firstNl < text.length;
    const firstLine = text.slice(paraStart, firstNl < 0 ? text.length : firstNl);
    const cleaned = stripInlineMarkers(firstLine);
    if (cleaned) {
      if (isCompleteLine) return cleaned;
      if (!fallback) fallback = cleaned;
    }
    if (paraStart === 0) break;
    pos = paraStart - 1;
  }
  return fallback;
}

export function formatDurationCompact(ms: number, locale: Locale = "en"): string {
  const seconds = Math.max(0, ms) / 1000;
  const whole = Math.round(seconds);
  if (whole < 60) {
    return tr(locale, "process.durationSec", { sec: seconds < 10 ? seconds.toFixed(1) : whole });
  }
  return tr(locale, "process.durationMin", { min: Math.floor(whole / 60), sec: whole % 60 });
}

/** Whether a reply's steps are open: what the user chose for this reply, else the setting. */
export function isProcessOpen(toggled: boolean | null, view: ProcessView, running: boolean): boolean {
  return toggled ?? (view === "auto" ? running : view === "open");
}

export interface TurnProcessViewProps {
  messageId: string;
  reasoning: () => string;
  tools: () => ToolCallRecord[];
  plan?: () => PlanStep[];
  recalledMemories?: () => string[];
  ragExcerpts?: () => Array<{ source: string; snippet: string }>;
  metrics: () => TurnMetrics | undefined;
  interrupted: () => boolean;
  running: () => boolean;
  locale: () => Locale;
  t: () => UiStrings;
  processView: () => ProcessView;
  /** What the user chose for this reply, or null while they left it alone. */
  toggled: () => boolean | null;
  onToggle: (open: boolean) => void;
  reasoningExpanded: () => boolean;
  onToggleReasoning: () => void;
  onOpenArtifact?: (item: ArtifactItem) => void;
  onOpenSimulator?: () => void;
  onCopied: (msg: string) => void;
}

/**
 * Unified, borderless Turn Process disclosure wrapping model reasoning and
 * tool activity above the assistant answer: a summary row
 * ("Thought for 4.2s · 1 search ›") with the steps under it while open.
 */
export function TurnProcessView(props: TurnProcessViewProps) {
  const contextExpanded = signal(false);
  const elapsedSec = signal(0);

  effect(() => {
    if (!props.running()) {
      elapsedSec.set(0);
      return;
    }
    const startedAt = Date.now();
    elapsedSec.set(0);
    const id = setInterval(() => {
      elapsedSec.set(Math.floor((Date.now() - startedAt) / 1000));
    }, 1000);
    cleanup(() => clearInterval(id));
  });

  const hasReasoning = () => cleanReasoningText(props.reasoning()).trim().length > 0;
  const hasTools = () => props.tools().length > 0;
  const planSteps = () => props.plan?.() ?? [];
  const keyedPlanSteps = () =>
    planSteps().map((step, i) => ({ ...step, _key: step.id ?? `${i}:${step.title}` }));
  const hasPlan = () => planSteps().length > 0;
  const memories = () => props.recalledMemories?.() ?? [];
  const ragExcerpts = () => props.ragExcerpts?.() ?? [];
  const hasRecalledContext = () => memories().length > 0 || ragExcerpts().length > 0;
  const hasAny = () => hasReasoning() || hasTools() || hasPlan() || hasRecalledContext();
  const isReasoningOnly = () => hasReasoning() && !hasTools() && !hasPlan() && !hasRecalledContext();

  const processOpen = () => isProcessOpen(props.toggled(), props.processView(), props.running());
  // Reasoning alone has no rows to fold once it is done: its text is the body
  const bodyOpen = () =>
    isReasoningOnly() ? props.reasoningExpanded() || (props.running() && processOpen()) : processOpen();

  const monoFont = () => {
    const fam = getMonoFontFamily();
    return fam ? { fontFamily: fam } : {};
  };

  const summaryHeaderLabel = () => {
    const loc = props.locale();
    const tools = props.tools();
    const m = props.metrics();
    const parts: string[] = [];

    if (props.running()) {
      if (hasTools() && !hasReasoning()) {
        const allWeb = tools.every((tc) => tc.name === "web_search" || tc.name === "fetch_url");
        return allWeb
          ? tr(loc, "tools.searchingWeb", { count: tools.length })
          : tr(loc, "tools.runningTools", { count: tools.length });
      }
      return tr(loc, "process.liveWorking");
    }

    if (props.interrupted()) {
      parts.push(tr(loc, "process.stopped"));
    } else if (m && m.wallMs > 0) {
      const dur = formatDurationCompact(m.turnMs ?? m.wallMs, loc);
      parts.push(
        tr(loc, "process.workedFor", { duration: dur }),
      );
    } else {
      parts.push(tr(loc, "process.worked"));
    }

    if (tools.length > 0) {
      const allWeb = tools.every((tc) => tc.name === "web_search" || tc.name === "fetch_url");
      parts.push(
        allWeb
          ? tr(loc, "process.searchSuffix", { count: tools.length })
          : tr(loc, "process.stepsSuffix", { count: tools.length }),
      );
    }

    if (memories().length > 0) {
      parts.push(tr(loc, "process.memoriesUsed", { count: memories().length }));
    }
    if (ragExcerpts().length > 0) {
      parts.push(tr(loc, "process.ragDocsUsed", { count: ragExcerpts().length }));
    }

    return parts.join(" · ");
  };

  const reasoningSummary = computed(() => extractReasoningSummary(props.reasoning(), props.running()));
  const reasoningPeek = computed(() =>
    !props.running() || props.reasoningExpanded() ? ([] as string[]) : extractReasoningPeek(props.reasoning(), 3),
  );
  const reasoningCacheKey = `reasoning:${Math.random().toString(36).slice(2, 8)}`;
  cleanup(() => clearStreamingBlockCache(reasoningCacheKey));
  const reasoningBlocks = computed(() => {
    const cleaned = cleanReasoningText(props.reasoning());
    if (!cleaned.trim()) return [];
    if (props.running()) return parseStreamingBlocksCached(cleaned, reasoningCacheKey);
    clearStreamingBlockCache(reasoningCacheKey);
    return parseContentBlocks(cleaned);
  });

  return (
    <If when={hasAny()}>
      <View class="mb-3.5 flex-col">
        {/* Unified Turn Process header: collapsible both while running and when settled */}
        <View
          role="button"
          accessibilityState={{ expanded: bodyOpen() }}
          class={`w-full ${isDesktopPlatform() ? "pb-2" : "min-h-11 py-2"} border-b border-border/55 flex-row items-center gap-2 hover:opacity-85 transition-opacity`}
          onPress={() => {
            const next = !bodyOpen();
            const syncReasoning = isReasoningOnly() && props.reasoningExpanded() !== next;
            props.onToggle(next);
            if (syncReasoning) props.onToggleReasoning();
          }}
        >
          <If when={props.running()}>
            <LiveDot small />
          </If>
          <Text
            class={`text-sm ${
              props.running() ? "font-medium text-foreground/85" : "text-muted-foreground"
            }`}
          >
            {summaryHeaderLabel()}
          </Text>
          <If when={props.running() && elapsedSec() > 0}>
            <Text class="text-xs text-muted-foreground" style={monoFont()}>
              {elapsedSec()}s
            </Text>
          </If>
          <Icon
            name={bodyOpen() ? "chevron-down" : "chevron-right"}
            size={12}
            tone="muted"
          />
        </View>

        {/* Expanded (or live streaming) process body */}
        <If when={bodyOpen()}>
          <View class="flex-col gap-2 pt-2.5 pb-1">
            {/* Borderless Reasoning Row with live 1-line summary & Markdown body */}
            <If when={hasReasoning()}>
              <View class="flex-col">
                <If when={hasTools() || hasPlan() || hasRecalledContext() || props.running()}>
                  <View
                    role="button"
                    class={`${isDesktopPlatform() ? "py-1" : "min-h-11 py-2"} px-1.5 -ml-1.5 rounded-lg hover:bg-muted/50 flex-row items-center gap-2 transition-colors`}
                    onPress={props.onToggleReasoning}
                  >
                    <Icon name="sparkles" size={13} tone="muted" />
                    <Text class="text-sm text-muted-foreground">
                      {props.running()
                        ? tr(props.locale(), "process.thinking")
                        : tr(props.locale(), "process.thoughtProcess")}
                    </Text>
                    <If when={!props.reasoningExpanded() && Boolean(reasoningSummary())}>
                      <View class="w-1 h-1 rounded-full bg-muted-foreground/40" />
                      <Text
                        class="text-xs text-muted-foreground flex-1"
                        style={{ numberOfLines: 1 }}
                      >
                        {reasoningSummary()}
                      </Text>
                    </If>
                    <Icon
                      name={props.reasoningExpanded() ? "chevron-down" : "chevron-right"}
                      size={11}
                      tone="muted"
                    />
                  </View>
                </If>

                <If when={props.running() && !props.reasoningExpanded() && reasoningPeek().length > 0}>
                  <View class="mt-1 ml-1.5">
                    <ReasoningPeekLines lines={reasoningPeek} />
                  </View>
                </If>

                <If when={props.reasoningExpanded()}>
                  <Scroll class="mt-1.5 ml-1.5 max-h-80 pl-3.5 border-l border-border/75 opacity-85">
                    <MarkdownBlocks
                      t={props.t}
                      locale={props.locale}
                      blocks={reasoningBlocks}
                      isStreaming={props.running}
                      compact
                      onOpenArtifact={props.onOpenArtifact}
                    />
                  </Scroll>
                </If>
              </View>
            </If>

            {/* Settled Agent Plan Checklist */}
            <If when={hasPlan()}>
              <View class="ml-1.5 pl-3 border-l border-border/75 flex-col gap-1">
                <View class="flex-row items-center justify-between gap-2 pb-0.5">
                  <Text class="text-xs font-medium text-muted-foreground">
                    {tr(props.locale(), "tools.taskPlan")}
                  </Text>
                  <Text class="text-xs text-muted-foreground" style={monoFont()}>
                    {planSteps().filter((s) => s.status === "done").length} / {planSteps().length}
                  </Text>
                </View>
                <Each of={keyedPlanSteps()} key={(step) => step._key}>
                  {(step) => (
                    <View class="flex-row items-center gap-2 py-0.5">
                      <Text
                        class={`text-xs ${
                          step().status === "done"
                            ? "text-accent font-semibold"
                            : step().status === "in_progress"
                              ? "text-foreground font-semibold"
                              : "text-muted-foreground"
                        }`}
                      >
                        {step().status === "done"
                          ? "✓"
                          : step().status === "in_progress"
                            ? "●"
                            : "○"}
                      </Text>
                      <Text
                        class={`text-xs flex-1 ${
                          step().status === "done"
                            ? "text-muted-foreground"
                            : "text-foreground"
                        }`}
                      >
                        {step().title}
                      </Text>
                    </View>
                  )}
                </Each>
              </View>
            </If>

            {/* Embedded Tool Steps Timeline */}
            <If when={hasTools()}>
              <ToolActivityTimeline
                messageId={props.messageId}
                tools={props.tools}
                locale={props.locale}
                running={props.running}
                embedded
                onOpenSimulator={props.onOpenSimulator}
                onNotice={props.onCopied}
              />
            </If>

            {/* Recalled Memories & Local RAG Excerpts Transparency */}
            <If when={hasRecalledContext()}>
              <View class="flex-col">
                <View
                  role="button"
                  class="py-1 px-1.5 -ml-1.5 rounded-lg hover:bg-muted/50 flex-row items-center gap-2 transition-colors"
                  onPress={() => contextExpanded.update((v) => !v)}
                >
                  <Icon name="book-open" size={13} tone="muted" />
                  <Text class="text-sm text-muted-foreground">
                    {tr(props.locale(), "process.recalledContext")}
                  </Text>
                  <Text class="text-xs text-muted-foreground" style={monoFont()}>
                    {[
                      memories().length > 0
                        ? tr(props.locale(), "process.memoriesUsed", { count: memories().length })
                        : "",
                      ragExcerpts().length > 0
                        ? tr(props.locale(), "process.ragDocsUsed", { count: ragExcerpts().length })
                        : "",
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </Text>
                  <Icon
                    name={contextExpanded() ? "chevron-down" : "chevron-right"}
                    size={11}
                    tone="muted"
                  />
                </View>

                <If when={contextExpanded()}>
                  <View class="mt-1.5 ml-1.5 pl-3.5 border-l border-border/75 flex-col gap-1.5">
                    <Each of={memories()} key={(m) => `mem:${m}`}>
                      {(mem) => (
                        <View class="flex-row items-start gap-1.5">
                          <Text class="text-xs text-muted-foreground">•</Text>
                          <Text class="text-xs text-muted-foreground flex-1">{mem()}</Text>
                        </View>
                      )}
                    </Each>
                    <Each of={ragExcerpts()} key={(ex) => `rag:${ex.source}:${ex.snippet.slice(0, 24)}`}>
                      {(ex) => (
                        <View class="flex-col gap-0.5 py-1 px-2 rounded-lg bg-secondary/60 border border-border/50">
                          <Text class="text-xs font-medium text-foreground/85" style={monoFont()}>
                            {ex().source}
                          </Text>
                          <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 2 }}>
                            {ex().snippet}
                          </Text>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>
              </View>
            </If>
          </View>
        </If>
      </View>
    </If>
  );
}
