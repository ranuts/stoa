import { Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { SectionLabel } from "./shared";

const SHORTCUT_ROWS: ReadonlyArray<readonly [I18nKey, string]> = [
  ["shortcuts.newThread", "⌘N"],
  ["shortcuts.search", "⌘K"],
  ["shortcuts.focusInput", "⌘L / ⌘/"],
  ["shortcuts.settings", "⌘,"],
  ["shortcuts.models", "⌘⇧M"],
  ["shortcuts.toggleSidebar", "⌘\\"],
  ["shortcuts.copyLastReply", "⌘⇧C"],
  ["shortcuts.deleteThread", "⌘⌫"],
  ["shortcuts.toggleThinking", "⌘T"],
  ["shortcuts.toggleWeb", "⌘⇧W"],
];

export function ShortcutsCard(props: { locale: () => Locale; isMac?: boolean }) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const fmt = (combo: string) =>
    props.isMac === false ? combo.replaceAll("⌘", "Ctrl+").replaceAll("⇧", "Shift+") : combo;

  return (
    <View class="flex-col gap-1.5">
      <SectionLabel title={L("shortcuts.title")} />
      <View class="rounded-xl bg-card border border-border/80 px-4 py-2 flex-col">
        {SHORTCUT_ROWS.map(([key, combo], idx) => (
          <View
            class={`py-1.5 flex-row items-center justify-between ${
              idx > 0 ? "border-t border-border/60" : ""
            }`}
          >
            <Text class="text-[12.5px] text-foreground">{L(key)}</Text>
            <Text class="text-[11px] font-medium text-muted-foreground px-1.5 py-0.5 rounded-[5px] bg-secondary">
              {fmt(combo)}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}
