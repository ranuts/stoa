import { View } from "nsh";
import { tr, type I18nKey } from "../../i18n";
import { PermissionsCard } from "./PermissionsCard";
import {
  SectionLabel,
  SegmentedRow,
  SettingsPageHeader,
  SwitchRow,
  type SettingsModalProps,
} from "./shared";

export function PrivacyTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  return (
    <View class="flex-col gap-6">
      <SettingsPageHeader
        title={L("settings.tabPrivacy")}
      />

      {/* Section 1: Agent Execution Safety & Local Tools */}
      <View class="flex-col gap-1.5">
        <SectionLabel id="settings.sectionSafety" title={L("settings.sectionSafety")} />
        <View class="rounded-2xl bg-secondary">
          <SegmentedRow
            label={L("settings.defaultPermLabel")}
            desc={L("settings.defaultPermDesc")}
            value={props.permissionMode}
            options={[
              { id: "ask", label: L("task.permShortAsk") },
              { id: "auto", label: L("task.permShortAuto") },
              { id: "readonly", label: L("task.permShortReadonly") },
            ]}
            onChange={props.onSetPermissionMode}
          />
          <SegmentedRow
            label={L("perm.cliLabel")}
            desc={L("perm.cliDesc")}
            value={() => (props.cliFollowsOwn() ? "own" : "same")}
            options={[
              { id: "own", label: L("perm.cliOwn") },
              { id: "same", label: L("perm.cliSame") },
            ]}
            onChange={(next) => props.onSetCliFollowsOwn(next === "own")}
          />
          <SwitchRow
            label={L("advanced.localTools")}
            desc={L("settings.localToolsDesc")}
            checked={props.toolsEnabled()}
            last
            onToggle={props.onToggleTools}
          />
        </View>
      </View>

      {/* Section 2: macOS System Permissions */}
      <If when={props.desktop && props.isMac}>
        <PermissionsCard locale={props.locale} />
      </If>
    </View>
  );
}
