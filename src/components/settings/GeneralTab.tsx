import { signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { SUPPORTED_LOCALES, tr, type I18nKey } from "../../i18n";
import { PRESETS } from "../../presets";
import { FormRow, SwitchRow, type SettingsModalProps } from "./shared";

export function GeneralTab(props: SettingsModalProps) {
  const newSkillCmd = signal("");
  const newSkillPrompt = signal("");
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  return (
    <View class="flex-col gap-4">
      <Text class="text-[15px] font-semibold text-foreground">{L("settings.tabGeneral")}</Text>

      <View class="rounded-xl bg-card border border-border">
        {/* Language Row (dynamically rendered from SUPPORTED_LOCALES registry) */}
        <View class="px-4 py-3 border-b border-border flex-row items-center justify-between">
          <Text class="text-[12.5px] font-medium text-foreground">{L("settings.language")}</Text>
          <View class="p-0.5 rounded-lg bg-muted flex-row">
            <Each of={SUPPORTED_LOCALES}>
              {(loc) => (
                <View
                  role="button"
                  class={`px-2.5 py-1 rounded-md ${props.locale() === loc().code ? "bg-card" : ""}`}
                  onPress={() => props.onSetLocale(loc().code)}
                >
                  <Text class="text-[11px] font-medium text-foreground">{loc().nativeName}</Text>
                </View>
              )}
            </Each>
          </View>
        </View>

        {/* Appearance Row */}
        <View class="px-4 py-3 border-b border-border flex-row items-center justify-between">
          <Text class="text-[12.5px] font-medium text-foreground">{L("settings.appearance")}</Text>
          <View class="p-0.5 rounded-lg bg-muted flex-row">
            <View
              role="button"
              class={`px-2.5 py-1 rounded-md ${props.themePref() === "system" ? "bg-card" : ""}`}
              onPress={() => props.onSetTheme("system")}
            >
              <Text class="text-[11px] font-medium text-foreground">{L("common.themeAuto")}</Text>
            </View>
            <View
              role="button"
              class={`px-2.5 py-1 rounded-md ${props.themePref() === "light" ? "bg-card" : ""}`}
              onPress={() => props.onSetTheme("light")}
            >
              <Text class="text-[11px] font-medium text-foreground">{L("common.themeLight")}</Text>
            </View>
            <View
              role="button"
              class={`px-2.5 py-1 rounded-md ${props.themePref() === "dark" ? "bg-card" : ""}`}
              onPress={() => props.onSetTheme("dark")}
            >
              <Text class="text-[11px] font-medium text-foreground">{L("common.themeDark")}</Text>
            </View>
          </View>
        </View>

        <SwitchRow
          label={props.t().autoStartLabel}
          desc={props.t().autoStartDesc}
          checked={props.autoStartModel()}
          onToggle={props.onToggleAutoStartModel}
        />

        <If when={props.desktop}>
          <SwitchRow
            label={props.t().backgroundModeLabel}
            desc={props.t().backgroundModeDesc}
            checked={props.backgroundMode()}
            onToggle={props.onToggleBackgroundMode}
          />
        </If>

        {/* Default Agent Permission Policy (3-way segmented control) */}
        <View class="px-4 py-3 border-b border-border flex-row items-center justify-between gap-3">
          <View class="flex-1 min-w-0">
            <Text class="text-[13px] font-medium text-foreground">
              {L("settings.defaultPermLabel")}
            </Text>
            <Text class="text-[11px] text-muted-foreground mt-0.5">
              {L("settings.defaultPermDesc")}
            </Text>
          </View>
          <View class="p-0.5 rounded-lg bg-muted flex-row">
            <View
              role="button"
              class={`px-2.5 py-1 rounded-md ${props.permissionMode() === "ask" ? "bg-card" : ""}`}
              onPress={() => props.onSetPermissionMode("ask")}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {L("composer.permAsk").replace(/^.*:\s*/, "")}
              </Text>
            </View>
            <View
              role="button"
              class={`px-2.5 py-1 rounded-md ${props.permissionMode() === "readonly" ? "bg-card" : ""}`}
              onPress={() => props.onSetPermissionMode("readonly")}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {L("composer.permReadonly").replace(/^.*:\s*/, "")}
              </Text>
            </View>
            <View
              role="button"
              class={`px-2.5 py-1 rounded-md ${props.permissionMode() === "auto" ? "bg-card" : ""}`}
              onPress={() => props.onSetPermissionMode("auto")}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {L("composer.permAuto").replace(/^.*:\s*/, "")}
              </Text>
            </View>
          </View>
        </View>

        {/* Mid-Stream Send Behavior (Queue vs Immediate Steer) */}
        <View class="px-4 py-3 border-b border-border flex-row items-center justify-between gap-3">
          <View class="flex-1 min-w-0">
            <Text class="text-[13px] font-medium text-foreground">
              {L("settings.midStreamLabel")}
            </Text>
            <Text class="text-[11px] text-muted-foreground mt-0.5">
              {L("settings.midStreamDesc")}
            </Text>
          </View>
          <View class="p-0.5 rounded-lg bg-muted flex-row">
            <View
              role="button"
              class={`px-2.5 py-1 rounded-md ${props.midStreamBehavior() === "queue" ? "bg-card" : ""}`}
              onPress={() => props.onSetMidStreamBehavior("queue")}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {L("settings.midStreamQueue")}
              </Text>
            </View>
            <View
              role="button"
              class={`px-2.5 py-1 rounded-md ${props.midStreamBehavior() === "steer" ? "bg-card" : ""}`}
              onPress={() => props.onSetMidStreamBehavior("steer")}
            >
              <Text class="text-[11px] font-medium text-foreground">
                {L("settings.midStreamSteer")}
              </Text>
            </View>
          </View>
        </View>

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

        <FormRow
          label={L("settings.exportThread")}
          value={props.t().exportMd}
          onPress={props.onExportMarkdown}
        />

        <FormRow
          label={L("settings.softwareUpdate")}
          value={L("settings.checkUpdates")}
          last
          onPress={props.onCheckUpdates}
        />
      </View>

      {/* Agent Preset & System Prompt */}
      <View class="rounded-xl bg-card border border-border p-4 flex-col gap-3">
        <Text class="text-[13px] font-medium text-foreground">{props.t().agentPreset}</Text>
        <View class="flex-row flex-wrap gap-1.5">
          <Each of={PRESETS}>
            {(p) => {
              const sel = () => props.activePresetId() === p().id;
              return (
                <View
                  role="button"
                  class={`px-2.5 py-1 rounded-[8px] border transition-colors ${
                    sel() ? "bg-primary border-primary" : "bg-muted border-border"
                  }`}
                  onPress={() => props.onSelectPreset(p().id)}
                >
                  <Text
                    class={`text-[11.5px] font-medium ${
                      sel() ? "text-primary-foreground" : "text-foreground"
                    }`}
                  >
                    {p().label}
                  </Text>
                </View>
              );
            }}
          </Each>
        </View>
        <Text class="text-[11px] text-muted-foreground">{props.t().customSystemPrompt}</Text>
        <Input
          class="w-full min-h-[56px] px-3 py-2 rounded-lg bg-background border border-border text-[12px] text-foreground"
          multiline
          placeholder={PRESETS.find((p) => p.id === props.activePresetId())?.systemPrompt ?? ""}
          value={props.customSystemPrompt()}
          onChange={(e) => props.onCustomSystemPromptChange(e.value)}
        />
      </View>

      {/* Workspace Folder Binding */}
      <If when={props.desktop}>
        <View class="rounded-xl bg-card border border-border px-4 py-3 flex-row items-center justify-between gap-3">
          <View class="flex-1 min-w-0">
            <Text class="text-[13px] font-medium text-foreground">
              {props.t().workspaceFolder}
            </Text>
            <Text class="text-[11px] text-muted-foreground mt-0.5" style={{ numberOfLines: 1 }}>
              {props.workspaceDir() || L("settings.workspaceNone")}
            </Text>
          </View>
          <View class="flex-row items-center gap-1.5">
            <If when={Boolean(props.workspaceDir())}>
              <View
                role="button"
                class="px-2.5 py-1 rounded-[8px] bg-muted border border-border"
                onPress={props.onClearWorkspaceDir}
              >
                <Text class="text-[11.5px] text-foreground">{props.t().clearFolder}</Text>
              </View>
            </If>
            <View
              role="button"
              class="px-2.5 py-1 rounded-[8px] bg-primary"
              onPress={props.onChooseWorkspaceDir}
            >
              <Text class="text-[11.5px] font-medium text-primary-foreground">
                {props.t().chooseFolder}
              </Text>
            </View>
          </View>
        </View>
      </If>

      {/* Custom / Skills Library */}
      <View class="rounded-xl bg-card border border-border p-4 flex-col gap-2.5">
        <Text class="text-[13px] font-medium text-foreground">{props.t().customSkillsTitle}</Text>
        <View class="flex-col gap-1.5">
          <Each of={props.customSkills()}>
            {(sk) => (
              <View class="px-2.5 py-1.5 rounded-[8px] bg-secondary border border-border flex-row items-center justify-between gap-2">
                <View class="flex-1 min-w-0">
                  <Text class="text-[12px] font-medium text-foreground">
                    {sk().command} · {sk().label}
                  </Text>
                  <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                    {sk().prompt}
                  </Text>
                </View>
                <View
                  role="button"
                  accessibilityLabel={L("settings.deleteSkill")}
                  class="w-6 h-6 rounded-md items-center justify-center hover:bg-muted"
                  onPress={() => props.onDeleteCustomSkill(sk().id)}
                >
                  <Text class="text-[12px] text-muted-foreground">×</Text>
                </View>
              </View>
            )}
          </Each>
        </View>
        <View class="flex-row gap-1.5 pt-1">
          <Input
            class="w-[100px] px-2.5 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
            placeholder="/polish"
            value={newSkillCmd()}
            onChange={(e) => newSkillCmd.set(e.value)}
          />
          <Input
            class="flex-1 px-2.5 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
            placeholder={L("settings.skillPromptPlaceholder")}
            value={newSkillPrompt()}
            onChange={(e) => newSkillPrompt.set(e.value)}
          />
          <View
            role="button"
            class="px-3 py-1.5 rounded-lg bg-primary justify-center"
            onPress={() => {
              const rawCmd = newSkillCmd().trim().replace(/\s+/g, "-").toLowerCase();
              const prompt = newSkillPrompt().trim();
              if (!rawCmd || !prompt) return;
              const cmd = rawCmd.startsWith("/") ? rawCmd : `/${rawCmd}`;
              props.onAddCustomSkill({
                id: `skill-${Date.now().toString(36)}`,
                command: cmd,
                label: cmd.slice(1),
                prompt: `${prompt}\n\n`,
              });
              newSkillCmd.set("");
              newSkillPrompt.set("");
            }}
          >
            <Text class="text-[11.5px] font-medium text-primary-foreground">
              {props.t().addSkill}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
