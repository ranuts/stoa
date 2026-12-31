import { cleanup, computed, createMotion, effect, motions, openUrl, Text, untracked, View } from "nsh";
import type { NewestResult } from "../../controllers/newest-result";
import { tr, type I18nKey, type Locale } from "../../i18n";
import type { ChatMessage, DeliverableFile } from "../../types";
import { Icon } from "../Icon";
import { Enter } from "../ui/Enter";
import { resultState } from "./ResultHeader";

const MAX_FILES = 3;
const STEP_MS = 60;
const RING_MS = 700;
const RING_DELAY_MS = 260;
/** Whoever comes back within that time sees it end; later it is old news. */
const NEWS_MS = 10 * 60_000;

/** Cards that made their entrance, so that none makes it twice. */
const shown = new Set<string>();

const nameOf = (path: string) => path.split(/[/\\]/).pop() || path;

/** How the newest reply on a phone ended: what it changed, by how much, and what is left to decide. */
export function ResultCard(props: {
  locale: () => Locale;
  reply: () => ChatMessage;
  result: NewestResult;
  /** It ended before the user's eyes. */
  wasRunning: boolean;
  onOpen: (path?: string) => void;
  onCommit: () => void;
}) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const { result } = props;
  const files = () => props.reply().deliverables ?? [];
  const actions = () => (result.isLocked() ? null : result.actions());
  const isUndone = (f: DeliverableFile) => Boolean(f.undone) || (result.actions()?.undone?.includes(f.path) ?? false);
  const state = computed(() => resultState(props.reply(), files().length, files().filter(isUndone).length, L));
  const linesOf = (path: string) =>
    state().isGone ? undefined : result.work()?.files.find((f) => f.path === path)?.lines;
  const labelOf = (f: DeliverableFile) => {
    const n = linesOf(f.path);
    if (isUndone(f)) return `${f.path}, ${L("workSheet.undone")}`;
    return n ? `${f.path}, +${n.added} −${n.removed}` : f.path;
  };
  const total = computed(() =>
    files()
      .filter((f) => !isUndone(f))
      .reduce(
        (sum, f) => ({
          added: sum.added + (linesOf(f.path)?.added ?? 0),
          removed: sum.removed + (linesOf(f.path)?.removed ?? 0),
        }),
        { added: 0, removed: 0 },
      ),
  );
  const offer = () => (state().isGone ? null : (actions()?.offer ?? null));
  const done = () => result.actions()?.done ?? null;

  const id = untracked(() => props.reply().id);
  const endedAt = untracked(() => Math.max(0, ...files().map((f) => f.timestamp)));
  const isNews = !shown.has(id) && (props.wasRunning || Math.abs(Date.now() - endedAt) < NEWS_MS);
  shown.add(id);
  const isGood = untracked(() => state().mark === "✓");
  const mark = createMotion(isNews ? { enter: "popIn", delay: 120, duration: 420 } : {});
  /** One ring leaves the mark, once: for a reply that is done, and for its commit. */
  const ring = createMotion({ initial: { opacity: 0 } });
  const sendRing = () =>
    void ring.play({ keyframes: { opacity: [0.45, 0], scale: [1, 2.1] }, duration: RING_MS, easing: "easeOut" });
  if (isNews && isGood) {
    // Not the motion's own delay: during that the ring would already be seen
    const timer = setTimeout(sendRing, RING_DELAY_MS);
    cleanup(() => clearTimeout(timer));
  }

  /** Null while it is not known whether there is one. */
  const commit = computed(() => {
    const now = result.actions();
    return now ? (now.done?.hash ?? "") : null;
  });
  let earlier = untracked(commit);
  effect(() => {
    const now = commit();
    const isNewCommit = Boolean(now) && earlier !== null && now !== earlier;
    earlier = now;
    if (!isNewCommit) return;
    void mark.play(motions.pulse);
    sendRing();
  });

  const row = (at: number) => ({ still: !isNews, delay: 200 + at * STEP_MS });
  const button = (label: string, onPress: () => void, isMain = false) => (
    <View
      role="button"
      class={`flex-1 min-h-11 px-3 py-1 rounded-xl items-center justify-center active:scale-95 transition-all ${
        isMain ? "bg-primary" : "bg-card border border-border"
      }`}
      onPress={onPress}
    >
      <Text
        class={`text-sm font-medium text-center ${isMain ? "text-primary-foreground" : "text-foreground"}`}
        style={{ numberOfLines: 2 }}
      >
        {label}
      </Text>
    </View>
  );
  const status = () => {
    if (result.isBusy()) return L("commit.running");
    const d = done();
    // Changed again after its commit, it is not committed
    if (d && (d.prError || !offer())) return d.prError ? L("commit.prFailed", { error: d.prError }) : L("commit.done", { hash: d.hash, branch: d.branch });
    const o = offer();
    return o ? L("result.notCommitted", { branch: o.branch }) : "";
  };

  return (
    <View class="rounded-2xl bg-secondary border border-border/60 flex-col overflow-hidden">
      <View class="px-4 pt-4 pb-3 flex-row items-center gap-3">
        <View class="w-8 h-8 shrink-0">
          <View class="absolute inset-0 rounded-full bg-emerald-600" style={{ ...ring.style, pointerEvents: "none" }} />
          <View
            class={`w-8 h-8 rounded-full items-center justify-center ${
              state().isGone ? "bg-muted-foreground" : state().isUnfinished ? "bg-amber-500" : "bg-emerald-600"
            }`}
            style={mark.style}
          >
            <Text class="text-base leading-5 font-semibold text-white">{state().mark}</Text>
          </View>
        </View>
        <Text class="flex-1 min-w-0 text-base font-semibold text-foreground" style={{ numberOfLines: 2 }}>
          {state().title}
        </Text>
        <Lines lines={total} large />
      </View>
      <Each of={files().slice(0, MAX_FILES)} key={(f) => f.path}>
        {(file, at) => (
          <Enter {...row(untracked(at))}>
            <View
              role="button"
              accessibilityLabel={labelOf(file())}
              class="min-h-11 pl-4 pr-3 flex-row items-center gap-2 active:bg-muted"
              onPress={() => props.onOpen(file().path)}
            >
              <Text
                class={`flex-1 min-w-0 text-sm ${isUndone(file()) ? "text-muted-foreground" : "text-foreground"}`}
                style={{ numberOfLines: 1 }}
              >
                {nameOf(file().path)}
              </Text>
              <If when={isUndone(file())} else={<Lines lines={() => linesOf(file().path)} />}>
                <Text class="shrink-0 text-xs text-muted-foreground">{L("workSheet.undone")}</Text>
              </If>
              <Icon name="chevron-right" size={14} tone="muted" />
            </View>
          </Enter>
        )}
      </Each>
      <If when={files().length > MAX_FILES}>
        <Text class="px-4 py-1.5 text-xs text-muted-foreground">
          {L("result.more", { count: files().length - MAX_FILES })}
        </Text>
      </If>
      <View class="px-4 pt-2 pb-4 flex-col gap-3">
        {/* Its line is kept while the computer is asked, so that nothing moves once it answers */}
        <If when={result.isAsking() || status()}>
          <Text class="min-h-5 text-xs leading-5 text-muted-foreground" style={{ numberOfLines: 3 }}>
            {status()}
          </Text>
        </If>
        <View class="flex-row gap-2">
          {button(L("task.seeChanges"), () => props.onOpen())}
          <If when={!result.isBusy() && offer()}>
            {button(L("commit.start"), props.onCommit, !untracked(() => state().isUnfinished))}
          </If>
          <If when={!result.isBusy() && !offer() ? done()?.prUrl : undefined}>
            {(url) => button(L("commit.showPr"), () => void openUrl(url()))}
          </If>
        </View>
      </View>
    </View>
  );
}

function Lines(props: { lines: () => { added: number; removed: number } | undefined; large?: boolean }) {
  const size = props.large ? "text-sm" : "text-xs";
  const added = () => props.lines()?.added ?? 0;
  const removed = () => props.lines()?.removed ?? 0;
  return (
    <View class="shrink-0 flex-row items-center gap-1.5">
      <If when={added() > 0}>
        <Text class={`${size} font-medium text-emerald-700 dark:text-emerald-400`}>{`+${added()}`}</Text>
      </If>
      <If when={removed() > 0}>
        <Text class={`${size} font-medium text-red-700 dark:text-red-400`}>{`−${removed()}`}</Text>
      </If>
    </View>
  );
}
