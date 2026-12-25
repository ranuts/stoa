import { cleanup, effect, keymap, Scroll, Text, View } from "nsh";
import { tr, type I18nKey } from "../i18n";
import { Icon, type IconName } from "./Icon";
import { AdvancedTab } from "./settings/AdvancedTab";
import { ConnectorsTab } from "./settings/ConnectorsTab";
import { GeneralTab } from "./settings/GeneralTab";
import { MemoryTab } from "./settings/MemoryTab";
import { ModelsTab } from "./settings/ModelsTab";
import type { SettingsModalProps, SettingsTab } from "./settings/shared";

export type { SettingsModalProps, SettingsTab } from "./settings/shared";

const NAV_ITEMS: Array<{ id: SettingsTab; icon: IconName; labelKey: I18nKey }> = [
  { id: "general", icon: "settings", labelKey: "settings.tabGeneral" },
  { id: "memory", icon: "sparkles", labelKey: "settings.tabMemory" },
  { id: "models", icon: "cpu", labelKey: "settings.tabModels" },
  { id: "integrations", icon: "plug", labelKey: "settings.tabIntegrations" },
  { id: "advanced", icon: "sliders", labelKey: "settings.tabAdvanced" },
];

export function EngineDrawer(props: SettingsModalProps) {
  effect(() => {
    const offEsc = keymap.bind("escape", () => props.onClose(), {
      when: "always",
      overFocused: true,
    });
    cleanup(offEsc);
  });

  return (
    /* Centered macOS System Settings Sheet Overlay (click backdrop to dismiss) */
    <View class="absolute inset-0 items-center justify-center p-6">
      <View
        role="button"
        focusable={false}
        accessibilityLabel="Close Settings"
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.28)" }}
        onPress={props.onClose}
      />
      <View class="w-[720px] max-w-full h-[540px] max-h-full rounded-[22px] bg-background shadow-2xl border border-border/75 flex-row overflow-hidden">
        {/* Left Navigation Column (macOS Sequoia Settings Style) */}
        <View class="w-[168px] bg-secondary/75 border-r border-border/65 p-3 flex-col justify-between">
          <View class="flex-col gap-0.5">
            <Text class="px-2.5 pt-1.5 pb-2.5 text-[13.5px] font-medium text-foreground tracking-tight">
              {props.t().settingsLabel}
            </Text>
            <Each of={NAV_ITEMS} key={(item) => item.id}>
              {(item) => {
                const selected = () => props.activeTab() === item().id;
                return (
                  <View
                    role="button"
                    class={`px-2.5 py-2 rounded-[9px] flex-row items-center gap-2.5 transition-all duration-150 active:scale-[0.98] focus-visible:ring-2 focus-visible:ring-ring ${
                      selected() ? "bg-card shadow-xs" : "hover:bg-card/55"
                    }`}
                    onPress={() => props.onSelectTab(item().id)}
                  >
                    <Icon
                      name={item().icon}
                      size={14}
                      tone={selected() ? "foreground" : "muted"}
                    />
                    <Text
                      class={`text-[13px] ${
                        selected() ? "font-medium text-foreground" : "text-muted-foreground"
                      }`}
                    >
                      {tr(props.locale(), item().labelKey)}
                    </Text>
                  </View>
                );
              }}
            </Each>
          </View>

          <View
            role="button"
            class="px-3 py-1.5 rounded-[9px] bg-card/80 border border-border/70 hover:bg-card active:scale-[0.97] items-center transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={props.onClose}
          >
            <Text class="text-[12px] font-medium text-foreground">{props.t().done}</Text>
          </View>
        </View>

        {/* Right Grouped Form Content */}
        <Scroll class="flex-1 bg-background" contentClass="p-5">
          <If when={props.activeTab() === "general"}>
            <GeneralTab {...props} />
          </If>
          <If when={props.activeTab() === "memory"}>
            <MemoryTab {...props} />
          </If>
          <If when={props.activeTab() === "models"}>
            <ModelsTab {...props} />
          </If>
          <If when={props.activeTab() === "integrations"}>
            <ConnectorsTab {...props} />
          </If>
          <If when={props.activeTab() === "advanced"}>
            <AdvancedTab {...props} />
          </If>
        </Scroll>
      </View>
    </View>
  );
}
