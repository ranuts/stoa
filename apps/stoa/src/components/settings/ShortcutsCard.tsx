import { Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { formatShortcut } from "../../platform";
import { SectionLabel, SettingsGroup } from "./shared";

const SHORTCUT_ROWS: ReadonlyArray<readonly [I18nKey, string]> = [
  ["shortcuts.newThread", "⌘N"],
  ["shortcuts.search", "⌘K"],
  ["shortcuts.nextThread", "⌃Tab"],
  ["shortcuts.prevThread", "⌃⇧Tab"],
  ["shortcuts.focusInput", "⌘L"],
  ["shortcuts.quickModelPicker", "⌘⇧L"],
  ["shortcuts.settings", "⌘,"],
  ["shortcuts.models", "⌘⇧M"],
  ["shortcuts.chooseWorkspace", "⌘O"],
  ["shortcuts.toggleSidebar", "⌘\\"],
  ["shortcuts.toggleWorkspaceDock", "⌘⇧B"],
  ["desktopShell.terminalTab", "⌘J"],
  ["desktopShell.newWindow", "⌘⇧N"],
  ["shortcuts.copyLastReply", "⌘⇧C"],
  ["shortcuts.deleteThread", "⌘⌫"],
  ["shortcuts.toggleThinking", "⌘T"],
  ["shortcuts.toggleWeb", "⌘⇧W"],
  ["shortcuts.showAll", "⌘/"],
];

export function ShortcutsCard(props: { locale: () => Locale; isMac?: boolean }) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const fmt = (combo: string) =>
    formatShortcut(combo, props.isMac === false ? "windows" : "macos");

  return (
    <View class="flex-col gap-1.5">
      <SectionLabel id="shortcuts.title" title={L("shortcuts.title")} />
      <SettingsGroup class="flex-col">
        {SHORTCUT_ROWS.map(([key, combo], idx) => (
          <View
            class={`py-2.5 flex-row items-center justify-between ${
              idx > 0 ? "border-t border-border/60" : ""
            }`}
          >
            <Text class="text-sm text-foreground">{L(key)}</Text>
            <Text class="text-xs font-medium text-muted-foreground px-1.5 py-0.5 rounded-md bg-muted border border-border">
              {fmt(combo)}
            </Text>
          </View>
        ))}
      </SettingsGroup>
    </View>
  );
}
