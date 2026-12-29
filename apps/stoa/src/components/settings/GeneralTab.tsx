import { Text, View } from "nsh";
import { SUPPORTED_LOCALES, tr, type I18nKey } from "../../i18n";
import {
  SectionLabel,
  SegmentedRow,
  SettingsPageHeader,
  SwitchRow,
  type SettingsModalProps,
} from "./shared";
import { detectPlatform, quickAskShortcutLabel } from "../../platform";
import { AlertsCard } from "./AlertsCard";
import { ShortcutsCard } from "./ShortcutsCard";

const IDLE_UNLOAD_MINS = [0, 5, 10, 30];

export function GeneralTab(props: SettingsModalProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  return (
    <View class="flex-col gap-6">
      <SettingsPageHeader
        title={L("settings.tabGeneral")}
      />

      <View class="flex-col gap-1.5">
        <SectionLabel id="settings.sectionAppearance" title={L("settings.sectionAppearance")} />
        <View class="rounded-2xl bg-secondary">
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
            onChange={props.onSetTheme}
          />
          <SegmentedRow
            label={L("settings.processLabel")}
            desc={L("settings.processDesc")}
            value={props.processView}
            options={[
              { id: "auto", label: L("settings.processAuto") },
              { id: "open", label: L("settings.processOpen") },
              { id: "closed", label: L("settings.processClosed") },
            ]}
            last
            onChange={props.onSetProcessView}
          />
        </View>
      </View>

      {/* The paired computer queues follow-ups itself, so a phone has no choice to make here */}
      <If when={props.desktop || !props.remoteDesktop?.()}>
      <View class="flex-col gap-1.5">
        <SectionLabel id="settings.sectionBehavior" title={L("settings.sectionBehavior")} />
        <View class="rounded-2xl bg-secondary">
          <If when={props.desktop}>
            <SwitchRow
              label={L("settings.autoStartLabel")}
              desc={L("settings.autoStartDesc")}
              checked={props.autoStartModel()}
              onToggle={props.onToggleAutoStartModel}
            />
            <SwitchRow
              label={L("settings.menuBarLabel")}
              desc={L("settings.menuBarDesc", { shortcut: quickAskShortcutLabel() })}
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
            <SegmentedRow
              label={L("settings.idleUnloadLabel")}
              desc={L("settings.idleUnloadDesc")}
              value={() => String(props.idleUnloadMins())}
              options={IDLE_UNLOAD_MINS.map((mins) => ({
                id: String(mins),
                label: mins === 0 ? L("common.off") : L("settings.idleUnloadMins", { mins }),
              }))}
              onChange={(id) => props.onSelectIdleUnload(Number(id))}
            />
          </If>
          <SegmentedRow
            label={L("settings.midStreamLabel")}
            desc={L("settings.midStreamDesc")}
            value={props.midStreamBehavior}
            options={[
              { id: "supplement", label: L("settings.midStreamSupplement") },
              { id: "queue", label: L("settings.midStreamQueue") },
              { id: "steer", label: L("settings.midStreamSteer") },
            ]}
            last
            onChange={props.onSetMidStreamBehavior}
          />
        </View>
      </View>
      </If>

      <AlertsCard {...props} />

      {/* Platform-Aware Keyboard Shortcuts (desktop only) */}
      <If when={props.desktop}>
        <ShortcutsCard locale={props.locale} isMac={props.isMac} />
      </If>
    </View>
  );
}
