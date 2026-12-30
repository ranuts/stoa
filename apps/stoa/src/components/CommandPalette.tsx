import { batch, cleanup, computed, effect, keyboardFrame, keymap, safeArea, Scroll, Text, untracked, View, signal } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import { detectPlatform, isDesktopPlatform } from "../platform";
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
  onClose: () => void;
}

const SHOWN_HITS = 12;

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
  const selectedIdx = signal(0);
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

  const actionOffset = () => filteredActions().length;
  const handOverText = () => (props.onHandOver ? query().trim() : "");
  const totalCount = () => actionOffset() + hits().length + (handOverText() ? 1 : 0);
  const handOver = () => {
    const text = handOverText();
    if (!text) return;
    props.onClose();
    props.onHandOver?.(text);
  };

  const activateSelected = () => {
    const idx = selectedIdx();
    const offset = actionOffset();
    if (offset > 0 && idx < offset) {
      filteredActions()[idx]?.run();
      return;
    }
    if (handOverText() && idx - offset >= hits().length) {
      handOver();
      return;
    }
    const targetHit = hits()[idx - offset] ?? hits()[0];
    if (targetHit) open(targetHit);
  };

  const desktop = isDesktopPlatform();

  effect(() => {
    const offDown = keymap.bind(
      "down",
      () => {
        const total = totalCount();
        if (total > 0) selectedIdx.set((selectedIdx() + 1) % total);
      },
      { when: "always", overFocused: true },
    );
    const offUp = keymap.bind(
      "up",
      () => {
        const total = totalCount();
        if (total > 0) selectedIdx.set((selectedIdx() - 1 + total) % total);
      },
      { when: "always", overFocused: true },
    );
    cleanup(() => {
      offDown();
      offUp();
    });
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
              selectedIdx.set(0);
            }}
            onSubmit={activateSelected}
          />
          <View
            role="button"
            class="px-2 py-0.5 rounded-md bg-muted hover:bg-muted/80"
            onPress={() => {
              if (query().trim()) {
                query.set("");
                selectedIdx.set(0);
              } else {
                props.onClose();
              }
            }}
          >
            <Text class="text-xs text-muted-foreground">Esc</Text>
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
                {(act, idx) => (
                  <View
                    role="button"
                    class={`px-3 py-2 rounded-xl active:scale-95 flex-row items-center justify-between gap-2.5 transition-all duration-150 ${
                      selectedIdx() === idx() ? "bg-muted ring-1 ring-ring/50" : "hover:bg-muted/80"
                    }`}
                    onPress={act().run}
                  >
                    <View class="flex-row items-center gap-2.5">
                      <Icon name={act().icon} size={14} tone="muted" />
                      <Text class="text-sm text-foreground">{act().label}</Text>
                    </View>
                    <Text class="text-xs text-muted-foreground">{act().shortcut}</Text>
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
                  <View class="px-3 py-8 items-center">
                    <Text class="text-sm text-muted-foreground">
                      {L(searching() ? "palette.searching" : "palette.noMatches")}
                    </Text>
                  </View>
                </If>
              }
            >
              <Each of={hits()} key={(h) => h.session.id}>
                {(hit, hitIdx) => {
                  const isCurrent = () => hit().session.id === props.activeSessionId();
                  const isSelected = () => selectedIdx() === actionOffset() + hitIdx();
                  return (
                    <View
                      role="button"
                      class={`px-3 py-2 mb-0.5 rounded-xl flex-col gap-0.5 active:scale-95 transition-all duration-150 ${
                        isSelected()
                          ? "bg-muted ring-1 ring-ring/50"
                          : isCurrent()
                            ? "bg-muted/60"
                            : "hover:bg-muted/70"
                      }`}
                      onPress={() => open(hit())}
                    >
                      <Text
                        class="text-sm font-medium text-foreground"
                        style={{ numberOfLines: 1 }}
                      >
                        {hit().session.title}
                      </Text>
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
            <If when={found().length > hits().length}>
              <Text class="px-3 py-1.5 text-xs text-muted-foreground">
                {L("palette.moreFound", { count: found().length - hits().length })}
              </Text>
            </If>
          </View>
          <If when={Boolean(handOverText())}>
            <View
              role="button"
              class={`mt-2 px-3 py-2 rounded-xl flex-row items-center gap-2.5 active:scale-95 transition-all duration-150 ${
                selectedIdx() === totalCount() - 1 ? "bg-muted ring-1 ring-ring/50" : "hover:bg-muted/70"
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
            {L("palette.itemCount", { count: totalCount() })}
          </Text>
        </View>
      </View>
    </View>
  );
}
