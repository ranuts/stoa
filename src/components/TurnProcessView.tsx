import { cleanup, effect, Scroll, Text, View, signal } from "nsh";
import { tr, type Locale, type UiStrings } from "../i18n";
import { parseStreamingBlocksCached } from "../stream-smooth";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem, ToolCallRecord, TurnMetrics } from "../types";
import { Icon } from "./Icon";
import { MarkdownBlocks } from "./MarkdownBlocks";
import { ToolActivityTimeline } from "./ToolActivityTimeline";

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

/**
 * Extracts a crisp single-line summary for the collapsed reasoning row:
 * - While streaming: advances to the first line of the latest completed paragraph.
 * - Once settled: shows the first non-empty line.
 */
export function extractReasoningSummary(raw: string, running: boolean): string {
  const text = cleanReasoningText(raw);
  if (!text.trim()) return "";

  const lines = text.split("\n");
  if (!running) {
    for (const line of lines) {
      const cleaned = stripInlineMarkers(line);
      if (cleaned) return cleaned;
    }
    return "";
  }

  let latest = "";
  let atParagraphStart = true;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      atParagraphStart = true;
      continue;
    }
    if (atParagraphStart) {
      // Only promote once the line has a newline after it (completed line)
      const isCompleteLine = i < lines.length - 1;
      const cleaned = stripInlineMarkers(trimmed);
      if (cleaned && (isCompleteLine || !latest)) {
        latest = cleaned;
      }
      atParagraphStart = false;
    }
  }
  return latest;
}

export function formatDurationCompact(ms: number): string {
  const safeMs = Math.max(0, ms);
  if (safeMs < 60_000) {
    return `${(safeMs / 1000).toFixed(1)}s`;
  }
  const mins = Math.floor(safeMs / 60_000);
  const secs = Math.round((safeMs % 60_000) / 1000);
  return secs > 0 ? `${mins}m ${secs}s` : `${mins}m`;
}

export interface TurnProcessViewProps {
  messageId: string;
  reasoning: () => string;
  tools: () => ToolCallRecord[];
  recalledMemories?: () => string[];
  ragExcerpts?: () => Array<{ source: string; snippet: string }>;
  metrics: () => TurnMetrics | undefined;
  interrupted: () => boolean;
  running: () => boolean;
  locale: () => Locale;
  t: () => UiStrings;
  reasoningExpanded: () => boolean;
  onToggleReasoning: () => void;
  onOpenArtifact?: (item: ArtifactItem) => void;
  onCopied: (msg: string) => void;
}

/**
 * Unified, borderless Turn Process disclosure wrapping model reasoning and
 * tool activity above the assistant answer:
 * - While streaming: open inline with a live single-line reasoning preview
 *   and active tool rows.
 * - Once settled: quietly collapses into a hairline-separated summary row
 *   ("Thought for 4.2s · 1 search ›") so the final answer owns the stage.
 */
