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
  onOpenSettings: () => void;
  /** Conversations the computer has beyond those searched here. */
  hiddenThreads?: () => number;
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

function findHits(sessions: Session[], query: string, fromFiles: Record<string, MessageMatch>): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    const used = sessions.filter((s) => s.messagesLoaded === false || s.messages.length > 0);
    return used.slice(0, 8).map((session) => ({ session }));
  }
  const hits: SearchHit[] = [];
  for (const s of sessions) {
    const titleHit = s.title.toLowerCase().includes(q);
    const match = matchMessage(s.messages, q) ?? fromFiles[s.id];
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
  const found = computed(() => findHits(props.sessions(), query(), fileHits()));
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
  const mod = detectPlatform() === "macos" ? "⌘" : "Ctrl+";

  const quickActions = (): Array<{
    id: string;
    icon: IconName;
    label: string;
    shortcut: string;
    run: () => void;
  }> => [
    {
      id: "new",
      icon: "plus",
      label: L("palette.actionNew"),
      shortcut: `${mod}N`,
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
            shortcut: "",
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
      shortcut: `${mod}⇧M`,
      run: () => {
        props.onClose();
        props.onOpenModels();
      },
    },
    {
      id: "web",
      icon: "plug",
      label: L("palette.actionWeb"),
      shortcut: `${mod}⇧W`,
      run: () => {
        props.onToggleWeb();
        props.onClose();
      },
    },
    {
      id: "settings",
      icon: "settings",
      label: L("palette.actionSettings"),
      shortcut: `${mod},`,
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

  const rows = computed<Array<{ key: string; run: () => void }>>(() => [
    ...filteredActions().map((a) => ({ key: `action:${a.id}`, run: a.run })),
    ...hits().map((h) => ({ key: `hit:${h.session.id}`, run: () => open(h) })),
    ...(handOverText() ? [{ key: HAND_OVER, run: handOver }] : []),
  ]);
  const selected = computed(() => {
    const own = rows().find((r) => r.key === picked());
    if (own) return own;
    const first = rows()[0];
    // Until the search is over, a conversation may still be found
    return first?.key === HAND_OVER && searching() ? undefined : first;
  });
  const isSelected = (key: string) => selected()?.key === key;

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

  const desktop = isDesktopPlatform();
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

  return (
    <View
      class={`absolute inset-0 items-center ${desktop ? "justify-center p-6" : "justify-start px-3"}`}
      style={{
        zIndex: Z_LAYER.PALETTE,
        paddingTop: desktop ? 24 : Math.max(safeArea().top + 12, 24),
        paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom, 16),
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
        focusable={false}
        class="w-full max-w-xl h-96 max-h-full rounded-2xl bg-background border border-border shadow-2xl overflow-hidden flex-col"
        onPress={() => {}}
      >
        {/* Top Spotlight-style Search Input */}
        <View class="px-4 py-3.5 border-b border-border flex-row items-center gap-2.5">
          <Icon name="search" size={16} tone="muted" />
          <Input
            autoFocus
            class="flex-1 text-sm text-foreground bg-transparent border-0 placeholder:text-muted-foreground"
            placeholder={L("palette.placeholder")}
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

        <Scroll class="flex-1" contentClass="p-2.5">
          {/* Quick Actions (filtered alongside threads) */}
          <If when={filteredActions().length > 0}>
            <View class="mb-3">
              <Text class="px-2.5 py-1 text-xs font-medium text-muted-foreground">
                {L("palette.quickActions")}
              </Text>
              <Each of={filteredActions()} key={(a) => a.id}>
                {(act) => (
                  <View
                    ref={keepRef(`action:${act().id}`)}
                    role="button"
                    class={`${tall}px-3 py-2 rounded-xl active:scale-95 flex-row items-center justify-between gap-2.5 transition-all duration-150 ${
                      isSelected(`action:${act().id}`) ? "bg-muted ring-1 ring-ring/50" : "hover:bg-muted/80"
                    }`}
                    onPress={act().run}
                  >
                    <View class="flex-row items-center gap-2.5">
                      <Icon name={act().icon} size={14} tone="muted" />
                      <Text class="text-sm text-foreground">{act().label}</Text>
                    </View>
                    <If when={desktop}>
                      <Text class="text-xs text-muted-foreground">{act().shortcut}</Text>
                    </If>
                  </View>
                )}
              </Each>
            </View>
          </If>

          {/* Matching Threads + Body Snippets */}
          <View>
            <Text class="px-2.5 py-1 text-xs font-medium text-muted-foreground">
              {query().trim()
                ? L("palette.matchingThreads", { count: found().length })
                : L("palette.recentThreads")}
            </Text>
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
                          ? "bg-muted ring-1 ring-ring/50"
                          : isCurrent()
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
                        <If when={Boolean(hit().session.updatedAt)}>
                          <Text class="text-xs text-muted-foreground shrink-0">
                            {shortTime(hit().session.updatedAt ?? 0, props.locale())}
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
          <If when={Boolean(handOverText())}>
            <View
              ref={keepRef(HAND_OVER)}
              role="button"
              class={`${tall}mt-2 px-3 py-2 rounded-xl flex-row items-center gap-2.5 active:scale-95 transition-all duration-150 ${
                isSelected(HAND_OVER) ? "bg-muted ring-1 ring-ring/50" : "hover:bg-muted/70"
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
        <View class="px-4 py-2 border-t border-border/60 bg-secondary/40 flex-row items-center justify-between">
          <Text class="text-xs text-muted-foreground/80">
            {desktop ? L("palette.hintDesktop") : L("palette.hintMobile")}
          </Text>
          <Text class="text-xs text-muted-foreground/70">
            {L("palette.itemCount", { count: rows().length })}
          </Text>
        </View>
      </View>
    </View>
  );
}
