import { wholeRequest } from "../harness/rag";
import { cleanup, Clipboard, computed, effect, Image, keymap, List, type ListRef, screenReaderEnabled, signal, Text, untracked, View, windowSize } from "nsh";
import { Input, Tooltip } from "nsh/base";
import { Share } from "nsh-extra";
import { stripLeakedToolCalls } from "../harness/agent-runner";
import { tr, type Locale, type UiStrings } from "../i18n";
import { parseContentBlocks, type ContentBlock } from "../markdown";
import { friendlyModelName } from "../inference/model-names";
import { isMobilePlatform } from "../platform";
import type { ProcessView } from "../storage";
import { parseStreamingBlocksCached } from "../stream-smooth";
import { getMonoFontFamily } from "../theme";
import type { ArtifactItem, ChatMessage, TurnMetrics } from "../types";
import { ConnectionNote } from "./ConnectionNote";
import { Icon } from "./Icon";
import { GLASS_MOBILE_BAR_IOS, GLASS_PILL_STYLE, glassMobilePillClass } from "./ui/glass";
import { openActionMenu, type ActionMenuItem } from "./ui/ActionMenu";
import { MarkdownBlocks } from "./MarkdownBlocks";
import type { NewestResult } from "../controllers/newest-result";
import { ResultCard } from "./task/ResultCard";
import { ResultHeader } from "./task/ResultHeader";
import { ReplyOutcome } from "./ReplyOutcome";
import { RunningSteps } from "./task/RunningSteps";
import { TurnProcessView } from "./TurnProcessView";

export interface StreamingOverlay {
  msgId: string;
  content: string;
  reasoning: string;
}

export interface MessageListProps {
  t: () => UiStrings;
  locale?: () => Locale;
  sessionId?: () => string;
  messagesLoaded?: () => boolean;
  loadFailed?: () => boolean;
  /** Why the computer that has the thread cannot be asked for it, or an empty text. */
  offlineReason?: () => string;
  onRetryLoad?: () => void;
  /** Older messages that this phone did not get from the computer. */
  olderOnComputer?: () => number;
  messages: () => ChatMessage[];
  streamingOverlay?: () => StreamingOverlay | null;
  /** The open conversation is stopped at a question or an approval. */
  waiting?: () => boolean;
  /** How many milliseconds this phone is ahead of the computer that answers. */
  clockGap?: () => number;
  isGenerating: () => boolean;
  progressDots: () => string;
  /** How much of the steps shows; "auto" without it. */
  processView?: () => ProcessView;
  onEditAndBranch: (msgId: string, editedContent?: string) => void;
  onForkFromMessage?: (msgId: string) => void;
  onQuoteReply?: (excerpt: string) => void;
  onRegenerate: (msgId: string) => void;
  /** Opens the models page, for a failed reply that another model or its settings would fix. */
  onOpenModels?: () => void;
  onSwitchVersion?: (msgId: string, versionIndex: number) => void;
  onQuickPrompt: (prompt: string) => void;
  onEnableWebAndRetry?: (msgId: string) => void;
  /** The reply's id comes with what it published; a code block has none. */
  onOpenArtifact?: (artifact: ArtifactItem, messageId?: string) => void;
  onOpenWorkspaceFile?: (path: string, line?: number) => void;
  onOpenDeliverables?: (messageId: string, path?: string) => void;
  /** Given on a phone, where the newest reply shows more of what it changed. */
  newestResult?: NewestResult;
  onCommitResult?: (messageId: string) => void;
  forkOriginCount?: () => number | undefined;
  activeSourcesMsgId?: () => string | null;
  onToggleSources?: (msgId: string, sources: NonNullable<ChatMessage["sources"]>) => void;
  onCopied: (label: string) => void;
  /** The thread lives on another device: it can be read and continued, not edited. */
  readOnly?: () => boolean;
  /** A message to bring into view, once its conversation is read. */
  jumpTo?: () => string | null;
  onJumped?: () => void;
}

/** Height of the fade where messages run under the bars around the list. */
const EDGE_FADE = 28;

const completedBlockCache = new Map<string, { content: string; blocks: ContentBlock[] }>();

