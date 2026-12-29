import type { CliPermission } from "@stoa/core/protocol";
import { Text, View } from "nsh";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { friendlyModelName } from "../../inference/model-names";
import type { ReasoningEffort } from "../../types";
import type { DetectedCliAgent } from "../../cli-backend";
import { cliModeName, shortCliName } from "../permission-text";
import { Icon } from "../Icon";

export interface TaskControlsProps {
  locale: () => Locale;
  autoRoute: () => boolean;
  modelLabel: () => string;
  permissionMode: () => CliPermission;
  /** The program that answers when a CLI model is selected. */
  cli?: () => DetectedCliAgent | null;
  /** The mode that program is configured with. */
  ownMode?: () => string | undefined;
  webSearchEnabled: () => boolean;
  enableThinking: () => boolean;
  reasoningEffort?: () => ReasoningEffort;
  menuOpen?: () => boolean;
  onToggleMenu: () => void;
}

const EFFORT_LABEL_KEY: Record<Exclude<ReasoningEffort, "none">, I18nKey> = {
  low: "task.effortLow",
  medium: "task.effortMedium",
  high: "task.effortHigh",
  xhigh: "task.effortXhigh",
};

/**
 * Custom pill trigger for where an item runs, thinking effort, permission mode, and web search.
 * Opens Stoa's custom popover (never a native OS dropdown menu).
 */
export function TaskControls(props: TaskControlsProps) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const where = () => (props.autoRoute() ? L("task.runsAuto") : friendlyModelName(props.modelLabel()));
  const thinkingSummary = () => {
    if (!props.enableThinking()) return "";
    const eff = props.reasoningEffort?.();
    if (eff && eff !== "none") {
      return `${L("task.thinkTag")} ${L(EFFORT_LABEL_KEY[eff])}`;
    }
    return L("task.thinkTag");
  };
  const permissionTag = () => {
    const choice = props.permissionMode();
    if (choice === "own") {
      const mode = cliModeName(props.locale(), props.ownMode?.());
      const cli = props.cli?.();
      return mode && cli
        ? tr(props.locale(), "perm.ownTagMode", { name: shortCliName(cli), mode })
        : L("perm.ownTag");
    }
    if (choice === "auto") return L("task.autoTag");
    return choice === "readonly" ? L("task.readonlyTag") : "";
  };
  const extras = () =>
    [
      props.webSearchEnabled() ? L("task.webTag") : "",
      thinkingSummary(),
      permissionTag(),
    ].filter(Boolean);

  return (
    <View
      role="button"
      accessibilityLabel={`${L("task.whereLabel")}: ${[where(), ...extras()].join(", ")}`}
      accessibilityState={{ expanded: Boolean(props.menuOpen?.()) }}
      class={`h-8 min-w-0 shrink px-2.5 rounded-lg active:scale-95 flex-row items-center gap-1.5 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
        props.menuOpen?.()
          ? "bg-muted border border-border/80"
          : "bg-secondary/60 border border-transparent hover:bg-muted/80"
      }`}
      onPress={props.onToggleMenu}
    >
      <Text class="shrink-0 text-xs font-medium leading-4 text-foreground max-w-44" style={{ numberOfLines: 1 }}>
        {where()}
      </Text>
      <If when={extras().length > 0}>
        <Text class="min-w-0 shrink text-xs leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
          {`· ${extras().join(" · ")}`}
        </Text>
      </If>
      <Icon name="chevron-down" size={12} tone={props.menuOpen?.() ? "foreground" : "muted"} />
    </View>
  );
}
