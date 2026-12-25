import { Clipboard, effect, Image, List, Text, View, signal, type ListRef } from "nsh";
import { Input, Link } from "nsh/base";
import { stripLeakedToolCalls } from "../agent-runner";
import { tr, type Locale, type UiStrings } from "../i18n";
import { parseContentBlocks, type ContentBlock } from "../markdown";
import { parseStreamingBlocksCached } from "../stream-smooth";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem, ChatMessage, TurnMetrics } from "../types";
import { Icon } from "./Icon";
import { MarkdownBlocks } from "./MarkdownBlocks";
import { formatDurationCompact, TurnProcessView } from "./TurnProcessView";

export interface StreamingOverlay {
  msgId: string;
  content: string;
  reasoning: string;
}

export interface MessageListProps {
  t: () => UiStrings;
  locale?: () => Locale;
  messages: () => ChatMessage[];
  streamingOverlay?: () => StreamingOverlay | null;
  isGenerating: () => boolean;
  progressDots: () => string;
  expandedThinking: () => Record<string, boolean>;
  onToggleThinkingCard: (msgId: string) => void;
  onEditAndBranch: (msgId: string, editedContent?: string) => void;
  onRegenerate: (msgId: string) => void;
  onSwitchVersion?: (msgId: string, versionIndex: number) => void;
  onQuickPrompt: (prompt: string) => void;
  onOpenArtifact?: (artifact: ArtifactItem) => void;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
  onOpenDeliverables?: () => void;
  forkOriginCount?: () => number | undefined;
  speakingMsgId?: () => string | null;
  onToggleSpeak?: (msgId: string, text: string) => void;
  onCopied: (label: string) => void;
}

const completedBlockCache = new Map<string, ContentBlock[]>();

function parseCompletedBlocksCached(msgId: string, content: string): ContentBlock[] {
  if (!content) return [];
  const key = `${msgId}:${content.length}:${content.slice(-24)}`;
  const hit = completedBlockCache.get(key);
  if (hit) return hit;
  const parsed = parseContentBlocks(content);
  if (completedBlockCache.size > 200) {
    const oldest = completedBlockCache.keys().next().value;
    if (oldest !== undefined) completedBlockCache.delete(oldest);
  }
  completedBlockCache.set(key, parsed);
  return parsed;
}

function formatMetrics(m: TurnMetrics, locale: Locale): string {
  const parts: string[] = [];
  if (m.predTps) parts.push(tr(locale, "metrics.tokPerSec", { rate: m.predTps.toFixed(1) }));
  if (m.promptMs !== undefined) {
    parts.push(tr(locale, "metrics.prefill", { sec: (m.promptMs / 1000).toFixed(2) }));
  }
  if (m.cacheN && m.cacheN > 0) parts.push(tr(locale, "metrics.cache", { n: m.cacheN }));
  if (m.draftN && m.draftN > 0 && m.draftAccepted !== undefined) {
    const pct = Math.round((m.draftAccepted / m.draftN) * 100);
    parts.push(tr(locale, "metrics.ngram", { pct }));
  }
  parts.push(tr(locale, "metrics.wall", { sec: (m.wallMs / 1000).toFixed(2) }));
  return parts.join(" · ");
}

function formatMetricsCompact(m: TurnMetrics, locale: Locale): string {
  const parts: string[] = [];
  if (m.predTps) parts.push(tr(locale, "metrics.tokPerSec", { rate: m.predTps.toFixed(1) }));
  parts.push(formatDurationCompact(m.wallMs));
  return parts.join(" · ");
}