export function parseCompletedBlocksCached(msgId: string, content: string): ContentBlock[] {
  if (!content) return [];
  const hit = completedBlockCache.get(msgId);
  if (hit && hit.content === content) {
    // True LRU: refresh recency on cache hit
    completedBlockCache.delete(msgId);
    completedBlockCache.set(msgId, hit);
    return hit.blocks;
  }
  const parsed = parseContentBlocks(content);
  completedBlockCache.delete(msgId);
  if (completedBlockCache.size >= 200) {
    const oldest = completedBlockCache.keys().next().value;
    if (oldest !== undefined) completedBlockCache.delete(oldest);
  }
  completedBlockCache.set(msgId, { content, blocks: parsed });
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

/** By then a card that was added to the list has its place. */
const CARD_LAYOUT_MS = 60;

export function MessageList(props: MessageListProps) {
  let listRef: ListRef | null = null;
  const showJumpBottom = signal(false);
  const hasUnreadBelow = signal(false);
  let wasGenerating = false;
  effect(() => {
    const isGenerating = props.isGenerating();
    if (isGenerating && untracked(showJumpBottom)) {
      hasUnreadBelow.set(true);
    }
    // The card with the changed files appears below the text once the reply is done
    if (wasGenerating && !isGenerating && !untracked(showJumpBottom)) {
      const id = setTimeout(() => listRef?.scrollToEnd({ animated: true }), CARD_LAYOUT_MS);
      cleanup(() => clearTimeout(id));
    }
    wasGenerating = isGenerating;
  });
  const viewportHeight = signal<number>(0);
  const dynamicMinHeight = computed(() => {
    const vh = viewportHeight();
    if (vh <= 0) return 200;
    return Math.max(120, Math.min(Math.round(vh * 0.52), Math.max(120, vh - 180)));
  });
  const editingMsgId = signal<string | null>(null);
  const editingDraft = signal("");
  effect(() => {
    if (editingMsgId() === null) return;
    const unbind = keymap.bind("escape", () => editingMsgId.set(null), {
      when: "always",
      overFocused: true,
    });
    cleanup(() => unbind());
  });
  const copiedMsgId = signal<string | null>(null);
  let prevSessionId = props.sessionId?.() ?? "";
  let prevLoaded = props.messagesLoaded?.() !== false;
  let prevMsgCount = props.messages().length;

  // Auto-scroll ONLY when a new message is appended inside the SAME loaded session.
  // Session switches & lazy-load hydrations remount `<List initialScrollAtEnd>` so the
  // viewport starts instantaneously anchored at the bottom with zero scroll-down flash.
  effect(() => {
    const sid = props.sessionId?.() ?? "";
    const loaded = props.messagesLoaded?.() !== false;
    const count = props.messages().length;
    if (sid !== prevSessionId || (!prevLoaded && loaded)) {
      prevSessionId = sid;
      prevLoaded = loaded;
      prevMsgCount = count;
      showJumpBottom.set(false);
      hasUnreadBelow.set(false);
      return;
    }
    prevLoaded = loaded;
    if (loaded && count > prevMsgCount) {
      const latest = props.messages()[count - 1];
      // Never yank the viewport down when the user scrolled up to read earlier messages,
      // except when the user themselves just sent a new prompt.
      if (!untracked(showJumpBottom) || latest?.role === "user") {
        hasUnreadBelow.set(false);
        const t = setTimeout(() => {
          listRef?.scrollToEnd({ animated: true });
        }, 25);
        cleanup(() => clearTimeout(t));
      } else {
        hasUnreadBelow.set(true);
      }
    }
    prevMsgCount = count;
  });

  const listSessionKey = computed(
    () =>
      `${props.sessionId?.() ?? "default"}:${props.messagesLoaded?.() === false ? "loading" : "ready"}`,
  );

  // Paginated windowing on top of native virtualized <List>: renders the latest 40 messages
  // immediately and expands upward by +40 on scroll-to-top or button press so 200+ turn threads stay instant.
  const PAGE_SIZE = 40;
  const visibleLimit = signal(PAGE_SIZE);
  let lastPagedSessionId = "";
  effect(() => {
    const sid = props.sessionId?.() ?? "default";
    if (sid !== lastPagedSessionId) {
      lastPagedSessionId = sid;
      visibleLimit.set(PAGE_SIZE);
    }
  });
  const totalMessages = computed(() => props.messages().length);
  const hiddenCount = computed(() => Math.max(0, totalMessages() - visibleLimit()));
  const visibleMessages = computed(() => {
    const all = props.messages();
    const skip = hiddenCount();
    return skip > 0 ? all.slice(skip) : all;
  });
  effect(() => {
    const wanted = props.jumpTo?.();
    if (!wanted || props.messagesLoaded?.() === false) return;
    const at = props.messages().findIndex((m) => m.id === wanted);
    if (at < 0) return;
    visibleLimit.update((n) => Math.max(n, props.messages().length - at));
    // The rows above only exist once this change is laid out
    const timer = setTimeout(() => {
      const index = untracked(visibleMessages).findIndex((m) => m.id === wanted);
      if (index >= 0) listRef?.scrollToIndex({ index, animated: false });
      props.onJumped?.();
    }, 40);
    cleanup(() => clearTimeout(timer));
  });
  let lastAutoPageAt = 0;
  const loadEarlierPage = () => {
    if (hiddenCount() <= 0) return;
    visibleLimit.update((n) => n + PAGE_SIZE);
  };

  let copyTimer: ReturnType<typeof setTimeout> | null = null;
  effect(() => {
    cleanup(() => {
      if (copyTimer) {
        clearTimeout(copyTimer);
        copyTimer = null;
      }
    });
  });
  const triggerMsgCopy = (id: string, text: string) => {
    void Clipboard.writeText(text).then(() => {
      copiedMsgId.set(id);
      if (copyTimer) clearTimeout(copyTimer);
      copyTimer = setTimeout(() => {
        if (copiedMsgId() === id) copiedMsgId.set(null);
        copyTimer = null;
      }, 1600);
    });
  };

  const currentLocale = (): Locale => props.locale?.() ?? "en";

  /** Actions open from a long press there; a mouse gets a row of buttons. */
  const isPhone = isMobilePlatform();
  const isWide = () => windowSize().width >= 768;
  const iconButton = () => (isWide() ? "w-7 h-7" : "w-11 h-11");
  const iconSize = () => (isWide() ? 13 : 15);

  const processView = () => props.processView?.() ?? "auto";
  /** What the user opened or folded, by message id; the setting decides for the others. */
  const processToggled = signal<Record<string, boolean>>({});
  const reasoningToggled = signal<Record<string, boolean>>({});

  /** The message whose text is being selected: a long press selects words there instead. */
  const selectingMsgId = signal<string | null>(null);

  const startEditing = (msg: ChatMessage) => {
    editingMsgId.set(msg.id);
    const all = props.messages();
    const reply = all[all.findIndex((m) => m.id === msg.id) + 1];
    editingDraft.set(wholeRequest(msg.content, reply?.supplements));
  };

  /** Redoing an earlier reply happens in a copy, so that what followed it is kept. */
  const redoLabel = (msgId: string) =>
    props.messages().at(-1)?.id === msgId ? props.t().regenerate : tr(currentLocale(), "task.redoInNew");

  const actionsOf = (msg: ChatMessage, text: string): ActionMenuItem[] => {
    const isReply = msg.role !== "user";
    const canChange = !props.readOnly?.();
    const L = (key: Parameters<typeof tr>[1]) => tr(currentLocale(), key);
    return [
      ...(text
        ? [
            {
              id: "copy",
              icon: "copy" as const,
              label: props.t().copy,
              onSelect: () =>
                void Clipboard.writeText(text).then(() => props.onCopied(props.t().copied)),
            },
            {
              id: "select",
              icon: "menu" as const,
              label: L("chatExtra.selectText"),
              onSelect: () => selectingMsgId.set(msg.id),
            },
          ]
        : []),
      ...(isPhone && text.trim()
        ? [
            {
              id: "share",
              icon: "share" as const,
              label: L("chatExtra.shareMessage"),
              onSelect: () => {
                void Share.available()
                  .then(async (ok) => {
                    if (ok) await Share.show({ text });
                    else await Clipboard.writeText(text);
                  })
                  .catch(() => Clipboard.writeText(text).catch(() => undefined));
              },
            },
          ]
        : []),
      ...(isReply && props.onQuoteReply
        ? [
            {
              id: "quote",
              icon: "quote" as const,
              label: L("chatExtra.quoteShort"),
              onSelect: () => props.onQuoteReply?.(text),
            },
          ]
        : []),
      ...(canChange && isReply
        ? [
            {
              id: "regenerate",
              icon: "rotate-ccw" as const,
              label: redoLabel(msg.id),
              onSelect: () => props.onRegenerate(msg.id),
            },
          ]
        : []),
      ...(canChange && !isReply
        ? [
            {
              id: "edit",
              icon: "pen-line" as const,
              label: L("task.editRequest"),
              onSelect: () => startEditing(msg),
            },
          ]
        : []),
      ...(canChange && isReply && props.onForkFromMessage
        ? [
            {
              id: "fork",
              icon: "git-branch" as const,
              label: L("chatExtra.forkBranch"),
              onSelect: () => props.onForkFromMessage?.(msg.id),
            },
          ]
        : []),
    ];
  };

  const openActions = (msg: ChatMessage, text: string) => {
    const items = actionsOf(msg, text);
    if (items.length === 0) return;
    openActionMenu({
      subtitle: friendlyModelName(msg.modelName ?? "") || undefined,
      items,
    });
  };
  const monoFont = () => {
    const fam = getMonoFontFamily();
    return fam ? { fontFamily: fam } : {};
  };

  return (
    <View class="flex-1 relative">
      {/* Load-earlier-messages pill when conversation exceeds current window */}
      <If when={hiddenCount() > 0}>
        <View class="absolute top-2.5 left-0 right-0 items-center z-20" style={{ pointerEvents: "box-none" }}>
          <View
            role="button"
            class={`px-3 rounded-full bg-card border border-border/80 shadow-sm hover:bg-muted active:scale-95 transition-all ${
              isPhone ? "min-h-11 justify-center" : "py-1"
            }`}
            onPress={loadEarlierPage}
          >
            <Text class="text-xs font-medium text-muted-foreground">
              {tr(currentLocale(), "storage.loadEarlierMessages", { count: hiddenCount() })}
            </Text>
          </View>
        </View>
      </If>

      <If
        when={props.messagesLoaded?.() !== false}
        else={
          <View class="flex-1 items-center justify-center px-6">
            <If
              when={!props.loadFailed?.() && !props.offlineReason?.()}
              else={
                <ConnectionNote
                  locale={() => props.locale?.() ?? "en"}
                  text={() => props.offlineReason?.() || tr(props.locale?.() ?? "en", "notices.threadReadFailed")}
                  onRetry={() => props.onRetryLoad?.()}
                />
              }
            >
              <View class="w-full max-w-2xl flex-col gap-3 opacity-60">
                <View class="h-4 w-48 rounded-md bg-muted self-end" />
                <View class="h-4 w-full rounded-md bg-muted" />
                <View class="h-4 w-3/4 rounded-md bg-muted" />
              </View>
            </If>
          </View>
        }
      >
        <Each of={[listSessionKey()]} key={(k) => k}>
          {() => (
      <List
        keyboardShouldPersistTaps="handled"
        class="flex-1"
        contentClass="px-4 pt-3 pb-5"
        fadingEdgeLength={EDGE_FADE}
        each={visibleMessages()}
        keyExtractor={(m) => m.id}
        initialScrollAtEnd
        header={
          <If when={hiddenCount() === 0 && (props.olderOnComputer?.() ?? 0) > 0}>
            <Text class="py-2 text-xs text-muted-foreground text-center">
              {tr(currentLocale(), "remote.olderOnComputer", { count: props.olderOnComputer?.() ?? 0 })}
            </Text>
          </If>
        }
        maintainVisibleContentPosition={
          props.isGenerating()
            ? { autoscrollToBottomThreshold: 80, animated: false }
            : undefined
        }
        ref={(r) => {
          listRef = r;
        }}
        onLayout={(e) => {
          const h = e.bounds?.size?.height;
          if (h && h !== viewportHeight()) viewportHeight.set(h);
        }}
        onScroll={(e) => {
          const h = e.size?.height;
          if (h && h !== viewportHeight()) viewportHeight.set(h);
          const offsetY = e.offset?.y ?? 0;
          const distFromBottom =
            (e.contentSize?.height ?? 0) - (offsetY + (h ?? 0));
          const shouldShowJump = distFromBottom > 140;
          if (shouldShowJump !== showJumpBottom()) showJumpBottom.set(shouldShowJump);
          if (!shouldShowJump && hasUnreadBelow()) hasUnreadBelow.set(false);
          if (offsetY < 80 && hiddenCount() > 0) {
            const now = Date.now();
            if (now - lastAutoPageAt > 350) {
              lastAutoPageAt = now;
              loadEarlierPage();
            }
          }
        }}
      >
        {(msg, msgIdx) => {
          const globalIdx = computed(() => hiddenCount() + msgIdx());
          const isUser = computed(() => msg().role === "user");
          const isLastMessage = computed(() => globalIdx() === totalMessages() - 1);
          const isStreamingThis = computed(
            () => !isUser() && props.isGenerating() && isLastMessage(),
          );
          const liveOverlay = computed(() => {
            if (!isStreamingThis()) return null;
            const ov = props.streamingOverlay?.();
            return ov && ov.msgId === msg().id ? ov : null;
          });
          const liveContent = computed(() => {
            const ov = liveOverlay();
            if (ov) return ov.content; // already stripped in agent-runner
            const raw = msg().content;
            if (isUser()) return raw;
            // A reply that failed before its first word has its error as its text too
            return msg().error && raw === `Error: ${msg().error}` ? "" : stripLeakedToolCalls(raw);
          });
          const liveReasoning = computed(() => liveOverlay()?.reasoning ?? msg().reasoning ?? "");
          const blocks = computed(() =>
            isStreamingThis()
              ? parseStreamingBlocksCached(liveContent(), `${msg().id}:content`)
              : parseCompletedBlocksCached(msg().id, liveContent()),
          );
          const showThink = computed(() => reasoningToggled()[msg().id] ?? processView() === "open");
          let wasRunning = false;
          effect(() => {
            if (isStreamingThis()) wasRunning = true;
          });
          const changedNames = () =>
            (msg().deliverables ?? []).map((d) => d.path.split(/[/\\]/).pop() || d.path);
          const showsResult = () => !isUser() && !isStreamingThis() && changedNames().length > 0;
          const isEditing = computed(() => editingMsgId() === msg().id);
          // Push newly sent turn cleanly into view with ample reading canvas below,
          // matching ChatGPT / Claude / DeepSeek conversation spacing.
          const needsViewportSpace = computed(
            () => !isUser() && isLastMessage() && totalMessages() >= 3,
          );

          const error = computed(() => (isUser() || isStreamingThis() ? undefined : msg().error));
          const isUnfinished = computed(() => {
            if (isUser() || isStreamingThis()) return false;
            if (error() || msg().interrupted) return true;
            return !liveContent() && !liveReasoning() && !props.readOnly?.() && !props.isGenerating();
          });
          const request = computed(() => {
            const before = props.messages()[globalIdx() - 1];
            return before?.role === "user" ? before : undefined;
          });
          const editRequest = () => {
            const asked = request();
            if (!asked) return;
            startEditing(asked);
            listRef?.scrollToIndex({ index: Math.max(0, msgIdx() - 1), animated: false });
          };
          const actionText = () => (isUser() ? msg().content : liveContent() || (error() ?? ""));
          const isSettled = computed(() => isUser() || (!isStreamingThis() && Boolean(actionText())));
          const showsButtons = () => !isPhone && (isUser() ? !props.readOnly?.() : isSettled());
          const hasSources = () => !isUser() && (msg().sources?.length ?? 0) > 0;
          const hasVersions = () => !isUser() && (msg().versions?.length ?? 0) > 1;
          const isSelecting = computed(() => selectingMsgId() === msg().id);
          const showsPhoneRow = () =>
            isPhone &&
            !isStreamingThis() &&
            (hasVersions() || (isSettled() && (hasSources() || isSelecting() || screenReaderEnabled())));
          // A row of buttons under a request already sets it apart from its answer
          const gapBelow = () => {
            if (needsViewportSpace()) return "mb-4";
            return isUser() && showsButtons() ? "mb-1" : "mb-8";
          };

          return (
            <View
              class={`group max-w-2xl w-full self-center ${gapBelow()}`}
              style={needsViewportSpace() ? { minHeight: dynamicMinHeight() } : undefined}
            >
              {/* Inherited History Divider for branched sessions (dsh pattern) */}
              <If
                when={
                  Boolean(props.forkOriginCount?.()) &&
                  globalIdx() === props.forkOriginCount?.()
                }
              >
                <View class="flex-row items-center gap-2.5 my-4 px-1">
                  <View class="flex-1 h-px bg-border/80" />
                  <View class="flex-row items-center gap-1.5">
                    <Text class="text-xs text-muted-foreground">
                      {tr(currentLocale(), "chatExtra.inheritedHistory")}
                    </Text>
                  </View>
                  <View class="flex-1 h-px bg-border/80" />
                </View>
              </If>
              <View class={isUser() ? (isPhone ? "self-end max-w-full flex-col items-end" : "self-end max-w-xl flex-col items-end") : "self-start w-full py-1"}>
                <If
                  when={isUser() && isEditing()}
                  else={
                    <View
                      selectable={!isPhone || isSelecting()}
                      onLongPress={
                        isPhone && isSettled() && !isSelecting()
                          ? () => void openActions(msg(), actionText())
                          : undefined
                      }
                      class={
                        isUser()
                          ? "max-w-full px-4 py-2.5 rounded-2xl bg-secondary border border-border/60 overflow-hidden"
                          : "w-full"
                      }
                    >
                      {/* Attached Images */}
                      <If when={Boolean(msg().images?.some((img) => img.dataUrl && !img.dataUrl.startsWith("attachment://")))}>
                        <View class={`flex-row flex-wrap gap-2 ${msg().content ? "mb-2.5" : ""}`}>
                          <Each
                            of={(msg().images ?? []).filter(
                              (img) => Boolean(img.dataUrl) && !img.dataUrl.startsWith("attachment://"),
                            )}
                            key={(img) => img.id}
                          >
                            {(img) => (
                              <Image
                                src={img().dataUrl}
                                accessibilityLabel={img().name || tr(currentLocale(), "a11y.attachedImage")}
                                class="w-32 h-24 rounded-xl border border-border"
                              />
                            )}
                          </Each>
                        </View>
                      </If>

                      {/* Unified Turn Process: Borderless Reasoning + Tool Steps */}
                      <If when={isStreamingThis()}>
                        <View class="mb-4">
                          <RunningSteps
                            locale={currentLocale}
                            reply={msg}
                            reasoning={liveReasoning}
                            written={() => liveContent().length}
                            waiting={props.waiting}
                            clockGap={props.clockGap}
                            processView={processView}
                            toggled={() => processToggled()[msg().id] ?? null}
                            onToggle={(open) =>
                              processToggled.update((prev) => ({ ...prev, [msg().id]: open }))
                            }
                          />
                        </View>
                      </If>
                      <If when={!isUser() && !isStreamingThis()}>
                        <TurnProcessView
                          messageId={msg().id}
                          reasoning={liveReasoning}
                          tools={() => msg().toolCalls ?? []}
                          recalledMemories={() => msg().recalledMemories ?? []}
                          ragExcerpts={() => msg().ragExcerpts ?? []}
                          metrics={() => msg().metrics}
                          interrupted={() => Boolean(msg().interrupted)}
                          running={isStreamingThis}
                          locale={currentLocale}
                          t={props.t}
                          processView={processView}
                          toggled={() => processToggled()[msg().id] ?? null}
                          onToggle={(open) =>
                            processToggled.update((prev) => ({ ...prev, [msg().id]: open }))
                          }
                          reasoningExpanded={showThink}
                          onToggleReasoning={() => {
                            const next = !showThink();
                            reasoningToggled.update((prev) => ({ ...prev, [msg().id]: next }));
                          }}
                          onOpenArtifact={props.onOpenArtifact}
                          onCopied={props.onCopied}
                        />
                      </If>

                      <Each of={msg().supplements ?? []} key={(s) => s.id}>
                        {(added) => (
                          <View
                            class="mb-3 self-end max-w-full px-4 py-2.5 rounded-2xl bg-secondary border border-border/60 overflow-hidden"
                          >
                            <Text class={isPhone ? "text-base text-foreground" : "text-sm text-foreground"}>
                              {added().text}
                            </Text>
                          </View>
                        )}
                      </Each>

                      {/* Live Agent Task Plan Checklist */}
                      <If when={!isUser() && !isStreamingThis() && Boolean(msg().plan && msg().plan!.length > 0)}>
                        <View class="mb-3 rounded-2xl bg-secondary border border-border px-3.5 py-2.5 flex-col gap-1.5">
                          <View class="flex-row items-center justify-between">
                            <Text class="text-xs font-medium text-foreground">
                              {tr(currentLocale(), "tools.taskPlan")}
                            </Text>
                            <Text class="text-xs text-muted-foreground" style={monoFont()}>
                              {(msg().plan ?? []).filter((s) => s.status === "done").length} /{" "}
                              {(msg().plan ?? []).length}
                            </Text>
                          </View>
                          <Each of={msg().plan ?? []} key={(step) => step.id ?? step.title}>
                            {(step) => (
                              <View class="flex-row items-center gap-2">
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

                      <MarkdownBlocks
                        t={props.t}
                        locale={currentLocale}
                        blocks={blocks}
                        isStreaming={isStreamingThis}
                        onOpenArtifact={props.onOpenArtifact}
                        onOpenWorkspaceFile={props.onOpenWorkspaceFile}
                      />

                      {/* After the text: that is where a phone stands when a reply ends */}
                      <If when={showsResult() && isLastMessage() ? props.newestResult : undefined}>
                        {(result) => (
                          <View class="mt-4">
                            <ResultCard
                              locale={currentLocale}
                              reply={msg}
                              result={untracked(result)}
                              wasRunning={wasRunning}
                              onOpen={(path) => props.onOpenDeliverables?.(msg().id, path)}
                              onCommit={() => props.onCommitResult?.(msg().id)}
                            />
                          </View>
                        )}
                      </If>
                      <If when={showsResult() && !(isLastMessage() && props.newestResult)}>
                        <View class="mt-4 rounded-2xl bg-secondary border border-border/60">
                          <ResultHeader
                            locale={currentLocale}
                            reply={msg}
                            fileNames={changedNames}
                            undoneCount={() => (msg().deliverables ?? []).filter((d) => d.undone).length}
                            large={isPhone}
                            isNew={wasRunning}
                            onPress={() => props.onOpenDeliverables?.(msg().id)}
                          />
                        </View>
                      </If>

                      {/* Inline Published Artifact Cards (token rounded-2xl card + rounded-lg icon tile) */}
                      <If when={!isUser() && Boolean(msg().artifacts && msg().artifacts!.length > 0)}>
                        <View class="mt-2.5 flex-col gap-2">
                          <Each of={msg().artifacts ?? []} key={(a) => a.id ?? `${a.title}:${a.lang}`}>
                            {(art) => (
                              <View
                                role="button"
                                class="rounded-xl bg-secondary/70 border border-border p-3 hover:bg-muted flex-row items-center justify-between gap-3 transition-colors"
                                onPress={() => props.onOpenArtifact?.(art(), msg().id)}
                              >
                                <View class="flex-row items-center gap-2.5 flex-1 min-w-0">
                                  <View class="w-8 h-8 rounded-lg bg-background border border-border items-center justify-center">
                                    <Icon name="sparkles" size={14} tone="accent" />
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

                      <If when={isUnfinished()}>
                        <ReplyOutcome
                          locale={currentLocale}
                          reply={msg}
                          error={error}
                          hasText={() => Boolean(liveContent())}
                          isLast={isLastMessage}
                          busy={props.isGenerating}
                          readOnly={() => Boolean(props.readOnly?.())}
                          onRetry={() => props.onRegenerate(msg().id)}
                          onContinue={() => props.onQuickPrompt(tr(currentLocale(), "chatExtra.continuePrompt"))}
                          onEdit={request() ? editRequest : undefined}
                          onOpenModels={props.onOpenModels}
                        />
                      </If>

                      {/* 1-click Continue banner if reply hit max_tokens */}
                      <If when={!isUser() && !isStreamingThis() && Boolean(msg().truncated)}>
                        <View class="mt-2 self-start max-w-full px-2.5 py-1 rounded-lg bg-secondary/80 border border-border/70 flex-row items-center gap-2">
                          <Text class="shrink min-w-0 text-xs text-muted-foreground">
                            {tr(currentLocale(), "process.truncatedHint")}
                          </Text>
                          <If when={!props.isGenerating()}>
                            <View
                              role="button"
                              class={`shrink-0 bg-primary active:scale-95 ${isPhone ? "min-h-11 px-4 rounded-xl justify-center" : "px-2 py-0.5 rounded-md"}`}
                              onPress={() =>
                                props.onQuickPrompt(tr(currentLocale(), "chatExtra.continuePrompt"))
                              }
                            >
                              <Text class="text-xs font-medium text-primary-foreground">
                                {tr(currentLocale(), "process.continueReply")}
                              </Text>
                            </View>
                          </If>
                        </View>
                      </If>

                      {/* 1-click Enable Web Search & Retry for live-fact queries when Web Search was off */}
                      <If
                        when={
                          !isUser() &&
                          !isStreamingThis() &&
                          !props.readOnly?.() &&
                          !props.isGenerating() &&
                          Boolean(msg().suggestWebSearchRetry) &&
                          Boolean(props.onEnableWebAndRetry)
                        }
                      >
                        <View class="mt-2 self-start max-w-full px-2.5 py-1.5 rounded-xl bg-secondary/80 border border-border/70 flex-row items-center gap-2">
                          <Icon name="search" size={12} tone="muted" />
                          <Text class="shrink min-w-0 text-xs text-muted-foreground">
                            {tr(currentLocale(), "process.enableWebRetryHint")}
                          </Text>
                          <View
                            role="button"
                            class={`shrink-0 bg-primary active:scale-95 ${isPhone ? "min-h-11 px-4 rounded-xl justify-center" : "px-2.5 py-1 rounded-lg"}`}
                            onPress={() => props.onEnableWebAndRetry?.(msg().id)}
                          >
                            <Text class="text-xs font-medium text-primary-foreground">
                              {tr(currentLocale(), "process.enableWebAndRetry")}
                            </Text>
                          </View>
                        </View>
                      </If>
                    </View>
                  }
                >
                  {/* Inline Message Editor */}
                  <View class="w-full rounded-2xl bg-card border border-accent p-3 flex-col gap-2">
                    <Input
                      autoFocus
                      accessibilityLabel={tr(currentLocale(), "task.editRequest")}
                      class="min-h-16 max-h-40 text-sm text-foreground bg-transparent border-0 placeholder:text-muted-foreground"
                      multiline
                      value={editingDraft()}
                      onChange={(e) => editingDraft.set(e.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          editingMsgId.set(null);
                          return;
                        }
                        if (e.key === "Enter" && (e.modifiers.platform || e.modifiers.control)) {
                          const next = editingDraft().trim();
                          editingMsgId.set(null);
                          if (next) props.onEditAndBranch(msg().id, next);
                        }
                      }}
                    />
                    <View class="flex-row justify-end gap-2">
                      <View
                        role="button"
                        class={`px-3 rounded-xl bg-secondary border border-border ${isPhone ? "min-h-11 justify-center" : "py-1.5"}`}
                        onPress={() => editingMsgId.set(null)}
                      >
                        <Text class="text-xs text-foreground">{props.t().cancel}</Text>
                      </View>
                      <View
                        role="button"
                        accessibilityState={{ disabled: !editingDraft().trim() }}
                        class={`px-3 rounded-xl bg-primary ${isPhone ? "min-h-11 justify-center" : "py-1.5"} ${
                          editingDraft().trim() ? "" : "opacity-40"
                        }`}
                        onPress={() => {
                          const next = editingDraft().trim();
                          if (!next) return;
                          editingMsgId.set(null);
                          props.onEditAndBranch(msg().id, next);
                        }}
                      >
                        <Text class="text-xs font-medium text-primary-foreground">
                          {props.t().saveAndBranch}
                        </Text>
                      </View>
                    </View>
                  </View>
                </If>

                {/* Quiet footer actions */}
                <If when={!isEditing() && (showsButtons() || showsPhoneRow())}>
                  <View
                    class={`flex-row flex-wrap items-center mt-1 gap-x-3 gap-y-1.5 ${
                      isUser() ? "justify-end px-1" : "justify-between"
                    }`}
                  >
                    <View class="flex-row flex-wrap items-center gap-1 -ml-1">
                      <If when={isPhone && screenReaderEnabled() && !isSelecting()}>
                        <View
                          role="button"
                          accessibilityLabel={tr(currentLocale(), "chatExtra.messageActions")}
                          class="w-11 h-11 rounded-full items-center justify-center active:bg-muted"
                          onPress={() => void openActions(msg(), actionText())}
                        >
                          <Text class="text-xs font-medium text-muted-foreground">···</Text>
                        </View>
                      </If>
                      <If when={isSelecting()}>
                        <View
                          role="button"
                          class="h-11 px-3 rounded-full items-center justify-center active:bg-muted"
                          onPress={() => selectingMsgId.set(null)}
                        >
                          <Text class="text-sm font-medium text-accent">
                            {tr(currentLocale(), "chatExtra.selectDone")}
                          </Text>
                        </View>
                      </If>
                      <If when={showsButtons()}>
                      <View
                        role="button"
                        accessibilityLabel={props.t().copy}
                        tooltip={<Tooltip>{copiedMsgId() === msg().id ? props.t().copied : props.t().copy}</Tooltip>}
                        class={`${isWide() ? "h-7 min-w-7" : "h-11 min-w-11"} px-1.5 rounded-md flex-row items-center justify-center gap-1 active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
                          copiedMsgId() === msg().id
                            ? "opacity-100 bg-accent/10"
                            : "opacity-70 hover:opacity-100 hover:bg-muted/70"
                        }`}
                        onPress={() => triggerMsgCopy(msg().id, actionText())}
                      >
                        <If
                          when={copiedMsgId() === msg().id}
                          else={<Icon name="copy" size={iconSize()} tone="muted" />}
                        >
                          <Text class="text-xs font-semibold text-accent">✓</Text>
                        </If>
                      </View>
                      <If when={!props.readOnly?.()}>
                      <If
                        when={isUser()}
                        else={
                          <View
                            role="button"
                            accessibilityLabel={redoLabel(msg().id)}
                            tooltip={<Tooltip>{redoLabel(msg().id)}</Tooltip>}
                            class={`${iconButton()} rounded-md items-center justify-center opacity-70 hover:opacity-100 hover:bg-muted/70 active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring`}
                            onPress={() => props.onRegenerate(msg().id)}
                          >
                            <Icon name="rotate-ccw" size={iconSize()} tone="muted" />
                          </View>
                        }
                      >
                        <View
                          role="button"
                          accessibilityLabel={tr(currentLocale(), "task.editRequest")}
                          tooltip={<Tooltip>{tr(currentLocale(), "task.editRequest")}</Tooltip>}
                          class={`${iconButton()} rounded-md items-center justify-center opacity-70 hover:opacity-100 hover:bg-muted/70 active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring`}
                          onPress={() => startEditing(msg())}
                        >
                          <Icon name="pen-line" size={iconSize()} tone="muted" />
                        </View>
                      </If>
                      </If>

                      {/* Quote Reply: insert a concise Markdown blockquote into Composer */}
                      <If when={!isUser() && Boolean(props.onQuoteReply)}>
                        <View
                          role="button"
                          accessibilityLabel={tr(currentLocale(), "chatExtra.quoteReply")}
                          tooltip={<Tooltip>{tr(currentLocale(), "chatExtra.quoteReply")}</Tooltip>}
                          class={`${iconButton()} rounded-md items-center justify-center opacity-70 hover:opacity-100 hover:bg-muted/70 active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring`}
                          onPress={() => props.onQuoteReply?.(liveContent())}
                        >
                          <Icon name="quote" size={iconSize()} tone="muted" />
                        </View>
                      </If>

                      {/* Fork a new branched session from this assistant reply */}
                      <If when={!isUser() && !props.readOnly?.() && Boolean(props.onForkFromMessage)}>
                        <View
                          role="button"
                          accessibilityLabel={tr(currentLocale(), "chatExtra.forkBranch")}
                          tooltip={<Tooltip>{tr(currentLocale(), "chatExtra.forkBranch")}</Tooltip>}
                          class={`${iconButton()} rounded-md items-center justify-center opacity-70 hover:opacity-100 hover:bg-muted/70 active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring`}
                          onPress={() => props.onForkFromMessage?.(msg().id)}
                        >
                          <Icon name="git-branch" size={iconSize()} tone="muted" />
                        </View>
                      </If>

                      </If>

                      {/* Quiet Footer Sources Trigger (opens full-height right panel in App shell) */}
                      <If when={hasSources()}>
                        <View
                          role="button"
                          class={`rounded-full flex-row items-center gap-1.5 active:scale-95 transition-all duration-150 ${
                            isPhone ? "min-h-11 px-3" : "px-2 py-0.5"
                          } ${
                            props.activeSourcesMsgId?.() === msg().id
                              ? "bg-muted border border-border/80"
                              : "bg-secondary hover:bg-muted/80"
                          }`}
                          onPress={() => props.onToggleSources?.(msg().id, msg().sources ?? [])}
                        >
                          <Icon
                            name="book-open"
                            size={11}
                            tone={props.activeSourcesMsgId?.() === msg().id ? "foreground" : "muted"}
                          />
                          <Text
                            class={`text-xs font-medium ${
                              props.activeSourcesMsgId?.() === msg().id
                                ? "text-foreground"
                                : "text-muted-foreground"
                            }`}
                          >
                            {tr(currentLocale(), "tools.sourcesCount", {
                              count: msg().sources?.length ?? 0,
                            })}
                          </Text>
                        </View>
                      </If>

                      {/* Inline Version Switcher (< 1 / 2 >) when regenerated */}
                      <If when={hasVersions()}>
                        <View class={`flex-row items-center gap-1 ml-1 rounded-md bg-secondary border border-border ${isPhone ? "" : "px-1.5 py-0.5"}`}>
                          <View
                            role="button"
                            accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.previousVersion")}
                            class={isPhone ? "w-11 h-11 items-center justify-center" : "px-1 hover:opacity-80"}
                            onPress={() => {
                              const total = msg().versions?.length ?? 1;
                              const cur = msg().activeVersionIndex ?? total - 1;
                              props.onSwitchVersion?.(msg().id, (cur - 1 + total) % total);
                            }}
                          >
                            <Icon name="chevron-left" size={12} tone="muted" />
                          </View>
                          <Text
                            class="text-xs text-muted-foreground min-w-8 text-center"
                            style={monoFont()}
                          >
                            {(msg().activeVersionIndex ?? (msg().versions?.length ?? 1) - 1) + 1} /{" "}
                            {msg().versions?.length ?? 1}
                          </Text>
                          <View
                            role="button"
                            accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.nextVersion")}
                            class={isPhone ? "w-11 h-11 items-center justify-center" : "px-1 hover:opacity-80"}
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

                    <If when={!isPhone && (Boolean(msg().metrics) || Boolean(msg().modelName))}>
                      <View
                        tooltip={
                          msg().routeReason || msg().metrics ? (
                            <Tooltip>
                              {[
                                msg().failoverFrom && !msg().routeReason
                                  ? tr(currentLocale(), "metrics.failoverFrom", {
                                      model: friendlyModelName(msg().failoverFrom ?? ""),
                                    })
                                  : msg().routeReason
                                    ? msg().routeReason
                                    : "",
                                msg().metrics ? formatMetrics(msg().metrics!, currentLocale()) : "",
                              ]
                                .filter(Boolean)
                                .join(" · ")}
                            </Tooltip>
                          ) : undefined
                        }
                        class="px-1.5 py-0.5 rounded-md flex-row items-center gap-1.5"
                      >
                        <If when={Boolean(msg().failoverFrom)}>
                          <Text class="text-xs font-medium text-amber-700 dark:text-amber-400">
                            ↪ {friendlyModelName(msg().failoverFrom ?? "")}
                          </Text>
                        </If>
                        <If when={!msg().failoverFrom && Boolean(msg().routeReason)}>
                          <Text class="text-xs text-accent">✨</Text>
                        </If>
                        <Text
                          class="text-xs text-muted-foreground"
                        >
                          {friendlyModelName(msg().modelName ?? "")}
                        </Text>
                      </View>
                    </If>
                  </View>
                </If>
              </View>
            </View>
          );
        }}
      </List>
          )}
        </Each>
      </If>

      {/* Floating Jump-to-Bottom Button (centered on reading axis) */}
      <If when={showJumpBottom()}>
        <View class="absolute bottom-4 left-0 right-0 items-center" style={{ pointerEvents: "box-none" }}>
          <View
            role="button"
            accessibilityLabel={tr(props.locale?.() ?? "en", "a11y.scrollToLatestMessage")}
            class={`relative ${isPhone ? "w-11 h-11" : "w-10 h-10"} rounded-full shadow-md items-center justify-center hover:bg-muted active:scale-95 transition-transform ${glassMobilePillClass()}`}
            style={GLASS_PILL_STYLE}
            ios={GLASS_MOBILE_BAR_IOS}
            onPress={() => {
              listRef?.scrollToEnd({ animated: true });
              showJumpBottom.set(false);
              hasUnreadBelow.set(false);
            }}
          >
            <Icon name="chevron-down" size={17} tone="foreground" />
            <If when={props.isGenerating() || hasUnreadBelow()}>
              <View class="absolute -top-0.5 -right-0.5 w-2.5 h-2.5 rounded-full bg-accent border-2 border-card" />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}
