import { Text, View } from "nsh";
import { Menu } from "nsh/desktop";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { friendlyModelName } from "../../inference/model-names";
import { Icon } from "../Icon";

type PermissionMode = "ask" | "readonly" | "auto";

export interface TaskControlsProps {
  locale: () => Locale;
  autoRoute: () => boolean;
  modelLabel: () => string;
  permissionMode: () => PermissionMode;
  webSearchEnabled: () => boolean;
  enableThinking: () => boolean;
  onRunAuto: () => void;
  onPickModel: () => void;
  onSetPermissionMode: (mode: PermissionMode) => void;
  onToggleWebSearch: () => void;
  onToggleThinking: () => void;
}

/** One button for where an item runs and how freely, with every choice in its menu. */
export function TaskControls(props: TaskControlsProps) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const where = () => (props.autoRoute() ? L("task.runsAuto") : friendlyModelName(props.modelLabel()));
  const extras = () =>
    [
      props.webSearchEnabled() ? L("task.webTag") : "",
      props.enableThinking() ? L("task.thinkTag") : "",
      props.permissionMode() === "auto"
        ? L("task.autoTag")
        : props.permissionMode() === "readonly"
          ? L("task.readonlyTag")
          : "",
    ].filter(Boolean);

  const openMenu = (at?: { x: number; y: number }) => {
    const permission = (id: PermissionMode, label: I18nKey) => ({
      label: L(label),
      checked: props.permissionMode() === id,
      onSelect: () => props.onSetPermissionMode(id),
    });
    void Menu.popup(
      [
        {
          label: L("task.menuAuto"),
          checked: props.autoRoute(),
          onSelect: props.onRunAuto,
        },
        {
          label: L("task.menuPick"),
          checked: !props.autoRoute(),
          onSelect: props.onPickModel,
        },
        { type: "separator" },
        {
          label: L("task.menuPerm"),
          submenu: [
            permission("ask", "task.menuPermAsk"),
            permission("auto", "task.menuPermAuto"),
            permission("readonly", "task.menuPermReadonly"),
          ],
        },
        {
          label: L("task.menuWeb"),
          checked: props.webSearchEnabled(),
          onSelect: props.onToggleWebSearch,
        },
        {
          label: L("task.menuThink"),
          checked: props.enableThinking(),
          onSelect: props.onToggleThinking,
        },
      ],
      at,
    );
  };

  return (
    <View
      role="button"
      accessibilityLabel={`${L("task.whereLabel")}: ${[where(), ...extras()].join(", ")}`}
      class="h-8 min-w-0 shrink px-2.5 rounded-lg hover:bg-muted/70 active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
      onPress={(e) => openMenu(e.pagePosition)}
    >
      <Text class="shrink-0 text-xs leading-4 text-foreground max-w-44" style={{ numberOfLines: 1 }}>
        {where()}
      </Text>
      <If when={extras().length > 0}>
        <Text class="min-w-0 shrink text-xs leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
          {`· ${extras().join(" · ")}`}
        </Text>
      </If>
      <Icon name="chevron-down" size={12} tone="muted" />
    </View>
  );
}
