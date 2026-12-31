import { batch, cleanup, computed, effect, keyboardFrame, keymap, safeArea, Scroll, Text, untracked, View, signal, type ViewRef } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import { detectPlatform, isDesktopPlatform } from "../platform";
import { shortTime } from "../short-time";
import { matchMessage, type MessageMatch, searchThreadFiles } from "../storage";
import type { Session } from "../types";
import { Icon, type IconName } from "./Icon";
import { Z_LAYER } from "./ui/layers";

export interface CommandPaletteProps {
  t: () => UiStrings;
  locale: () => Locale;
  sessions: () => Session[];
  activeSessionId: () => string;
  /** `messageId` is the message that was found, unless only the title was. */
  onSelectSession: (id: string, messageId?: string) => void;
  /** Starts a new item from what was typed. */
  onHandOver?: (text: string) => void;
  onNewThread: () => void;
  onOpenModels: () => void;
  onToggleWeb: () => void;
  isWebSearchOn: () => boolean;
  onOpenSettings: () => void;
  /** Conversations the computer has beyond those searched here. */
  hiddenThreads?: () => number;
  /** Conversations with a request that waits for an answer. */
  waitingIds: () => readonly string[];
  hasTerminal: () => boolean;
  onOpenTerminal: () => void;
  onClose: () => void;
}

const SHOWN_HITS = 12;
const HAND_OVER = "hand-over";

interface SearchHit {
  session: Session;
  match?: MessageMatch;
}

function findHits(
  sessions: Session[],
  query: string,
  inMemory: Map<string, MessageMatch>,
  fromFiles: Record<string, MessageMatch>,
): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    const used = sessions.filter((s) => s.messagesLoaded === false || s.messages.length > 0);
    return used.slice(0, 8).map((session) => ({ session }));
  }
  const hits: SearchHit[] = [];
  for (const s of sessions) {
    const titleHit = s.title.toLowerCase().includes(q);
    const match = inMemory.get(s.id) ?? fromFiles[s.id];
    if (titleHit || match) {
      hits.push({ session: s, match });
    }
  }
  return hits;
}

