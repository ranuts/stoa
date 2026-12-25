import { cleanup, effect, keyboardFrame, keymap, safeArea, Scroll, Text, View, signal } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale, type UiStrings } from "../i18n";
import { isDesktopPlatform } from "../platform";
import type { Session } from "../types";
import { Icon, type IconName } from "./Icon";

export interface CommandPaletteProps {
  t: () => UiStrings;
  locale: () => Locale;
  sessions: () => Session[];
  activeSessionId: () => string;
  onSelectSession: (id: string) => void;
  onNewThread: () => void;
  onOpenModels: () => void;
  onToggleWeb: () => void;
  onOpenSettings: () => void;
  onClose: () => void;
}

interface SearchHit {
  session: Session;
  snippet?: string;
}

function findHits(sessions: Session[], query: string): SearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return sessions.slice(0, 8).map((session) => ({ session }));
  }
  const hits: SearchHit[] = [];
  for (const s of sessions) {
    const titleHit = s.title.toLowerCase().includes(q);
    let snippet: string | undefined;
    for (const m of s.messages) {
      const idx = m.content.toLowerCase().indexOf(q);
      if (idx !== -1) {
        const start = Math.max(0, idx - 36);
        const end = Math.min(m.content.length, idx + q.length + 72);
        const raw = m.content.slice(start, end).replace(/\s+/g, " ").trim();
        snippet = `${start > 0 ? "…" : ""}${raw}${end < m.content.length ? "…" : ""}`;
        break;
      }
    }
    if (titleHit || snippet) {
      hits.push({ session: s, snippet });
    }
  }
  return hits.slice(0, 12);
}