export function MessageList(props: MessageListProps) {
  let listRef: ListRef | null = null;
  const showJumpBottom = signal(false);
  const editingMsgId = signal<string | null>(null);
  const editingDraft = signal("");
  const copiedMsgId = signal<string | null>(null);
  const expandedSources = signal<Record<string, boolean>>({});
  const expandedMetrics = signal<Record<string, boolean>>({});
  const viewportHeight = signal<number>(0);
  let prevMsgCount = 0;

  // Auto-scroll to reveal newly sent user message + generous reply canvas
  effect(() => {
    const count = props.messages().length;
    if (count > prevMsgCount) {
      setTimeout(() => {
        listRef?.scrollToEnd({ animated: true });
      }, 25);
    }
    prevMsgCount = count;
  });

  const triggerMsgCopy = (id: string, text: string) => {
    void Clipboard.writeText(text).then(() => {
      copiedMsgId.set(id);
      setTimeout(() => {
        if (copiedMsgId() === id) copiedMsgId.set(null);
      }, 1600);
    });
  };

  const currentLocale = (): Locale => props.locale?.() ?? "en";

  const monoFont = () => {
    const fam = getMonoFontFamily();
    return fam ? { fontFamily: fam } : {};
  };

  return (
    <View class="flex-1 relative">
      <List
        class="flex-1"
        contentClass="px-6 py-6"
        each={props.messages()}
        keyExtractor={(m) => m.id}
        initialScrollAtEnd
        maintainVisibleContentPosition={
          props.isGenerating()
            ? { autoscrollToBottomThreshold: 80, animated: false }
            : undefined
        }
        ref={(r) => {
          listRef = r;
        }}
        onLayout={(e) => {
          if (e.bounds?.size?.height) viewportHeight.set(e.bounds.size.height);
        }}
        onScroll={(e) => {
          if (e.size?.height) viewportHeight.set(e.size.height);
          const distFromBottom =
            (e.contentSize?.height ?? 0) - ((e.offset?.y ?? 0) + (e.size?.height ?? 0));
          showJumpBottom.set(distFromBottom > 140);
        }}
      >
        {(msg, msgIdx) => {
          const isUser = () => msg().role === "user";
          const liveOverlay = () => {
            const ov = props.streamingOverlay?.();
            return ov && ov.msgId === msg().id ? ov : null;
          };
          const liveContent = () => {
            const raw = liveOverlay()?.content ?? msg().content;
            return isUser() ? raw : stripLeakedToolCalls(raw);
          };
          const liveReasoning = () => liveOverlay()?.reasoning ?? msg().reasoning ?? "";
          const isLastMessage = () => msgIdx() === props.messages().length - 1;
          const isStreamingThis = () =>
            !isUser() && props.isGenerating() && isLastMessage();
          const blocks = () =>
            isStreamingThis()
              ? parseStreamingBlocksCached(liveContent())
              : parseCompletedBlocksCached(msg().id, liveContent());
          const showThink = () => Boolean(props.expandedThinking()[msg().id]);
          const isEditing = () => editingMsgId() === msg().id;
          // Push newly sent turn cleanly into view with ample reading canvas below,
          // matching ChatGPT / Claude / DeepSeek conversation spacing.
          const needsViewportSpace = () =>
            !isUser() && isLastMessage() && props.messages().length >= 3;

          const dynamicMinHeight = () => {
            const vh = viewportHeight();
            if (vh <= 0) return 200;
            return Math.max(120, Math.min(Math.round(vh * 0.52), Math.max(120, vh - 180)));
          };

          return (
            <View
              class={`group max-w-2xl w-full self-center ${needsViewportSpace() ? "mb-4" : "mb-7"}`}
              style={needsViewportSpace() ? { minHeight: dynamicMinHeight() } : undefined}
            >
              {/* Inherited History Divider for branched sessions (dsh pattern) */}
              <If
                when={
                  Boolean(props.forkOriginCount?.()) &&
                  msgIdx() === props.forkOriginCount?.()
                }
              >
                <View class="flex-row items-center gap-2.5 my-4 px-1">
                  <View class="flex-1 h-px bg-border/80" />
                  <View class="flex-row items-center gap-1.5">
                    <Icon name="git-branch" size={11} tone="muted" />
                    <Text class="text-xs text-muted-foreground">
                      {tr(currentLocale(), "chatExtra.inheritedHistory")}
                    </Text>
                  </View>
                  <View class="flex-1 h-px bg-border/80" />
                </View>
              </If>
              <View class={isUser() ? "self-end max-w-[80%] flex-col items-end" : "self-start w-full py-1"}>
                <If
                  when={isUser() && isEditing()}
                  else={
                    <View
                      selectable
                      class={
                        isUser()
                          ? "px-4 py-2.5 rounded-2xl bg-secondary border border-border/50"
                          : "w-full"
                      }
                    >
                      {/* Attached Images */}
                      <If when={Boolean(msg().images && msg().images!.length > 0)}>
                        <View class="flex-row flex-wrap gap-2 mb-2.5">
                          <Each of={msg().images ?? []}>
                            {(img) => (
                              <Image
                                src={img().dataUrl}
                                class="w-32 h-24 rounded-xl border border-border"
                              />
                            )}
                          </Each>
                        </View>
                      </If>

                      {/* Unified Turn Process: Borderless Reasoning + Tool Steps */}
                      <If when={!isUser()}>
                        <TurnProcessView
                          messageId={msg().id}
                          reasoning={liveReasoning}
                          tools={() => msg().toolCalls ?? []}
                          metrics={() => msg().metrics}
                          interrupted={() => Boolean(msg().interrupted)}
                          running={isStreamingThis}
                          locale={currentLocale}
                          t={props.t}
                          reasoningExpanded={showThink}
                          onToggleReasoning={() => props.onToggleThinkingCard(msg().id)}
                          onOpenArtifact={props.onOpenArtifact}
                          onCopied={props.onCopied}
                        />
                      </If>

                      {/* Live Agent Task Plan Checklist */}
                      <If when={!isUser() && Boolean(msg().plan && msg().plan!.length > 0)}>
                        <View class="mb-3 rounded-[14px] bg-secondary border border-border px-3.5 py-2.5 flex-col gap-1.5">
                          <View class="flex-row items-center justify-between">
                            <Text class="text-[11.5px] font-medium text-foreground">
                              {tr(currentLocale(), "tools.taskPlan")}
                            </Text>
                            <Text class="text-[11px] text-muted-foreground" style={monoFont()}>
                              {(msg().plan ?? []).filter((s) => s.status === "done").length} /{" "}
                              {(msg().plan ?? []).length}
                            </Text>
                          </View>
                          <Each of={msg().plan ?? []}>
                            {(step) => (
                              <View class="flex-row items-center gap-2">
                                <Text
                                  class={`text-[11.5px] ${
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
                                  class={`text-[12px] flex-1 ${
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

                      {/* Interrupted empty reply recovery button */}
                      <If
                        when={
                          !isUser() &&
                          !props.isGenerating() &&
                          !liveContent() &&
                          !liveReasoning()
                        }
                      >
                        <View
                          role="button"
                          class="self-start px-3 py-1.5 rounded-[10px] bg-secondary border border-border hover:bg-muted/80 active:scale-[0.97] flex-row items-center gap-1.5 transition-all duration-150"
                          onPress={() => props.onRegenerate(msg().id)}
                        >
                          <Icon name="rotate-ccw" size={13} tone="muted" />
                          <Text class="text-[12px] text-muted-foreground">
                            {props.t().regenerate}
                          </Text>
                        </View>
                      </If>

                      {/* Waiting for TTFT / Prefill indicator */}
                      <If
                        when={
                          !isUser() &&
                          props.isGenerating() &&
                          !liveContent() &&
                          !liveReasoning()
                        }
                      >
                        <View class="flex-row items-center gap-2 py-1">
                          <Icon name="sparkles" size={14} tone="muted" />
                          <Text class="text-[13px] text-muted-foreground">
                            {(msg().toolCalls?.length ?? 0) > 0
                              ? tr(currentLocale(), "tools.synthesizing")
                              : `${props.t().generatingLabel}${props.progressDots()}`}
                          </Text>
                        </View>
                      </If>

                      <MarkdownBlocks
                        t={props.t}
                        locale={currentLocale}
                        blocks={blocks}
                        isStreaming={isStreamingThis}
                        onOpenArtifact={props.onOpenArtifact}
                        onOpenWorkspaceFile={props.onOpenWorkspaceFile}
                        onCopied={props.onCopied}
                      />

                      {/* Inline Published Artifact Cards (token rounded-2xl card + rounded-lg icon tile) */}
                      <If when={!isUser() && Boolean(msg().artifacts && msg().artifacts!.length > 0)}>
                        <View class="mt-2.5 flex-col gap-2">
                          <Each of={msg().artifacts ?? []}>
                            {(art) => (
                              <View
                                role="button"
                                class="rounded-2xl bg-card border border-border/80 p-3 hover:bg-secondary/60 flex-row items-center justify-between gap-3 transition-colors"
                                onPress={() => props.onOpenArtifact?.(art())}
                              >
                                <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                                  <View class="w-9 h-9 rounded-lg bg-secondary border border-border/80 items-center justify-center">
                                    <Icon name="sparkles" size={15} tone="accent" />
                                  </View>
                                  <View class="flex-1 min-w-0">
                                    <Text
                                      class="text-sm font-medium text-foreground"
                                      style={{ numberOfLines: 1 }}
                                    >
                                      {art().title}
                                    </Text>
                                    <Text class="text-xs text-muted-foreground">
                                      {art().lang.toUpperCase()}
                                      {art().version ? ` · v${art().version}` : ""}
                                      {" · "}
                                      {tr(currentLocale(), "chatExtra.artifactPreviewHint")}
                                    </Text>
                                  </View>
                                </View>
                                <Icon name="chevron-right" size={14} tone="muted" />
                              </View>
                            )}
                          </Each>
                        </View>
                      </If>

                      {/* Deliverables pill: 1-click jump to Changes tab */}
                      <If when={!isUser() && Boolean(msg().deliverables && msg().deliverables!.length > 0)}>
                        <View class="mt-2 flex-row flex-wrap items-center gap-1.5">
                          <View
                            role="button"
                            class="px-2.5 py-1 rounded-lg bg-secondary border border-border/80 hover:bg-muted flex-row items-center gap-1.5"
                            onPress={() => props.onOpenDeliverables?.()}
                          >
                            <Icon name="pen-line" size={11} tone="accent" />
                            <Text class="text-xs font-medium text-foreground">
                              {tr(currentLocale(), "chatExtra.deliverablesChanged", {
                                count: msg().deliverables!.length,
                              })}
                            </Text>
                          </View>
                        </View>
                      </If>

                      {/* Subtle Stopped marker for user-aborted partial replies */}
                      <If when={!isUser() && !isStreamingThis() && Boolean(msg().interrupted) && Boolean(liveContent())}>
                        <View class="mt-1.5 self-start px-2 py-0.5 rounded-md bg-secondary/80">
                          <Text class="text-[11px] text-muted-foreground">
                            {tr(currentLocale(), "process.stopped")}
                          </Text>
                        </View>
                      </If>

                      {/* 1-click Continue banner if reply hit max_tokens */}
                      <If when={!isUser() && !isStreamingThis() && Boolean(msg().truncated)}>
                        <View class="mt-2 self-start px-2.5 py-1 rounded-lg bg-secondary/80 border border-border/70 flex-row items-center gap-2">
                          <Text class="text-[11.5px] text-muted-foreground">
                            {tr(currentLocale(), "process.truncatedHint")}
                          </Text>
                          <View
                            role="button"
                            class="px-2 py-0.5 rounded-md bg-primary active:scale-[0.96]"
                            onPress={() =>
                              props.onQuickPrompt(tr(currentLocale(), "chatExtra.continuePrompt"))
                            }
                          >
                            <Text class="text-[11px] font-medium text-primary-foreground">
                              {tr(currentLocale(), "process.continueReply")}
                            </Text>
                          </View>
                        </View>
                      </If>
                    </View>
                  }
                >
                  {/* Inline Message Editor */}
                  <View class="w-[520px] max-w-full rounded-2xl bg-card border border-accent p-3 flex-col gap-2">
                    <Input
                      class="min-h-16 max-h-40 text-sm text-foreground bg-transparent border-0"
                      multiline
                      value={editingDraft()}
                      onChange={(e) => editingDraft.set(e.value)}
                    />
                    <View class="flex-row justify-end gap-2">
                      <View
                        role="button"
                        class="px-3 py-1.5 rounded-[10px] bg-secondary border border-border"
                        onPress={() => editingMsgId.set(null)}
                      >
                        <Text class="text-[12px] text-foreground">{props.t().cancel}</Text>
                      </View>
                      <View
                        role="button"
                        class="px-3 py-1.5 rounded-[10px] bg-primary"
                        onPress={() => {
                          const next = editingDraft().trim();
                          editingMsgId.set(null);
                          if (next) props.onEditAndBranch(msg().id, next);
                        }}
                      >
                        <Text class="text-[12px] font-medium text-primary-foreground">
                          {props.t().saveAndBranch}
                        </Text>
                      </View>
                    </View>
                  </View>
                </If>

                {/* Quiet Footer Actions: always visible on latest reply, hover-reveal on history */}
                <If when={!isEditing() && (isUser() || (!isStreamingThis() && Boolean(liveContent())))}>
                  <View
                    class={`flex-row items-center mt-2 gap-3 transition-opacity duration-150 ${
                      isUser() ? "justify-end px-1" : "justify-between"
                    } ${
                      isLastMessage() ||
                      Boolean(expandedSources()[msg().id]) ||
                      Boolean(expandedMetrics()[msg().id]) ||
                      copiedMsgId() === msg().id ||
                      props.speakingMsgId?.() === msg().id
                        ? "opacity-100"
                        : "opacity-0 group-hover:opacity-100"
                    }`}
                  >
                    <View class="flex-row items-center gap-1.5">
                      <View
                        role="button"
                        class={`px-1.5 py-0.5 rounded-[6px] flex-row items-center gap-1 active:scale-[0.94] transition-all duration-150 ${
                          copiedMsgId() === msg().id
                            ? "opacity-100 bg-primary/10"
                            : "opacity-70 hover:opacity-100 hover:bg-muted/70"
                        }`}
                        onPress={() => triggerMsgCopy(msg().id, msg().content)}
                      >
                        <If
                          when={copiedMsgId() === msg().id}
                          else={<Icon name="copy" size={12} tone="muted" />}
                        >
                          <Text class="text-[11px] font-semibold text-accent">✓</Text>
                        </If>
                        <Text
                          class={`text-[11px] transition-colors ${
                            copiedMsgId() === msg().id
                              ? "text-accent font-medium"
                              : "text-muted-foreground"
                          }`}
                        >
                          {copiedMsgId() === msg().id ? props.t().copied : props.t().copy}
                        </Text>
                      </View>
                      <If
                        when={isUser()}
                        else={
                          <View
                            role="button"
                            class="px-1.5 py-0.5 rounded-[6px] flex-row items-center gap-1 opacity-70 hover:opacity-100 hover:bg-muted/70 active:scale-[0.96] transition-all duration-150"
                            onPress={() => props.onRegenerate(msg().id)}
                          >
                            <Icon name="rotate-ccw" size={12} tone="muted" />
                            <Text class="text-[11px] text-muted-foreground">
                              {props.t().regenerate}
                            </Text>
                          </View>
                        }
                      >
                        <View
                          role="button"
                          class="px-1.5 py-0.5 rounded-[6px] flex-row items-center gap-1 opacity-70 hover:opacity-100 hover:bg-muted/70 active:scale-[0.96] transition-all duration-150"
                          onPress={() => {
                            editingMsgId.set(msg().id);
                            editingDraft.set(msg().content);
                          }}
                        >
                          <Icon name="git-branch" size={12} tone="muted" />
                          <Text class="text-[11px] text-muted-foreground">
                            {props.t().editBranch}
                          </Text>
                        </View>
                      </If>

                      {/* Multilingual Read-Aloud (TTS) button for assistant replies */}
                      <If when={!isUser() && Boolean(props.onToggleSpeak)}>
                        <View
                          role="button"
                          class={`px-1.5 py-0.5 rounded-md flex-row items-center gap-1 active:scale-95 transition-all duration-150 ${
                            props.speakingMsgId?.() === msg().id
                              ? "opacity-100 bg-accent/10 border border-accent/25"
                              : "opacity-70 hover:opacity-100 hover:bg-muted/70"
                          }`}
                          onPress={() => props.onToggleSpeak?.(msg().id, liveContent())}
                        >
                          <If when={props.speakingMsgId?.() === msg().id}>
                            <View class="w-1.5 h-1.5 rounded-full bg-accent" />
                          </If>
                          <Text
                            class={`text-xs ${
                              props.speakingMsgId?.() === msg().id
                                ? "text-accent font-medium"
                                : "text-muted-foreground"
                            }`}
                          >
                            {tr(
                              currentLocale(),
                              props.speakingMsgId?.() === msg().id
                                ? "voice.stopSpeaking"
                                : "voice.speak",
                            )}
                          </Text>
                        </View>
                      </If>

                      {/* Quiet Footer Sources Disclosure Pill (ChatGPT / DeepSeek style) */}
                      <If when={!isUser() && Boolean(msg().sources && msg().sources!.length > 0)}>
                        <View
                          role="button"
                          class={`px-2 py-0.5 rounded-full border flex-row items-center gap-1.5 active:scale-[0.96] transition-all duration-150 ${
                            expandedSources()[msg().id]
                              ? "bg-muted border-border text-foreground"
                              : "bg-secondary/70 border-border/70 hover:bg-muted/80"
                          }`}
                          onPress={() =>
                            expandedSources.update((prev) => ({
                              ...prev,
                              [msg().id]: !prev[msg().id],
                            }))
                          }
                        >
                          <Icon name="book-open" size={11} tone="muted" />
                          <Text class="text-[11px] font-medium text-muted-foreground">
                            {tr(currentLocale(), "tools.sourcesCount", {
                              count: msg().sources?.length ?? 0,
                            })}
                          </Text>
                          <Icon
                            name={expandedSources()[msg().id] ? "chevron-down" : "chevron-right"}
                            size={11}
                            tone="muted"
                          />
                        </View>
                      </If>

                      {/* Inline Version Switcher (< 1 / 2 >) when regenerated */}
                      <If when={!isUser() && (msg().versions?.length ?? 0) > 1}>
                        <View class="flex-row items-center gap-1 ml-1 px-1.5 py-0.5 rounded-[6px] bg-secondary border border-border">
                          <View
                            role="button"
                            accessibilityLabel="Previous version"
                            class="px-1 hover:opacity-80"
                            onPress={() => {
                              const total = msg().versions?.length ?? 1;
                              const cur = msg().activeVersionIndex ?? total - 1;
                              props.onSwitchVersion?.(msg().id, (cur - 1 + total) % total);
                            }}
                          >
                            <Icon name="chevron-left" size={12} tone="muted" />
                          </View>
                          <Text
                            class="text-[10.5px] text-muted-foreground min-w-[34px] text-center"
                            style={monoFont()}
                          >
                            {(msg().activeVersionIndex ?? (msg().versions?.length ?? 1) - 1) + 1} /{" "}
                            {msg().versions?.length ?? 1}
                          </Text>
                          <View
                            role="button"
                            accessibilityLabel="Next version"
                            class="px-1 hover:opacity-80"
                            onPress={() => {
                              const total = msg().versions?.length ?? 1;
                              const cur = msg().activeVersionIndex ?? total - 1;
                              props.onSwitchVersion?.(msg().id, (cur + 1) % total);
                            }}
                          >
                            <Icon name="chevron-right" size={12} tone="muted" />
                          </View>
                        </View>
                      </If>
                    </View>

                    <If when={Boolean(msg().metrics) || Boolean(msg().modelName)}>
                      <View
                        role="button"
                        class="px-1.5 py-0.5 rounded-md hover:bg-muted/60 flex-row items-center gap-1 transition-colors"
                        onPress={() => {
                          if (!msg().metrics) return;
                          expandedMetrics.update((prev) => ({
                            ...prev,
                            [msg().id]: !prev[msg().id],
                          }));
                        }}
                      >
                        <Text class="text-xs text-muted-foreground/60" style={monoFont()}>
                          {[
                            msg().modelName ?? "",
                            msg().metrics
                              ? formatMetricsCompact(msg().metrics!, currentLocale())
                              : "",
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </Text>
                        <If when={Boolean(msg().metrics)}>
                          <Icon
                            name={expandedMetrics()[msg().id] ? "chevron-down" : "chevron-right"}
                            size={10}
                            tone="muted"
                          />
                        </If>
                      </View>
                    </If>
                  </View>

                  {/* Expanded Telemetry Detail Strip (shown cleanly on its own quiet row when clicked) */}
                  <If when={!isUser() && Boolean(msg().metrics) && Boolean(expandedMetrics()[msg().id])}>
                    <View class="mt-1.5 px-2.5 py-1.5 rounded-lg bg-secondary/60 border border-border/60">
                      <Text class="text-xs text-muted-foreground" style={monoFont()}>
                        {formatMetrics(msg().metrics!, currentLocale())}
                      </Text>
                    </View>
                  </If>

                  {/* Expandable Numbered Reference List below Message Footer (no overlapping hover popover) */}
                  <If
                    when={
                      !isUser() &&
                      Boolean(expandedSources()[msg().id]) &&
                      Boolean(msg().sources && msg().sources!.length > 0)
                    }
                  >
                    <View class="mt-2.5 mb-1 rounded-xl bg-secondary/70 border border-border/70 p-2 flex-col gap-0.5">
                      <Each of={msg().sources ?? []}>
                        {(src, idx) => {
                          const host = () => {
                            try {
                              return new URL(src().url).hostname.replace(/^www\./, "");
                            } catch {
                              return "web";
                            }
                          };
                          return (
                            <Link
                              href={src().url || null}
                              class="px-2.5 py-1.5 rounded-lg hover:bg-card flex-row items-center justify-between gap-3 transition-colors"
                            >
                              <View class="flex-row items-center gap-2 flex-1 min-w-0">
                                <Text
                                  class="text-[10.5px] font-medium text-muted-foreground w-4"
                                  style={monoFont()}
                                >
                                  {idx() + 1}.
                                </Text>
                                <Text
                                  class="text-[12px] text-foreground flex-1"
                                  style={{ numberOfLines: 1 }}
                                >
                                  {src().title}
                                </Text>
                              </View>
                              <Text class="text-[11px] text-muted-foreground">{host()} ↗</Text>
                            </Link>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </If>
              </View>
            </View>
          );
        }}
      </List>

      {/* Floating Jump-to-Bottom Button */}
      <If when={showJumpBottom()}>
        <View
          role="button"
          accessibilityLabel="Scroll to latest message"
          class="absolute bottom-4 right-6 w-8 h-8 rounded-full bg-card border border-border shadow-md items-center justify-center hover:bg-muted active:scale-[0.95] transition-transform"
          onPress={() => {
            listRef?.scrollToEnd({ animated: true });
            showJumpBottom.set(false);
          }}
        >
          <Icon name="chevron-down" size={15} tone="foreground" />
        </View>
      </If>
    </View>
  );
}
