import { Clipboard, Image, List, Text, View, colorScheme, openUrl, signal, type ListRef } from "nsh";
import { Input } from "nsh/base";
import type { UiStrings } from "../i18n";
import { parseContentBlocks, parseInlineRuns, type ContentBlock, type InlineRun } from "../markdown";
import { parseStreamingBlocksCached } from "../stream-smooth";
import { syntaxColor, tokenizeCode } from "../syntax";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem, ChatMessage, TurnMetrics } from "../types";
import { Icon } from "./Icon";

export interface StreamingOverlay {
  msgId: string;
  content: string;
  reasoning: string;
}

export interface MessageListProps {
  t: () => UiStrings;
  messages: () => ChatMessage[];
  streamingOverlay?: () => StreamingOverlay | null;
  isGenerating: () => boolean;
  progressDots: () => string;
  expandedThinking: () => Record<string, boolean>;
  onToggleThinkingCard: (msgId: string) => void;
  onSpeak: (text: string) => void;
  onEditAndBranch: (msgId: string, editedContent?: string) => void;
  onRegenerate: (msgId: string) => void;
  onQuickPrompt: (prompt: string) => void;
  onOpenArtifact?: (artifact: ArtifactItem) => void;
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

function formatMetrics(m: TurnMetrics): string {
  const parts: string[] = [];
  if (m.predTps) parts.push(`${m.predTps.toFixed(1)} tok/s`);
  if (m.promptMs !== undefined) parts.push(`prefill ${(m.promptMs / 1000).toFixed(2)}s`);
  if (m.cacheN && m.cacheN > 0) parts.push(`cache ${m.cacheN} tok`);
  if (m.draftN && m.draftN > 0 && m.draftAccepted !== undefined) {
    const pct = Math.round((m.draftAccepted / m.draftN) * 100);
    parts.push(`ngram ${pct}%`);
  }
  parts.push(`${(m.wallMs / 1000).toFixed(2)}s`);
  return parts.join(" · ");
}

export function MessageList(props: MessageListProps) {
  let listRef: ListRef | null = null;
  const showJumpBottom = signal(false);
  const editingMsgId = signal<string | null>(null);
  const editingDraft = signal("");
  const expandedTools = signal<Record<string, boolean>>({});

  const monoFont = () => {
    const fam = getMonoFontFamily();
    return fam ? { fontFamily: fam } : {};
  };

  const TAIL_OPACITIES = [0.86, 0.72, 0.56, 0.40, 0.24];

  const renderFadedText = (text: string, fadeTail: boolean) => {
    if (!fadeTail || text.length === 0) return <Text>{text}</Text>;
    const chars = Array.from(text);
    const tailLen = Math.min(TAIL_OPACITIES.length, chars.length);
    const settled = chars.slice(0, chars.length - tailLen).join("");
    const tailChars = chars.slice(chars.length - tailLen);
    return (
      <Text>
        <If when={settled.length > 0}>
          <Text>{settled}</Text>
        </If>
        <Each of={tailChars}>
          {(ch, idx) => (
            <Text style={{ opacity: TAIL_OPACITIES[idx()] ?? 0.25 }}>{ch()}</Text>
          )}
        </Each>
      </Text>
    );
  };

  const renderInline = (
    runs: InlineRun[],
    baseClass = "text-[14px] leading-[23px] text-foreground",
    fadeTail = false,
  ) => (
    <Text class={baseClass}>
      <Each of={runs}>
        {(run, runIdx) => {
          const r = run();
          const isLastRun = fadeTail && runIdx() === runs.length - 1;
          if (r.type === "bold") {
            return (
              <Text class="font-semibold text-foreground">
                {renderFadedText(r.text, isLastRun)}
              </Text>
            );
          }
          if (r.type === "italic") {
            return (
              <Text class="text-muted-foreground">
                {renderFadedText(r.text, isLastRun)}
              </Text>
            );
          }
          if (r.type === "link") {
            const targetUrl = r.url;
            return (
              <Text
                class="text-accent underline"
                onPress={() => {
                  if (targetUrl && targetUrl !== "https://pending") {
                    void openUrl(targetUrl).catch(() => undefined);
                  }
                }}
              >
                {r.text}
              </Text>
            );
          }
          if (r.type === "code") {
            return (
              <Text class="text-[13px] text-accent" style={monoFont()}>
                {r.text}
              </Text>
            );
          }
          return renderFadedText(r.text, isLastRun);
        }}
      </Each>
    </Text>
  );

  return (
    <View class="flex-1 relative">
      <List
        class="flex-1"
        contentClass="px-6 py-6"
        each={props.messages()}
        keyExtractor={(m) => m.id}
        initialScrollAtEnd
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 80, animated: true }}
        ref={(r) => {
          listRef = r;
        }}
        onScroll={(e) => {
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
          const liveContent = () => liveOverlay()?.content ?? msg().content;
          const liveReasoning = () => liveOverlay()?.reasoning ?? msg().reasoning ?? "";
          const isStreamingThis = () =>
            !isUser() &&
            props.isGenerating() &&
            msgIdx() === props.messages().length - 1;
          const blocks = () =>
            isStreamingThis()
              ? parseStreamingBlocksCached(liveContent())
              : parseCompletedBlocksCached(msg().id, liveContent());
          const showThink = () => Boolean(props.expandedThinking()[msg().id]);
          const isEditing = () => editingMsgId() === msg().id;
          const isDark = () => colorScheme() === "dark";

          return (
            <View class="max-w-[700px] w-full self-center mb-6">
              <View class={isUser() ? "self-end max-w-[82%] flex-col items-end" : "self-start w-full py-1"}>
                <If
                  when={isUser() && isEditing()}
                  else={
                    <View
                      selectable
                      class={isUser() ? "px-4 py-2.5 rounded-[20px] bg-muted" : "w-full"}
                    >
                      {/* Attached Images */}
                      <If when={Boolean(msg().images && msg().images!.length > 0)}>
                        <View class="flex-row flex-wrap gap-2 mb-2.5">
                          <Each of={msg().images ?? []}>
                            {(img) => (
                              <Image
                                src={img().dataUrl}
                                class="w-[132px] h-[96px] rounded-[12px] border border-border"
                              />
                            )}
                          </Each>
                        </View>
                      </If>

                      {/* Quiet Collapsible Thinking Disclosure (R16) */}
                      <If when={!isUser() && Boolean(liveReasoning())}>
                        <View class="mb-3 rounded-[16px] bg-secondary border border-border">
                          <View
                            role="button"
                            class="px-3.5 py-2 flex-row items-center justify-between"
                            onPress={() => props.onToggleThinkingCard(msg().id)}
                          >
                            <View class="flex-row items-center gap-1.5">
                              <Icon name="sparkles" size={13} tone="muted" />
                              <Text class="text-[12px] font-medium text-muted-foreground">
                                Thinking · {liveReasoning().length} chars
                              </Text>
                            </View>
                            <Text class="text-[11px] text-muted-foreground">
                              {showThink() ? props.t().hide : props.t().show}
                            </Text>
                          </View>
                          <If when={showThink()}>
                            <View class="px-3.5 pb-3 border-t border-border">
                              <Text class="text-[12px] leading-[19px] text-muted-foreground mt-2">
                                {liveReasoning()}
                              </Text>
                            </View>
                          </If>
                        </View>
                      </If>

                      {/* Clickable Live Web Source Citation Chips */}
                      <If when={!isUser() && Boolean(msg().sources && msg().sources!.length > 0)}>
                        <View class="mb-2.5 flex-row flex-wrap gap-1.5" selectable={false}>
                          <Each of={msg().sources ?? []}>
                            {(src) => {
                              const host = () => {
                                try {
                                  return new URL(src().url).hostname.replace(/^www\./, "");
                                } catch {
                                  return "web";
                                }
                              };
                              return (
                                <View
                                  role="button"
                                  class="px-2.5 py-1 rounded-[8px] bg-secondary border border-border hover:bg-muted/80 active:scale-[0.97] flex-row items-center gap-1.5 max-w-[240px] transition-all duration-150"
                                  onPress={() => {
                                    if (src().url) void openUrl(src().url).catch(() => undefined);
                                  }}
                                >
                                  <Icon name="plug" size={11} tone="accent" />
                                  <Text
                                    class="text-[11px] font-medium text-foreground flex-1"
                                    style={{ numberOfLines: 1 }}
                                  >
                                    {src().title}
                                  </Text>
                                  <Text class="text-[10px] text-muted-foreground">{host()}</Text>
                                </View>
                              );
                            }}
                          </Each>
                        </View>
                      </If>

                      {/* Collapsible Tool Execution Timeline Cards */}
                      <If when={!isUser() && Boolean(msg().toolCalls && msg().toolCalls!.length > 0)}>
                        <View class="mb-3 flex-col gap-1.5">
                          <Each of={msg().toolCalls ?? []}>
                            {(tc) => {
                              const open = () => Boolean(expandedTools()[tc().id]);
                              return (
                                <View class="rounded-[12px] bg-secondary border border-border overflow-hidden">
                                  <View
                                    role="button"
                                    class="px-3 py-2 flex-row items-center justify-between gap-2 hover:bg-muted/60 transition-colors"
                                    onPress={() =>
                                      expandedTools.update((prev) => ({
                                        ...prev,
                                        [tc().id]: !prev[tc().id],
                                      }))
                                    }
                                  >
                                    <View class="flex-row items-center gap-2 flex-1 min-w-0">
                                      <Icon name="terminal" size={12} tone="accent" />
                                      <Text
                                        class="text-[12px] font-medium text-foreground"
                                        style={monoFont()}
                                      >
                                        {tc().name}
                                      </Text>
                                      <Text
                                        class="text-[11px] text-muted-foreground flex-1"
                                        style={{ numberOfLines: 1 }}
                                      >
                                        {tc().args}
                                      </Text>
                                    </View>
                                    <Text class="text-[11px] text-muted-foreground">
                                      {open() ? props.t().hide : props.t().show}
                                    </Text>
                                  </View>
                                  <If when={open()}>
                                    <View class="px-3 pb-2.5 pt-2 border-t border-border bg-background/60">
                                      <Text
                                        class="text-[11.5px] leading-[18px] text-muted-foreground"
                                        style={monoFont()}
                                      >
                                        {(tc().result ?? "").slice(0, 1200)}
                                      </Text>
                                    </View>
                                  </If>
                                </View>
                              );
                            }}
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
                            {props.t().generatingLabel}
                            {props.progressDots()}
                          </Text>
                        </View>
                      </If>

                      {/* Editorial Prose + GFM Tables + Headings + Lists + Highlighted Code Cards (R16) */}
                      <View class="flex-col gap-3">
                        <Each of={blocks()}>
                          {(block, blockIdx) => {
                            const b = block();
                            const isActiveTailBlock =
                              isStreamingThis() && blockIdx() === blocks().length - 1;
                            if (b.type === "code") {
                              const tokens = tokenizeCode(b.content, b.lang);
                              return (
                                <View class="rounded-[16px] bg-secondary border border-border">
                                  <View class="px-3.5 py-2 border-b border-border flex-row items-center justify-between">
                                    <Text
                                      class="text-[11px] text-muted-foreground"
                                      style={monoFont()}
                                    >
                                      {b.lang || "code"}
                                    </Text>
                                    <View class="flex-row items-center gap-3" selectable={false}>
                                      <If when={Boolean(props.onOpenArtifact)}>
                                        <View
                                          role="button"
                                          class="flex-row items-center gap-1 hover:opacity-80 active:scale-[0.95] transition-all duration-150"
                                          onPress={() =>
                                            props.onOpenArtifact?.({
                                              title: `${b.lang || "snippet"}.${b.lang || "txt"}`,
                                              lang: b.lang || "text",
                                              content: b.content,
                                            })
                                          }
                                        >
                                          <Icon name="book-open" size={12} tone="muted" />
                                          <Text class="text-[11px] text-muted-foreground">
                                            Artifact
                                          </Text>
                                        </View>
                                      </If>
                                      <View
                                        role="button"
                                        class="flex-row items-center gap-1 hover:opacity-80 active:scale-[0.95] transition-all duration-150"
                                        onPress={() => {
                                          void Clipboard.writeText(b.content).then(() =>
                                            props.onCopied(props.t().copied),
                                          );
                                        }}
                                      >
                                        <Icon name="copy" size={12} tone="muted" />
                                        <Text class="text-[11px] text-muted-foreground">
                                          {props.t().copy}
                                        </Text>
                                      </View>
                                    </View>
                                  </View>
                                  <View class="p-3.5">
                                    <Text
                                      class="text-[13px] leading-[20px]"
                                      style={monoFont()}
                                    >
                                      <Each of={tokens}>
                                        {(tok) => (
                                          <Text
                                            style={{
                                              color: syntaxColor(tok().kind, isDark()),
                                            }}
                                          >
                                            {tok().text}
                                          </Text>
                                        )}
                                      </Each>
                                    </Text>
                                  </View>
                                </View>
                              );
                            }
                            if (b.type === "table") {
                              return (
                                <View class="rounded-[16px] bg-card border border-border overflow-hidden">
                                  <View class="flex-row bg-secondary border-b border-border">
                                    <Each of={b.headers}>
                                      {(hdr) => (
                                        <View class="flex-1 px-3 py-2">
                                          <Text class="text-[12px] font-medium text-foreground">
                                            {hdr()}
                                          </Text>
                                        </View>
                                      )}
                                    </Each>
                                  </View>
                                  <Each of={b.rows}>
                                    {(row, rowIdx) => (
                                      <View
                                        class={`flex-row ${
                                          rowIdx() < b.rows.length - 1 ? "border-b border-border" : ""
                                        }`}
                                      >
                                        <Each of={row()}>
                                          {(cell) => (
                                            <View class="flex-1 px-3 py-2">
                                              {renderInline(
                                                parseInlineRuns(cell()),
                                                "text-[13px] leading-[19px] text-foreground",
                                              )}
                                            </View>
                                          )}
                                        </Each>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                              );
                            }
                            if (b.type === "heading") {
                              const hClass =
                                b.level === 1
                                  ? "text-[18px] font-medium text-foreground pt-1"
                                  : b.level === 2
                                    ? "text-[16px] font-medium text-foreground pt-1"
                                    : "text-[14px] font-medium text-foreground";
                              return renderInline(b.runs, hClass);
                            }
                            if (b.type === "quote") {
                              return (
                                <View class="border-l-2 border-border pl-3 py-0.5">
                                  {renderInline(
                                    b.runs,
                                    "text-[13px] leading-[21px] text-muted-foreground",
                                  )}
                                </View>
                              );
                            }
                            if (b.type === "list") {
                              return (
                                <View class="flex-col gap-1.5 pl-1">
                                  <Each of={b.items}>
                                    {(item, idx) => (
                                      <View class="flex-row items-start gap-2">
                                        <Text class="text-[13px] leading-[23px] text-muted-foreground">
                                          {b.ordered ? `${idx() + 1}.` : "•"}
                                        </Text>
                                        <View class="flex-1">{renderInline(item())}</View>
                                      </View>
                                    )}
                                  </Each>
                                </View>
                              );
                            }
                            return renderInline(
                              b.runs ?? parseInlineRuns(b.content),
                              "text-[14px] leading-[23px] text-foreground",
                              isActiveTailBlock,
                            );
                          }}
                        </Each>
                      </View>
                    </View>
                  }
                >
                  {/* Inline Message Editor */}
                  <View class="w-[520px] max-w-full rounded-[16px] bg-card border border-accent p-3 flex-col gap-2">
                    <Input
                      class="min-h-[60px] max-h-[160px] text-[14px] text-foreground bg-transparent border-0"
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

                {/* Quiet Footer Actions (only after content exists & settled) */}
                <If when={!isEditing() && (isUser() || (!isStreamingThis() && Boolean(liveContent())))}>
                  <View
                    class={`flex-row items-center mt-2 gap-3 opacity-60 hover:opacity-100 transition-opacity duration-150 ${
                      isUser() ? "justify-end px-1" : "justify-between"
                    }`}
                  >
                    <View class="flex-row items-center gap-3.5">
                      <View
                        role="button"
                        class="flex-row items-center gap-1 hover:opacity-80 active:scale-[0.95] transition-all duration-150"
                        onPress={() => {
                          void Clipboard.writeText(msg().content).then(() =>
                            props.onCopied(props.t().copied),
                          );
                        }}
                      >
                        <Icon name="copy" size={12} tone="muted" />
                        <Text class="text-[11px] text-muted-foreground">{props.t().copy}</Text>
                      </View>
                      <If
                        when={isUser()}
                        else={
                          <View class="flex-row items-center gap-3.5">
                            <View
                              role="button"
                              class="flex-row items-center gap-1 hover:opacity-80"
                              onPress={() => props.onSpeak(msg().content)}
                            >
                              <Icon name="volume-2" size={12} tone="muted" />
                              <Text class="text-[11px] text-muted-foreground">
                                {props.t().speak}
                              </Text>
                            </View>
                            <View
                              role="button"
                              class="flex-row items-center gap-1 hover:opacity-80"
                              onPress={() => props.onRegenerate(msg().id)}
                            >
                              <Icon name="rotate-ccw" size={12} tone="muted" />
                              <Text class="text-[11px] text-muted-foreground">
                                {props.t().regenerate}
                              </Text>
                            </View>
                          </View>
                        }
                      >
                        <View
                          role="button"
                          class="flex-row items-center gap-1 hover:opacity-80"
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
                    </View>

                    <If when={Boolean(msg().metrics)}>
                      <Text class="text-[11px] text-muted-foreground" style={monoFont()}>
                        {msg().metrics ? formatMetrics(msg().metrics!) : ""}
                      </Text>
                    </If>
                  </View>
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
          class="absolute bottom-4 right-6 w-[32px] h-[32px] rounded-full bg-card border border-border shadow-md items-center justify-center hover:bg-muted active:scale-[0.95] transition-transform"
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