export function CommandPalette(props: CommandPaletteProps) {
  const query = signal("");
  const selectedIdx = signal(0);
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const hits = () => findHits(props.sessions(), query());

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
      shortcut: "⌘N",
      run: () => {
        props.onNewThread();
        props.onClose();
      },
    },
    {
      id: "models",
      icon: "cpu",
      label: L("palette.actionModels"),
      shortcut: "⌘⇧M",
      run: () => {
        props.onClose();
        props.onOpenModels();
      },
    },
    {
      id: "web",
      icon: "plug",
      label: L("palette.actionWeb"),
      shortcut: "⌘⇧W",
      run: () => {
        props.onToggleWeb();
        props.onClose();
      },
    },
    {
      id: "settings",
      icon: "settings",
      label: L("palette.actionSettings"),
      shortcut: "⌘,",
      run: () => {
        props.onClose();
        props.onOpenSettings();
      },
    },
  ];

  const filteredActions = () => {
    const q = query().trim().toLowerCase();
    const all = quickActions();
    if (!q) return all;
    return all.filter(
      (a) => a.label.toLowerCase().includes(q) || a.id.toLowerCase().includes(q),
    );
  };

  const actionOffset = () => filteredActions().length;
  const totalCount = () => actionOffset() + hits().length;

  const activateSelected = () => {
    const idx = selectedIdx();
    const offset = actionOffset();
    if (offset > 0 && idx < offset) {
      filteredActions()[idx]?.run();
      return;
    }
    const targetHit = hits()[idx - offset] ?? hits()[0];
    if (targetHit) {
      props.onSelectSession(targetHit.session.id);
      props.onClose();
    }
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
        zIndex: 80,
        paddingTop: desktop ? 24 : Math.max(safeArea().top + 12, 24),
        paddingBottom: Math.max(keyboardFrame().height, safeArea().bottom, 16),
      }}
    >
      <View
        role="button"
        focusable={false}
        accessibilityLabel="Close Command Palette"
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.28)" }}
        onPress={props.onClose}
      />
      <View class="w-[560px] max-w-full h-[420px] max-h-full rounded-[16px] bg-background border border-border shadow-2xl overflow-hidden flex-col">
        {/* Top Spotlight-style Search Input */}
        <View class="px-4 py-3.5 border-b border-border flex-row items-center gap-2.5">
          <Icon name="search" size={16} tone="muted" />
          <Input
            autoFocus
            class="flex-1 text-[14px] text-foreground bg-transparent border-0"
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
            class="px-2 py-0.5 rounded-[6px] bg-muted hover:bg-muted/80"
            onPress={() => {
              if (query().trim()) {
                query.set("");
                selectedIdx.set(0);
              } else {
                props.onClose();
              }
            }}
          >
            <Text class="text-[11px] text-muted-foreground">Esc</Text>
          </View>
        </View>

        <Scroll class="flex-1" contentClass="p-2.5">
          {/* Quick Actions (filtered alongside threads) */}
          <If when={filteredActions().length > 0}>
            <View class="mb-3">
              <Text class="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
                {L("palette.quickActions")}
              </Text>
              <Each of={filteredActions()} key={(a) => a.id}>
                {(act, idx) => (
                  <View
                    role="button"
                    class={`px-3 py-2 rounded-[10px] active:scale-[0.99] flex-row items-center justify-between gap-2.5 transition-all duration-150 ${
                      selectedIdx() === idx() ? "bg-muted ring-1 ring-ring/50" : "hover:bg-muted/80"
                    }`}
                    onPress={act().run}
                  >
                    <View class="flex-row items-center gap-2.5">
                      <Icon name={act().icon} size={14} tone="muted" />
                      <Text class="text-[13px] text-foreground">{act().label}</Text>
                    </View>
                    <Text class="text-[11px] text-muted-foreground">{act().shortcut}</Text>
                  </View>
                )}
              </Each>
            </View>
          </If>

          {/* Matching Threads + Body Snippets */}
          <View>
            <Text class="px-2.5 py-1 text-[11px] font-medium text-muted-foreground">
              {query().trim()
                ? L("palette.matchingThreads", { count: hits().length })
                : L("palette.recentThreads")}
            </Text>
            <If
              when={hits().length > 0}
              else={
                <If when={filteredActions().length === 0}>
                  <View class="px-3 py-8 items-center">
                    <Text class="text-[12.5px] text-muted-foreground">
                      {L("palette.noMatches")}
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
                      class={`px-3 py-2 mb-0.5 rounded-[10px] flex-col gap-0.5 active:scale-[0.99] transition-all duration-150 ${
                        isSelected()
                          ? "bg-muted ring-1 ring-ring/50"
                          : isCurrent()
                            ? "bg-muted/60"
                            : "hover:bg-muted/70"
                      }`}
                      onPress={() => {
                        props.onSelectSession(hit().session.id);
                        props.onClose();
                      }}
                    >
                      <Text
                        class="text-[13px] font-medium text-foreground"
                        style={{ numberOfLines: 1 }}
                      >
                        {hit().session.title}
                      </Text>
                      <If when={Boolean(hit().snippet)}>
                        <Text
                          class="text-[12px] text-muted-foreground leading-[17px]"
                          style={{ numberOfLines: 2 }}
                        >
                          {hit().snippet ?? ""}
                        </Text>
                      </If>
                    </View>
                  );
                }}
              </Each>
            </If>
          </View>
        </Scroll>
        <View class="px-4 py-2 border-t border-border/60 bg-secondary/40 flex-row items-center justify-between">
          <Text class="text-[11px] text-muted-foreground/80">
            {desktop
              ? props.locale() === "zh"
                ? "↑↓ 选择 · ↵ 打开 · Esc 关闭"
                : "↑↓ Navigate · ↵ Open · Esc Close"
              : props.locale() === "zh"
                ? "点击条目跳转"
                : "Tap an item to open"}
          </Text>
          <Text class="text-[11px] text-muted-foreground/70">
            {props.locale() === "zh" ? `${totalCount()} 项` : `${totalCount()} items`}
          </Text>
        </View>
      </View>
    </View>
  );
}
