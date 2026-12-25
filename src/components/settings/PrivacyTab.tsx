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
    <View class="flex-col gap-5">
      <SettingsPageHeader
        title={L("settings.tabPrivacy")}
        subtitle={L("settings.privacySubtitle")}
      />

      {/* Section 1: Agent Execution Safety & Local Tools */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.sectionSafety")} />
        <View class="rounded-xl bg-card border border-border/80">
          <SegmentedRow
            label={L("settings.defaultPermLabel")}
            desc={L("settings.defaultPermDesc")}
            value={props.permissionMode}
            options={[
              { id: "ask", label: L("composer.permAsk") },
              { id: "readonly", label: L("composer.permReadonly") },
              { id: "auto", label: L("composer.permAuto") },
            ]}
            onChange={props.onSetPermissionMode}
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
