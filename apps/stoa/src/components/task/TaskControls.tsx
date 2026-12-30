import { Text, View } from "nsh";
import { Tooltip } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../../i18n";
import { friendlyModelName } from "../../inference/model-names";
import type { ReasoningEffort } from "../../types";
import type { CliPermissionState } from "../../cli-backend";
import { cliModeName } from "../permission-text";
import { Icon } from "../Icon";

export interface TaskControlsProps {
  locale: () => Locale;
  autoRoute: () => boolean;
  modelLabel: () => string;
  permissionMode: () => "ask" | "readonly" | "auto";
  /** The permissions of the CLI that answers; null for other models. */
  cliPermission?: () => CliPermissionState | null;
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
 * Shows the model that answers; thinking, permissions and web search are in its tooltip and its popover.
 * Opens Stoa's custom popover (never a native OS dropdown menu).
 */
export function TaskControls(props: TaskControlsProps) {
  const L = (k: I18nKey) => tr(props.locale(), k);
  const where = () => (props.autoRoute() ? L("task.runsAuto") : friendlyModelName(props.modelLabel()) || L("task.pickModel"));
  const thinkingSummary = () => {
    if (!props.enableThinking()) return "";
    const eff = props.reasoningEffort?.();
    if (eff && eff !== "none") {
      return `${L("task.thinkTag")} ${L(EFFORT_LABEL_KEY[eff])}`;
    }
    return L("task.thinkTag");
  };
  const permissionTag = () => {
    const cli = props.cliPermission?.();
    if (cli) {
      const mode = cliModeName(props.locale(), cli.picked ?? cli.own);
      return mode ? tr(props.locale(), "perm.ownTagMode", { name: cli.name, mode }) : L("perm.ownTag");
    }
    const choice = props.permissionMode();
    if (choice === "auto") return L("task.autoTag");
    return choice === "readonly" ? L("task.readonlyTag") : "";
  };
  const extras = () =>
    [
      props.webSearchEnabled() ? L("task.webTag") : "",
      thinkingSummary(),
      permissionTag(),
    ].filter(Boolean);
  const summary = () => [where(), ...extras()].join(" · ");
  /** Only a choice made here that changes what it may do; the rest is one press or a pointer away. */
  const chosenPermission = () => {
    const cli = props.cliPermission?.();
    return cli && !cli.picked ? "" : permissionTag();
  };

  return (
    <View
      role="button"
      accessibilityLabel={`${L("task.whereLabel")}: ${[where(), ...extras()].join(", ")}`}
      tooltip={<Tooltip>{summary()}</Tooltip>}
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
      <If when={Boolean(chosenPermission())}>
        <Text class="min-w-0 shrink text-xs leading-4 text-muted-foreground" style={{ numberOfLines: 1 }}>
          {`· ${chosenPermission()}`}
        </Text>
      </If>
      <Icon name="chevron-down" size={12} tone={props.menuOpen?.() ? "foreground" : "muted"} />
    </View>
  );
}
