import { batch, cleanup, computed, effect, keymap, signal, Text, View, type ViewRef } from "nsh";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { isDesktopPlatform } from "../../platform";
import { getMonoFontFamily } from "../../theme";
import { Icon } from "../Icon";
import { classifyDiffLine } from "../MarkdownBlocks";
import { CommentInput, CommentNote, type DiffComments, type LineComment } from "../workspace/LineComment";

/** Rows built at a time: thousands at once would freeze the window. */
const PAGE_LINES = 400;

export function DiffLines(props: {
  text: () => string;
  locale?: () => Locale;
  /** Lets the user comment on lines; without it the diff is only shown. */
  comments?: DiffComments;
}) {
  const locale = () => props.locale?.() ?? "en";
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(locale(), k, p);
  const lines = computed(() => props.text().split("\n").filter((l, i, all) => l || i < all.length - 1));
  const limit = signal(PAGE_LINES);
  const left = () => lines().length - limit();
  const shown = computed(() => (left() > 0 ? lines().slice(0, limit()) : lines()));

  return (
    <View class="flex-col">
      <View selectable={!props.comments} class="flex-col">
        <If when={props.comments} else={<Each of={shown()} key="index">{(line) => <DiffLine locale={locale} line={line} />}</Each>}>
          {(comments) => <CommentableLines locale={locale} lines={shown} comments={comments()} />}
        </If>
      </View>
      <If when={left() > 0}>
        <View
          role="button"
          class={`mt-1 self-start ${isDesktopPlatform() ? "h-7" : "min-h-11"} px-2 rounded-md hover:bg-muted justify-center focus-visible:ring-2 focus-visible:ring-ring`}
          onPress={() => limit.update((n) => n + PAGE_LINES)}
        >
          <Text class="text-xs text-muted-foreground">{L("changes.showMore", { count: left() })}</Text>
        </View>
      </If>
      <If when={props.comments}>
        {(comments) => <DetachedComments locale={locale} shownCount={() => shown().length} comments={comments()} />}
      </If>
    </View>
  );
}

const UNCHANGED = /^ {2}… \((\d+) unchanged lines\)$/;
const NOT_SHOWN = /^ {2}… \(\+(\d+) more changed lines\)$/;

/** The model and the comments read the notes about left out lines in English; people read their own language. */
function shownLine(line: string, locale: Locale): string {
  const unchanged = UNCHANGED.exec(line);
  if (unchanged) return `  … ${tr(locale, "changes.unchangedLines", { count: Number(unchanged[1]) })}`;
  const notShown = NOT_SHOWN.exec(line);
  return notShown ? `  … ${tr(locale, "changes.moreChangedLines", { count: Number(notShown[1]) })}` : line;
}

function DiffLine(props: { locale: () => Locale; line: () => string }) {
  const kind = () => classifyDiffLine(props.line());
  const mono = () => (getMonoFontFamily() ? { fontFamily: getMonoFontFamily() } : {});
  return (
    <View
      class={`px-2 rounded-sm ${
        kind() === "add" ? "bg-emerald-500/10" : kind() === "del" ? "bg-destructive/10" : ""
      }`}
    >
      <Text
        class={`text-xs leading-5 ${kind() === "ctx" ? "text-muted-foreground" : "text-foreground"}`}
        style={mono()}
      >
        {shownLine(props.line(), props.locale()) || " "}
      </Text>
    </View>
  );
}