export function TurnProcessView(props: TurnProcessViewProps) {
  const processOverride = signal<boolean | null>(null);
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
  const memories = () => props.recalledMemories?.() ?? [];
  const ragExcerpts = () => props.ragExcerpts?.() ?? [];
  const hasRecalledContext = () => memories().length > 0 || ragExcerpts().length > 0;
  const hasAny = () => hasReasoning() || hasTools() || hasRecalledContext();
  const isReasoningOnly = () => hasReasoning() && !hasTools() && !hasRecalledContext();

  const processOpen = () => {
    const ov = processOverride();
    if (ov !== null) return ov;
    return props.running();
  };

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
      const dur = formatDurationCompact(m.wallMs);
      parts.push(
        hasReasoning()
          ? tr(loc, "process.thoughtFor", { duration: dur })
          : tr(loc, "process.workedFor", { duration: dur }),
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

  const reasoningSummary = () => extractReasoningSummary(props.reasoning(), props.running());
  const reasoningBlocks = () => {
    const cleaned = cleanReasoningText(props.reasoning());
    if (!cleaned.trim()) return [];
    return parseStreamingBlocksCached(cleaned);
  };

  return (
    <If when={hasAny()}>
      <View class="mb-3.5 flex-col">
        {/* Unified Turn Process header: live pulse while running, collapsible summary when settled */}
        <If
          when={!props.running()}
          else={
            <View class="w-full pb-2 border-b border-border/45 flex-row items-center gap-2">
              <View class="w-1.5 h-1.5 rounded-full bg-accent" />
              <Text class="text-[12.5px] font-medium text-foreground/85" style={monoFont()}>
                {summaryHeaderLabel()}
              </Text>
              <If when={elapsedSec() > 0}>
                <Text class="text-[11.5px] text-muted-foreground/75" style={monoFont()}>
                  {elapsedSec()}s
                </Text>
              </If>
            </View>
          }
        >
          <View
            role="button"
            class="w-full pb-2 border-b border-border/55 flex-row items-center gap-1.5 hover:opacity-85 active:scale-[0.995] transition-opacity"
            onPress={() => {
              if (isReasoningOnly()) {
                const next = !props.reasoningExpanded();
                processOverride.set(next);
                props.onToggleReasoning();
              } else {
                processOverride.set(!processOpen());
              }
            }}
          >
            <Text class="text-[12.5px] text-muted-foreground" style={monoFont()}>
              {summaryHeaderLabel()}
            </Text>
            <Icon
              name={(isReasoningOnly() ? props.reasoningExpanded() : processOpen()) ? "chevron-down" : "chevron-right"}
              size={12}
              tone="muted"
            />
          </View>
        </If>

        {/* Expanded (or live streaming) process body */}
        <If when={isReasoningOnly() ? props.running() || props.reasoningExpanded() : processOpen()}>
          <View class={`flex-col gap-2 ${props.running() ? "" : "pt-2.5 pb-1"}`}>
            {/* Borderless Reasoning Row with live 1-line summary & Markdown body */}
            <If when={hasReasoning()}>
              <View class="flex-col">
                <If when={hasTools() || hasRecalledContext() || props.running()}>
                  <View
                    role="button"
                    class="py-1 px-1.5 -ml-1.5 rounded-[8px] hover:bg-muted/50 flex-row items-center gap-2 transition-colors"
                    onPress={props.onToggleReasoning}
                  >
                    <Icon name="sparkles" size={13} tone="muted" />
                    <Text class="text-[12.5px] text-muted-foreground">
                      {props.running()
                        ? tr(props.locale(), "process.thinking")
                        : tr(props.locale(), "process.thoughtProcess")}
                    </Text>
                    <If when={!props.reasoningExpanded() && Boolean(reasoningSummary())}>
                      <View class="w-1 h-1 rounded-full bg-muted-foreground/40" />
                      <Text
                        class="text-[12px] text-muted-foreground/80 flex-1"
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

                <If when={props.reasoningExpanded()}>
                  <Scroll class="mt-1.5 ml-1.5 max-h-[320px] pl-3.5 border-l border-border/75 opacity-85">
                    <MarkdownBlocks
                      t={props.t}
                      locale={props.locale}
                      blocks={reasoningBlocks}
                      isStreaming={props.running}
                      onOpenArtifact={props.onOpenArtifact}
                      onCopied={props.onCopied}
                    />
                  </Scroll>
                </If>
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
                onNotice={props.onCopied}
              />
            </If>

            {/* Recalled Memories & Local RAG Excerpts Transparency */}
            <If when={hasRecalledContext()}>
              <View class="flex-col">
                <View
                  role="button"
                  class="py-1 px-1.5 -ml-1.5 rounded-[8px] hover:bg-muted/50 flex-row items-center gap-2 transition-colors"
                  onPress={() => contextExpanded.update((v) => !v)}
                >
                  <Icon name="book-open" size={13} tone="muted" />
                  <Text class="text-[12.5px] text-muted-foreground">
                    {tr(props.locale(), "process.recalledContext")}
                  </Text>
                  <Text class="text-[11.5px] text-muted-foreground/75" style={monoFont()}>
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
                          <Text class="text-[11.5px] text-muted-foreground">•</Text>
                          <Text class="text-[12px] text-muted-foreground flex-1">{mem()}</Text>
                        </View>
                      )}
                    </Each>
                    <Each of={ragExcerpts()} key={(ex) => `rag:${ex.source}:${ex.snippet.slice(0, 24)}`}>
                      {(ex) => (
                        <View class="flex-col gap-0.5 py-1 px-2 rounded-lg bg-secondary/60 border border-border/50">
                          <Text class="text-[11px] font-medium text-foreground/85" style={monoFont()}>
                            {ex().source}
                          </Text>
                          <Text class="text-[11.5px] text-muted-foreground" style={{ numberOfLines: 2 }}>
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
