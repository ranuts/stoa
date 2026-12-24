import { Clipboard, Image, List, Text, View, openUrl, signal, type ListRef } from "nsh";
import { Input } from "nsh/base";
import { hasUndoableBackup, undoFileWrite } from "../hitl";
import { tr, type Locale, type UiStrings } from "../i18n";
import { parseContentBlocks, type ContentBlock } from "../markdown";
import { parseStreamingBlocksCached } from "../stream-smooth";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem, ChatMessage, ToolCallRecord, TurnMetrics } from "../types";
import { Icon, type IconName } from "./Icon";
import { MarkdownBlocks } from "./MarkdownBlocks";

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

function describeToolCall(
  tc: ToolCallRecord,
  locale: Locale,
): { icon: IconName; verb: string; summary: string } {
  const zh = locale === "zh";
  let parsed: Record<string, unknown> = {};
  try {
    const raw = JSON.parse(tc.args || "{}");
    if (raw && typeof raw === "object") parsed = raw as Record<string, unknown>;
  } catch {
    // non-JSON fallback
  }
  const str = (k: string) => (typeof parsed[k] === "string" ? String(parsed[k]).trim() : "");
  const shortPath = (p: string) => {
    const parts = p.split(/[/\\]/).filter(Boolean);
    return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : p;
  };

  switch (tc.name) {
    case "web_search":
      return { icon: "search", verb: zh ? "搜索网页" : "Search web", summary: str("query") };
    case "fetch_url":
      return {
        icon: "book-open",
        verb: zh ? "读取网页" : "Read page",
        summary: str("url").replace(/^https?:\/\//i, ""),
      };
    case "read_text_file":
      return { icon: "book-open", verb: zh ? "读取文件" : "Read file", summary: shortPath(str("path")) };
    case "write_text_file":
      return { icon: "pen-line", verb: zh ? "写入文件" : "Write file", summary: shortPath(str("path")) };
    case "edit_file":
      return { icon: "pen-line", verb: zh ? "编辑文件" : "Edit file", summary: shortPath(str("path")) };
    case "list_directory":
      return { icon: "folder", verb: zh ? "浏览目录" : "List folder", summary: shortPath(str("path") || ".") };
    case "run_shell":
      return { icon: "terminal", verb: zh ? "运行命令" : "Run shell", summary: str("command") };
    case "calculate":
      return { icon: "sparkles", verb: zh ? "计算" : "Calculate", summary: str("expression") };
    case "get_system_info":
      return { icon: "cpu", verb: zh ? "获取系统信息" : "System info", summary: "" };
    case "read_clipboard":
      return { icon: "copy", verb: zh ? "读取剪贴板" : "Read clipboard", summary: "" };
    case "read_chrome_tab":
      return { icon: "book-open", verb: zh ? "读取当前标签页" : "Read Chrome tab", summary: "" };
    case "open_app_or_url":
      return { icon: "plug", verb: zh ? "打开应用或链接" : "Open target", summary: str("target") };
    case "update_plan":
      return { icon: "sliders", verb: zh ? "更新执行计划" : "Update plan", summary: "" };
    default: {
      const cleanName = tc.name.replace(/^(?:chrome|mcp)__/, "").replace(/_/g, " ");
      const firstVal = Object.values(parsed).find((v) => typeof v === "string" && v.trim());
      return {
        icon: tc.name.startsWith("chrome__") || tc.name.startsWith("mcp__") ? "plug" : "terminal",
        verb: cleanName,
        summary: typeof firstVal === "string" ? firstVal.trim() : "",
      };
    }
  }
}

function summarizeToolGroup(tools: ToolCallRecord[], locale: Locale, running: boolean): string {
  const zh = locale === "zh";
  const count = tools.length;
  const allWeb = tools.every((t) => t.name === "web_search" || t.name === "fetch_url");
  if (running) {
    if (allWeb) return zh ? `正在联网检索（${count} 步）…` : `Searching the web (${count})…`;
    return zh ? `正在执行操作（${count} 步）…` : `Running tools (${count})…`;
  }
  if (allWeb) {
    return zh
      ? `已搜索网页 · ${count} 次检索`
      : `Searched the web · ${count} ${count === 1 ? "query" : "queries"}`;
  }
  return zh
    ? `已完成 ${count} 项操作`
    : `Completed ${count} ${count === 1 ? "step" : "steps"}`;
}

export function MessageList(props: MessageListProps) {
  let listRef: ListRef | null = null;
  const showJumpBottom = signal(false);
  const editingMsgId = signal<string | null>(null);
  const editingDraft = signal("");
  const expandedToolGroups = signal<Record<string, boolean>>({});
  const expandedTools = signal<Record<string, boolean>>({});
  const undoneTools = signal<Record<string, boolean>>({});
  const copiedMsgId = signal<string | null>(null);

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

          return (
            <View class="max-w-[680px] w-full self-center mb-7">
              <View class={isUser() ? "self-end max-w-[80%] flex-col items-end" : "self-start w-full py-1"}>
                <If
                  when={isUser() && isEditing()}
                  else={
                    <View
                      selectable
                      class={isUser() ? "px-4 py-2.5 rounded-[22px] bg-muted/75" : "w-full"}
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
                                {tr(currentLocale(), "metrics.thinkingChars", {
                                  count: liveReasoning().length,
                                })}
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

                      {/* Live Agent Task Plan Checklist */}
                      <If when={!isUser() && Boolean(msg().plan && msg().plan!.length > 0)}>
                        <View class="mb-3 rounded-[14px] bg-secondary border border-border px-3.5 py-2.5 flex-col gap-1.5">
                          <View class="flex-row items-center justify-between">
                            <Text class="text-[11.5px] font-medium text-foreground">
                              {currentLocale() === "zh" ? "任务进度" : "Task Plan"}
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

                      {/* Grouped Collapsible Activity Timeline (expanded while running, quiet collapsed summary once done) */}
                      <If when={!isUser() && Boolean(msg().toolCalls && msg().toolCalls!.length > 0)}>
                        {(() => {
                          const groupOpen = () => {
                            const override = expandedToolGroups()[msg().id];
                            if (override !== undefined) return override;
                            return isStreamingThis();
                          };
                          return (
                            <View class="mb-3 flex-col">
                              <View
                                role="button"
                                class="self-start px-2.5 py-1 rounded-[8px] hover:bg-muted/60 active:scale-[0.98] flex-row items-center gap-2 transition-all duration-150"
                                onPress={() =>
                                  expandedToolGroups.update((prev) => ({
                                    ...prev,
                                    [msg().id]: !groupOpen(),
                                  }))
                                }
                              >
                                <View
                                  class="w-1.5 h-1.5 rounded-full"
                                  style={{
                                    backgroundColor: isStreamingThis() ? "#28a948" : "#8a8a94",
                                  }}
                                />
                                <Text class="text-[12px] font-medium text-muted-foreground">
                                  {summarizeToolGroup(
                                    msg().toolCalls ?? [],
                                    currentLocale(),
                                    isStreamingThis(),
                                  )}
                                </Text>
                                <Icon
                                  name={groupOpen() ? "chevron-down" : "chevron-right"}
                                  size={12}
                                  tone="muted"
                                />
                              </View>

                              <If when={groupOpen()}>
                                <View class="mt-1.5 ml-2 pl-3 border-l border-border/80 flex-col gap-1">
                                  <Each of={msg().toolCalls ?? []}>
                                    {(tc) => {
                                      const open = () => Boolean(expandedTools()[tc().id]);
                                      const desc = () => describeToolCall(tc(), currentLocale());
                                      return (
                                        <View class="flex-col">
                                          <View
                                            role="button"
                                            class="px-2 py-1 rounded-[7px] hover:bg-muted/50 flex-row items-center justify-between gap-2 transition-colors"
                                            onPress={() =>
                                              expandedTools.update((prev) => ({
                                                ...prev,
                                                [tc().id]: !prev[tc().id],
                                              }))
                                            }
                                          >
                                            <View class="flex-row items-center gap-2 flex-1 min-w-0">
                                              <Icon name={desc().icon} size={12} tone="muted" />
                                              <Text class="text-[12px] font-medium text-foreground">
                                                {desc().verb}
                                              </Text>
                                              <If when={Boolean(desc().summary)}>
                                                <Text
                                                  class="text-[12px] text-muted-foreground flex-1"
                                                  style={{ numberOfLines: 1 }}
                                                >
                                                  {desc().summary}
                                                </Text>
                                              </If>
                                            </View>
                                            <View class="flex-row items-center gap-1.5">
                                              <If
                                                when={
                                                  (tc().name === "write_text_file" ||
                                                    tc().name === "edit_file") &&
                                                  hasUndoableBackup(tc().id) &&
                                                  !undoneTools()[tc().id]
                                                }
                                              >
                                                <View
                                                  role="button"
                                                  accessibilityLabel="Undo file write"
                                                  class="px-2 py-0.5 rounded-[6px] bg-card border border-border hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
                                                  onPress={() => {
                                                    void undoFileWrite(tc().id).then((res) => {
                                                      if (res.ok) {
                                                        undoneTools.update((prev) => ({
                                                          ...prev,
                                                          [tc().id]: true,
                                                        }));
                                                      }
                                                      props.onCopied(res.message);
                                                    });
                                                  }}
                                                >
                                                  <Text class="text-[10.5px] font-medium text-foreground">
                                                    {tr(currentLocale(), "common.undo")}
                                                  </Text>
                                                </View>
                                              </If>
                                              <Icon
                                                name={open() ? "chevron-down" : "chevron-right"}
                                                size={11}
                                                tone="muted"
                                              />
                                            </View>
                                          </View>
                                          <If when={open()}>
                                            <View class="mx-2 mb-1.5 mt-0.5 px-2.5 py-2 rounded-[8px] bg-secondary/70 border border-border/70">
                                              <Text
                                                class="text-[11px] leading-[17px] text-muted-foreground"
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
                            </View>
                          );
                        })()}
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

                      <MarkdownBlocks
                        t={props.t}
                        blocks={blocks}
                        isStreaming={isStreamingThis}
                        onOpenArtifact={props.onOpenArtifact}
                        onCopied={props.onCopied}
                      />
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

                {/* Quiet Footer Actions (per-button hover only; metrics stay calm) */}
                <If when={!isEditing() && (isUser() || (!isStreamingThis() && Boolean(liveContent())))}>
                  <View
                    class={`flex-row items-center mt-2 gap-3 ${
                      isUser() ? "justify-end px-1" : "justify-between"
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

                    <If when={Boolean(msg().metrics)}>
                      <Text class="text-[11px] text-muted-foreground/75" style={monoFont()}>
                        {msg().metrics ? formatMetrics(msg().metrics!, currentLocale()) : ""}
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
          accessibilityLabel="Scroll to latest message"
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