/** The lines are one stop of Tab; the up and down arrows move between them. */
function CommentableLines(props: { locale: () => Locale; lines: () => string[]; comments: DiffComments }) {
  const rows = new Map<number, ViewRef>();
  const openedHere = signal<string | null>(null);
  const focusedIndex = signal(-1);
  const isRowFocused = signal(false);
  const keyAt = (i: number) => props.comments.keys()[i] ?? null;
  const tabStop = computed(() => {
    const at = focusedIndex();
    return at >= 0 && at < props.lines().length && keyAt(at) !== null
      ? at
      : props.comments.keys().findIndex((k) => k !== null);
  });
  const byKey = computed(() => new Map(props.comments.list().map((c) => [c.key, c])));
  const focusRow = (i: number) => {
    focusedIndex.set(i);
    rows.get(i)?.focus();
  };
  const move = (from: number, by: 1 | -1) => {
    let i = from + by;
    while (i >= 0 && i < props.lines().length && keyAt(i) === null) i += by;
    if (i >= 0 && i < props.lines().length) focusRow(i);
  };
  effect(() => {
    if (!isRowFocused()) return;
    const offs = [
      keymap.bind("down", () => move(focusedIndex(), 1), { when: "notEditing", forFocus: true, repeat: true }),
      keymap.bind("up", () => move(focusedIndex(), -1), { when: "notEditing", forFocus: true, repeat: true }),
    ];
    cleanup(() => offs.forEach((off) => off()));
  });

  return (
    <Each of={props.lines()} key="index">
      {(line, index) => {
        const key = () => keyAt(index());
        const comment = () => byKey().get(key() ?? "");
        const isWriting = () => key() !== null && props.comments.draft()?.key === key();
        const open = () => {
          const k = key();
          if (k === null) return;
          batch(() => {
            openedHere.set(k);
            focusedIndex.set(index());
            props.comments.open(k, line());
          });
        };
        return (
          <View class="flex-col">
            <If when={key() !== null} else={<DiffLine locale={props.locale} line={line} />}>
              <View
                ref={(r: ViewRef) => rows.set(index(), r)}
                role="button"
                focusable={tabStop() === index()}
                accessibilityLabel={`${tr(props.locale(), "changes.comment")}: ${line()}`}
                class={`group relative border-l-2 focus-visible:ring-2 focus-visible:ring-ring ${
                  comment() ? "border-primary" : "border-transparent hover:border-primary/50"
                }`}
                onFocus={() =>
                  batch(() => {
                    focusedIndex.set(index());
                    isRowFocused.set(true);
                  })
                }
                onBlur={() => {
                  if (focusedIndex() === index()) isRowFocused.set(false);
                }}
                onPress={open}
              >
                <DiffLine locale={props.locale} line={line} />
                <If when={isDesktopPlatform()}>
                  <View class="absolute right-0 top-0 w-5 h-5 rounded bg-primary items-center justify-center opacity-0 group-hover:opacity-100">
                    <Icon name="plus" size={12} tone="primary-foreground" />
                  </View>
                </If>
              </View>
            </If>
            <If
              when={isWriting()}
              else={
                <If when={comment()}>
                  {(c) => (
                    <CommentNote
                      locale={props.locale}
                      comment={c}
                      onEdit={open}
                      onRemove={() => props.comments.remove(c().key)}
                    />
                  )}
                </If>
              }
            >
              <CommentInput
                locale={props.locale}
                comments={props.comments}
                autoFocus={openedHere() === key()}
                onClose={() => focusRow(index())}
              />
            </If>
          </View>
        );
      }}
    </Each>
  );
}

/** Comments whose line is gone from the diff, or not shown yet. */
function DetachedComments(props: { locale: () => Locale; shownCount: () => number; comments: DiffComments }) {
  const openedHere = signal<string | null>(null);
  const attached = computed(() => new Set(props.comments.keys().slice(0, props.shownCount())));
  const detached = computed((): LineComment[] => {
    const draft = props.comments.draft();
    const list = props.comments.list();
    const isNew = draft && !list.some((c) => c.key === draft.key);
    return (isNew ? [...list, draft] : list).filter((c) => !attached().has(c.key));
  });
  return (
    <Each of={detached()} key={(c) => c.key}>
      {(comment) => (
        <View class="mt-1 flex-col border-l-2 border-primary">
          <DiffLine locale={props.locale} line={() => comment().line} />
          <If
            when={props.comments.draft()?.key === comment().key}
            else={
              <CommentNote
                locale={props.locale}
                comment={comment}
                onEdit={() =>
                  batch(() => {
                    openedHere.set(comment().key);
                    props.comments.open(comment().key, comment().line);
                  })
                }
                onRemove={() => props.comments.remove(comment().key)}
              />
            }
          >
            <CommentInput
              locale={props.locale}
              comments={props.comments}
              autoFocus={openedHere() === comment().key}
              onClose={() => openedHere.set(null)}
            />
          </If>
        </View>
      )}
    </Each>
  );
}
