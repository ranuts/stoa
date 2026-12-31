import type { TerminalSessionList } from "@stoa/core/protocol";
import { cleanup, computed, effect, keyboardFrame, keymap, Scroll, signal, Text, View, type Signal } from "nsh";
import { Input } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
import { isMobilePlatform } from "../platform";
import { shortTime } from "../short-time";
import { BottomSheet } from "./ui/BottomSheet";
import { OverlayModal } from "./ui/OverlayModal";

const SHOWN = 40;
/** Fewer are seen at a glance, so a phone shows them without a filter, in a page as low as they are. */
const FEW = 8;

export interface TerminalSessionsProps {
  locale: () => Locale;
  open: () => boolean;
  sessions: () => TerminalSessionList;
  /** The one that is being read. */
  openingId: () => string | null;
  onPick: (id: string) => void;
  onRetry: () => void;
  onClose: () => void;
}

/** Lists the conversations held with command-line programs in the terminal, to go on with one here. */
export function TerminalSessions(props: TerminalSessionsProps) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const query = signal("");
  // A filter in use stays, also when a newer list is short
  const isLong = () => props.sessions().list.length > FEW || query() !== "";
  effect(() => {
    if (!props.open()) query.set("");
  });
  if (isMobilePlatform()) {
    return (
      <BottomSheet
        open={props.open}
        onClose={props.onClose}
        closeLabel={L("common.close")}
        titleLabel={() => L("terminal.title")}
        sheetClass={`w-full rounded-t-3xl bg-card border-t border-border px-3 pt-2.5 flex-col gap-2 ${
          isLong() ? "h-11/12" : "max-h-11/12"
        }`}
      >
        <TerminalList {...props} query={query} isLong={isLong} />
      </BottomSheet>
    );
  }
  return (
    <OverlayModal open={props.open} containerClass="p-6" dismissLabel={L("common.close")} onDismiss={props.onClose}>
      <View
        role="dialog"
        focusable={false}
        accessible={false}
        accessibilityLabel={L("terminal.title")}
        class="w-full max-w-xl h-3/4 max-h-full p-3 rounded-2xl bg-background border border-border shadow-2xl overflow-hidden flex-col gap-2"
        onPress={() => {}}
      >
        <TerminalList {...props} query={query} isLong={isLong} />
      </View>
    </OverlayModal>
  );
}

const folderName = (path: string) => path.split(/[/\\]/).filter(Boolean).pop() ?? path;

function TerminalList(props: TerminalSessionsProps & { query: Signal<string>; isLong: () => boolean }) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const isPhone = isMobilePlatform();
  const { query } = props;
  const isLong = () => !isPhone || props.isLong();
  const found = computed(() => {
    const words = query().trim().toLowerCase();
    const { list } = props.sessions();
    return words ? list.filter((s) => `${s.title}\n${s.folder}`.toLowerCase().includes(words)) : list;
  });
  const shown = () => found().slice(0, SHOWN);
  const state = () => props.sessions().state;
  effect(() => {
    cleanup(keymap.bind("escape", props.onClose, { when: "always", overFocused: true }));
  });

  return (
    <View
      class={`${isLong() ? "flex-1" : "shrink min-h-0"} flex-col gap-2`}
      style={isPhone ? { paddingBottom: keyboardFrame().height } : {}}
    >
      <View class="px-2 pt-1 flex-col gap-0.5">
        <Text class="text-base font-medium text-foreground">{L("terminal.title")}</Text>
        <Text class="text-xs leading-5 text-muted-foreground">{L("terminal.desc")}</Text>
      </View>
      <If when={isLong()}>
      <Input
        autoFocus={!isPhone}
        accessibilityLabel={L("terminal.filter")}
        class={`w-full px-3 rounded-xl bg-muted/60 text-foreground placeholder:text-muted-foreground ${
          isPhone ? "h-11 text-base" : "h-9 text-sm"
        }`}
        placeholder={L("terminal.filter")}
        value={query()}
        onChange={(e) => query.set(e.value)}
      />
      </If>
      <Scroll
        class={isLong() ? "flex-1" : "shrink"}
        contentClass="pb-4 flex-col"
        keyboardShouldPersistTaps="handled"
      >
        <Each of={shown()} key={(s) => s.id}>
          {(s) => (
            <View
              role="button"
              accessibilityState={{ busy: props.openingId() === s().id }}
              class="min-h-12 px-2 py-2 rounded-xl flex-row items-center gap-3 hover:bg-muted/70 active:bg-muted transition-colors focus-visible:ring-2 focus-visible:ring-ring"
              onPress={() => {
                if (props.openingId() === null) props.onPick(s().id);
              }}
            >
              <View class="flex-1 min-w-0 flex-col">
                <Text class={`${isPhone ? "text-base" : "text-sm"} text-foreground`} style={{ numberOfLines: 1 }}>
                  {s().title || L("terminal.untitled")}
                </Text>
                <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                  {props.openingId() === s().id
                    ? L("terminal.opening")
                    : `${folderName(s().folder)} · ${s().program}`}
                </Text>
              </View>
              <Text class="shrink-0 text-xs text-muted-foreground">{shortTime(s().updatedAt, props.locale())}</Text>
            </View>
          )}
        </Each>
        <If when={found().length > SHOWN}>
          <Text class="px-2 py-2 text-xs text-muted-foreground">
            {L("palette.moreFound", { count: found().length - SHOWN })}
          </Text>
        </If>
        <If when={found().length === 0}>
          <View class="py-10 items-center gap-3">
            <Text class="text-sm text-muted-foreground text-center">
              {state() === "loading" || state() === "idle"
                ? L("terminal.loading")
                : state() === "failed"
                  ? L("terminal.listFailed")
                  : L("terminal.none")}
            </Text>
            <If when={state() === "failed"}>
              <View
                role="button"
                class={`${isPhone ? "h-11 px-5" : "h-8 px-3"} rounded-lg bg-secondary border border-border items-center justify-center active:bg-muted`}
                onPress={props.onRetry}
              >
                <Text class="text-sm text-foreground">{L("task.retry")}</Text>
              </View>
            </If>
          </View>
        </If>
      </Scroll>
    </View>
  );
}
