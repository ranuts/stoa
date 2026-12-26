import { Text, View } from "nsh";
import { SUPPORTED_LOCALES, tr, type I18nKey } from "../../i18n";
import {
  FormRow,
  SectionLabel,
  SegmentedRow,
  SettingsPageHeader,
  SwitchRow,
  type SettingsModalProps,
} from "./shared";
import { detectPlatform } from "../../platform";
import { ShortcutsCard } from "./ShortcutsCard";

export function GeneralTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  return (
    <View class="flex-col gap-5">
      <SettingsPageHeader
        title={L("settings.tabGeneral")}
        subtitle={L("settings.generalSubtitle")}
      />

      {/* Section 1: Appearance & Language */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.sectionAppearance")} />
        <View class="rounded-xl bg-card border border-border/80">
          <SegmentedRow
            label={L("settings.languageLabel")}
            value={props.locale}
            options={SUPPORTED_LOCALES.map((loc) => ({ id: loc.code, label: loc.nativeName }))}
            onChange={props.onSetLocale}
          />
          <SegmentedRow
            label={L("settings.appearanceLabel")}
            value={props.themePref}
            options={[
              { id: "system", label: L("common.themeAuto") },
              { id: "light", label: L("common.themeLight") },
              { id: "dark", label: L("common.themeDark") },
            ]}
            last
            onChange={props.onSetTheme}
          />
        </View>
      </View>

      {/* Section 2: App Lifecycle & Chat Behavior */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.sectionBehavior")} />
        <View class="rounded-xl bg-card border border-border/80">
          <If when={props.desktop}>
            <SwitchRow
              label={L("settings.autoStartLabel")}
              desc={L("settings.autoStartDesc")}
              checked={props.autoStartModel()}
              onToggle={props.onToggleAutoStartModel}
            />
            <SwitchRow
              label={L("settings.menuBarLabel")}
              desc={L("settings.menuBarDesc")}
              checked={props.backgroundMode()}
              onToggle={props.onToggleBackgroundMode}
            />
            <If when={detectPlatform() === "macos"}>
              <SwitchRow
                label={L("settings.cloudVoiceLabel")}
                desc={L("settings.cloudVoiceDesc")}
                checked={props.cloudVoice()}
                onToggle={props.onToggleCloudVoice}
              />
            </If>
            <FormRow
              label={L("settings.idleUnloadLabel")}
              desc={L("settings.idleUnloadDesc")}
              value={
                props.idleUnloadMins() === 0
                  ? L("common.off")
                  : L("settings.idleUnloadMins", { mins: props.idleUnloadMins() })
              }
              active={props.idleUnloadMins() > 0}
              onPress={props.onCycleIdleUnload}
            />
          </If>
          <SegmentedRow
            label={L("settings.midStreamLabel")}
            desc={L("settings.midStreamDesc")}
            value={props.midStreamBehavior}
            options={[
              { id: "queue", label: L("settings.midStreamQueue") },
              { id: "steer", label: L("settings.midStreamSteer") },
            ]}
            last
            onChange={props.onSetMidStreamBehavior}
          />
        </View>
      </View>

      {/* Section 3: Platform-Aware Keyboard Shortcuts (desktop only) */}
      <If when={props.desktop}>
        <ShortcutsCard locale={props.locale} isMac={props.isMac} />
      </If>
    </View>
  );
}
