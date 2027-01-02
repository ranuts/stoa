import { View } from "nsh";
import { tr, type I18nKey } from "../../i18n";
import { PermissionsCard } from "./PermissionsCard";
import {
  SectionLabel,
  SegmentedRow,
  SettingsGroup,
  SettingsPageHeader,
  SwitchRow,
  type SettingsModalProps,
} from "./shared";

export function PrivacyTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const cliIgnores = () => {
    const name = props.cliName();
    return name === null ? "" : L("settings.cliIgnores", { name });
  };

  return (
    <View class="flex-col gap-6">
      <SettingsPageHeader
        title={L("settings.tabPrivacy")}
      />

      {/* Section 1: Agent Execution Safety & Local Tools */}
      <View class="flex-col gap-1.5">
        <SectionLabel id="settings.sectionSafety" title={L("settings.sectionSafety")} />
        <SettingsGroup>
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
          <SwitchRow
            label={L("advanced.localTools")}
            desc={cliIgnores() || L("settings.localToolsDesc")}
            checked={props.toolsEnabled()}
            last
            onToggle={props.onToggleTools}
          />
        </SettingsGroup>
      </View>

      {/* Section 2: macOS System Permissions */}
      <If when={props.desktop && props.isMac}>
        <PermissionsCard locale={props.locale} />
      </If>
    </View>
  );
}