export function CommandPalette(props: CommandPaletteProps) {
  const query = signal("");
  /** The row picked with the arrow keys, by its key: hits that turn up later move the rows. */
  const picked = signal<string | null>(null);
  /** Enter was pressed before the saved conversations were searched. */
  const opensWhenFound = signal(false);
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const fileHits = signal<Record<string, MessageMatch>>({});
  const searching = signal(false);
  /** Apart from `found`, which runs again for every file that matches: this reads all loaded text. */
  const inMemory = computed(() => {
    const matches = new Map<string, MessageMatch>();
    const q = query().trim().toLowerCase();
    if (!q) return matches;
    for (const s of props.sessions()) {
      const match = matchMessage(s.messages, q);
      if (match) matches.set(s.id, match);
    }
    return matches;
  });
  const found = computed(() => findHits(props.sessions(), query(), inMemory(), fileHits()));
  const hits = () => found().slice(0, SHOWN_HITS);
  const open = (hit: SearchHit) => {
    props.onSelectSession(hit.session.id, hit.match?.messageId);
    props.onClose();
  };

  // Older threads are only on disk
  effect(() => {
    const q = query().trim();
    let stale = false;
    cleanup(() => {
      stale = true;
    });
    batch(() => {
      opensWhenFound.set(false);
      fileHits.set({});
      searching.set(Boolean(q));
    });
    if (!q) return;
    const timer = setTimeout(() => {
      const sessions = untracked(props.sessions);
      void searchThreadFiles(sessions, q, () => stale, (id, match) => {
        fileHits.update((prev) => ({ ...prev, [id]: match }));
      }).finally(() => {
        if (!stale) searching.set(false);
      });
    }, 150);
    cleanup(() => clearTimeout(timer));
  });
  const desktop = isDesktopPlatform();
  const mod = detectPlatform() === "macos" ? "⌘" : "Ctrl+";
  const keys = (rest: string) => (desktop ? `${mod}${rest}` : "");

  const quickActions = (): Array<{
    id: string;
    icon: IconName;
    label: string;
    /** Its shortcut, or on the phone its state. */
    aside: string;
    run: () => void;
  }> => [
    {
      id: "new",
      icon: "plus",
      label: L("palette.actionNew"),
      aside: keys("N"),
      run: () => {
        props.onNewThread();
        props.onClose();
      },
    },
    ...(props.hasTerminal()
      ? [
          {
            id: "terminal",
            icon: "terminal" as const,
            label: L("terminal.goOn"),
            aside: "",
            run: () => {
              props.onClose();
              props.onOpenTerminal();
            },
          },
        ]
      : []),
    {
      id: "models",
      icon: "cpu",
      label: L("palette.actionModels"),
      aside: keys("⇧M"),
      run: () => {
        props.onClose();
        props.onOpenModels();
      },
    },
    {
      id: "web",
      icon: "plug",
      label: L(desktop ? "palette.actionWeb" : "composer.webSearchMenu"),
      aside: desktop ? keys("⇧W") : L(props.isWebSearchOn() ? "common.on" : "common.off"),
      run: () => {
        props.onToggleWeb();
        props.onClose();
      },
    },
    {
      id: "settings",
      icon: "settings",
      label: L("palette.actionSettings"),
      aside: keys(","),
      run: () => {
        props.onClose();
        props.onOpenSettings();
      },
    },
  ];

  const filteredActions = computed(() => {
    const q = query().trim().toLowerCase();
    const all = quickActions();
    if (!q) return all;
    return all.filter(
      (a) => a.label.toLowerCase().includes(q) || a.id.toLowerCase().includes(q),
    );
  });

  const handOverText = () => (props.onHandOver ? query().trim() : "");
  const handOver = () => {
    const text = handOverText();
    if (!text) return;
    props.onClose();
    props.onHandOver?.(text);
  };

  const rows = computed<Array<{ key: string; run: () => void }>>(() => {
    const actionRows = filteredActions().map((a) => ({ key: `action:${a.id}`, run: a.run }));
    const hitRows = hits().map((h) => ({ key: `hit:${h.session.id}`, run: () => open(h) }));
    return [
      ...(desktop ? [...actionRows, ...hitRows] : [...hitRows, ...actionRows]),
      ...(handOverText() ? [{ key: HAND_OVER, run: handOver }] : []),
    ];
  });
  const selected = computed(() => {
    const own = rows().find((r) => r.key === picked());
    if (own) return own;
    // No row looks chosen on the phone, so Enter there only takes the best match for what was typed
    if (!desktop && !query().trim()) return undefined;
    const first = rows()[0];
    // Until the search is over, a conversation may still be found
    const comesAfterHits = first?.key === HAND_OVER || (!desktop && hits().length === 0);
    return comesAfterHits && searching() ? undefined : first;
  });
  const isSelected = (key: string) => (desktop || picked() !== null) && selected()?.key === key;

  const activateSelected = () => {
    const row = selected();
    if (row) row.run();
    else if (searching()) opensWhenFound.set(true);
  };
  effect(() => {
    if (!opensWhenFound() || (searching() && !selected())) return;
    untracked(() => {
      opensWhenFound.set(false);
      selected()?.run();
    });
  });

  const tall = desktop ? "" : "min-h-11 ";
  const rowRefs = new Map<string, ViewRef>();
  const keepRef = (key: string) => (ref: ViewRef | null) => {
    if (ref) rowRefs.set(key, ref);
    else rowRefs.delete(key);
  };
  const step = (by: 1 | -1) => {
    const all = rows();
    if (all.length === 0) return;
    const at = all.findIndex((r) => r.key === selected()?.key);
    const next = all[at < 0 ? (by === 1 ? 0 : all.length - 1) : (at + by + all.length) % all.length];
    // Whoever goes on choosing opens the row with another Enter
    opensWhenFound.set(false);
    picked.set(next.key);
    rowRefs.get(next.key)?.reveal({ vertical: "nearest", animated: false });
  };

  effect(() => {
    const offs = [
      keymap.bind("down", () => step(1), { when: "always", overFocused: true }),
      keymap.bind("up", () => step(-1), { when: "always", overFocused: true }),
    ];
    cleanup(() => offs.forEach((off) => off()));
  });

  const actionList = () => (
    <If when={filteredActions().length > 0}>
      <View class={desktop ? "mb-3" : "mt-3"}>
        <Text class="px-2.5 py-1 text-xs font-medium text-muted-foreground">
          {L("palette.quickActions")}
        </Text>
        <Each of={filteredActions()} key={(a) => a.id}>
          {(act) => (
            <View
              ref={keepRef(`action:${act().id}`)}
              role="button"
              class={`${tall}px-3 py-2 rounded-xl active:scale-95 flex-row items-center justify-between gap-2.5 transition-all duration-150 ${
                isSelected(`action:${act().id}`) ? "bg-muted ring-1 ring-ring" : "hover:bg-muted/80"
              }`}
              onPress={act().run}
            >
              <View class="flex-1 min-w-0 flex-row items-center gap-2.5">
                <Icon name={act().icon} size={14} tone="muted" />
                <Text class="flex-1 min-w-0 text-sm text-foreground">{act().label}</Text>
              </View>
              <If when={Boolean(act().aside)}>
                <Text class="text-xs text-muted-foreground">{act().aside}</Text>
              </If>
            </View>
          )}
        </Each>
      </View>
    </If>
  );

  return (
    <View
      class={`absolute inset-0 items-center ${desktop ? "justify-center p-6" : "justify-start px-3"}`}
      style={{
        zIndex: Z_LAYER.PALETTE,
        paddingTop: desktop ? 24 : Math.max(safeArea().top + 12, 24),
        paddingBottom: Math.max(keyboardFrame().height + 12, safeArea().bottom, 16),
      }}
    >
      <View
        role="button"
        focusable={false}
        accessibilityLabel={L("a11y.closeCommandPalette")}
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.35)" }}
        onPress={props.onClose}
      />
      <View
        role="dialog"
        accessibilityLabel={L(desktop ? "palette.placeholder" : "palette.placeholderPhone")}
        focusable={false}
        accessible={false}
        class={`w-full max-w-xl ${desktop ? "h-96" : "h-full"} max-h-full rounded-2xl bg-background border border-border shadow-2xl overflow-hidden flex-col`}
        onPress={() => {}}
      >
        {/* Top Spotlight-style Search Input */}
        <View class="px-4 py-3.5 border-b border-border flex-row items-center gap-2.5">
          <Icon name="search" size={16} tone="muted" />
          <Input
            autoFocus
            accessibilityLabel={L(desktop ? "palette.placeholder" : "palette.placeholderPhone")}
            class="flex-1 min-w-0 text-sm text-foreground bg-transparent border-0 placeholder:text-muted-foreground"
            placeholder={L(desktop ? "palette.placeholder" : "palette.placeholderPhone")}
            value={query()}
            onChange={(e) => {
              query.set(e.value);
              picked.set(null);
            }}
            onSubmit={activateSelected}
          />
          <View
            role="button"
            accessibilityLabel={desktop ? undefined : L("common.close")}
            class={desktop ? "px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80" : "w-11 h-11 -my-3 -mr-3 items-center justify-center"}
            onPress={() => {
              if (query().trim()) {
                query.set("");
                picked.set(null);
              } else {
                props.onClose();
              }
            }}
          >
            <Text class={`${desktop ? "text-xs" : "text-lg"} text-muted-foreground`}>{desktop ? "Esc" : "×"}</Text>
          </View>
        </View>

        <Scroll keyboardShouldPersistTaps="handled" class="flex-1" contentClass="p-2.5">
          <If when={desktop}>{actionList()}</If>

          {/* Matching Threads + Body Snippets */}
          <View>
            <If when={Boolean(query().trim()) || hits().length > 0}>
              <Text class="px-2.5 py-1 text-xs font-medium text-muted-foreground">
                {query().trim()
                  ? L("palette.matchingThreads", { count: found().length })
                  : L("palette.recentThreads")}
              </Text>
            </If>
            <If
              when={hits().length > 0}
              else={
                <If when={filteredActions().length === 0 && !handOverText()}>
                  <If when={!searching()}>
                    <View class="px-3 py-8 items-center">
                      <Text class="text-sm text-muted-foreground">{L("palette.noMatches")}</Text>
                    </View>
                  </If>
                </If>
              }
            >
              <Each of={hits()} key={(h) => h.session.id}>
                {(hit) => {
                  const isCurrent = () => hit().session.id === props.activeSessionId();
                  return (
                    <View
                      ref={keepRef(`hit:${hit().session.id}`)}
                      role="button"
                      class={`${tall}px-3 py-2 mb-0.5 rounded-xl flex-col justify-center gap-0.5 active:scale-95 transition-all duration-150 ${
                        isSelected(`hit:${hit().session.id}`)
                          ? "bg-muted ring-1 ring-ring"
                          : desktop && isCurrent()
                            ? "bg-muted/60"
                            : "hover:bg-muted/70"
                      }`}
                      onPress={() => open(hit())}
                    >
                      <View class="flex-row items-center gap-2.5">
                        <Text
                          class="flex-1 min-w-0 text-sm font-medium text-foreground"
                          style={{ numberOfLines: 1 }}
                        >
                          {hit().session.title}
                        </Text>
                        <If
                          when={props.waitingIds().includes(hit().session.id)}
                          else={
                            <If when={Boolean(hit().session.updatedAt)}>
                              <Text class="text-xs text-muted-foreground shrink-0">
                                {shortTime(hit().session.updatedAt ?? 0, props.locale())}
                              </Text>
                            </If>
                          }
                        >
                          <Text class="text-xs text-amber-700 dark:text-amber-400 shrink-0">
                            {L("mobileHub.sidebarNeedsApproval")}
                          </Text>
                        </If>
                      </View>
                      <If when={Boolean(hit().match)}>
                        <Text
                          class="text-xs text-muted-foreground leading-4"
                          style={{ numberOfLines: 2 }}
                        >
                          {hit().match?.excerpt ?? ""}
                        </Text>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </If>
            <If when={searching()}>
              <Text class="px-3 py-1.5 text-xs text-muted-foreground">{L("palette.searching")}</Text>
            </If>
            <If when={Boolean(query().trim()) && !searching() && (props.hiddenThreads?.() ?? 0) > 0}>
              <Text class="px-3 py-1.5 text-xs leading-5 text-muted-foreground">
                {L("sidebar.moreOnComputer", { count: props.hiddenThreads?.() ?? 0 })}
              </Text>
            </If>
            <If when={found().length > hits().length}>
              <Text class="px-3 py-1.5 text-xs text-muted-foreground">
                {L("palette.moreFound", { count: found().length - hits().length })}
              </Text>
            </If>
          </View>
          <If when={!desktop}>{actionList()}</If>
          <If when={Boolean(handOverText())}>
            <View
              ref={keepRef(HAND_OVER)}
              role="button"
              class={`${tall}mt-2 px-3 py-2 rounded-xl flex-row items-center gap-2.5 active:scale-95 transition-all duration-150 ${
                isSelected(HAND_OVER) ? "bg-muted ring-1 ring-ring" : "hover:bg-muted/70"
              }`}
              onPress={handOver}
            >
              <Icon name="arrow-up" size={14} tone="muted" />
              <Text class="flex-1 text-sm text-foreground" style={{ numberOfLines: 1 }}>
                {L("task.handOver", { text: handOverText() })}
              </Text>
            </View>
          </If>
        </Scroll>
        <If when={desktop}>
          <View class="px-4 py-2 border-t border-border/60 bg-secondary/40 flex-row items-center justify-between">
            <Text class="text-xs text-muted-foreground">
              {L("palette.hintDesktop")}
            </Text>
            <Text class="text-xs text-muted-foreground">
              {L("palette.itemCount", { count: rows().length })}
            </Text>
          </View>
        </If>
      </View>
    </View>
  );
}
