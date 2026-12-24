import { effect, signal, Text, View } from "nsh";
import { Input } from "nsh/base";
import { SUPPORTED_LOCALES, tr, type I18nKey } from "../../i18n";
import {
  checkSystemPermissions,
  openSystemPermissionSettings,
  type SystemPermissionStatus,
} from "../../permissions";
import { PRESETS } from "../../presets";
import { SectionLabel, SwitchRow, type SettingsModalProps } from "./shared";

export function GeneralTab(props: SettingsModalProps) {
  const newSkillCmd = signal("");
  const newSkillPrompt = signal("");
  const skillsExpanded = signal(false);
  const perms = signal<SystemPermissionStatus[]>([]);
  const permCheckState = signal<"idle" | "checking" | "done">("idle");
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const runPermissionCheck = (withFeedback = false) => {
    if (withFeedback) permCheckState.set("checking");
    void Promise.all([
      checkSystemPermissions(),
      withFeedback ? new Promise((r) => setTimeout(r, 260)) : Promise.resolve(),
    ]).then(([list]) => {
      perms.set(list);
      if (withFeedback) {
        permCheckState.set("done");
        setTimeout(() => {
          if (permCheckState() === "done") permCheckState.set("idle");
        }, 1400);
      }
    });
  };

  effect(() => {
    runPermissionCheck();
  });

  const permTitle = (id: SystemPermissionStatus["id"]) =>
    id === "chrome_data"
      ? L("permissions.chromeDataTitle")
      : id === "files_folders"
        ? L("permissions.filesTitle")
        : L("permissions.automationTitle");

  const permDesc = (item: SystemPermissionStatus) =>
    item.id === "chrome_data"
      ? item.status === "denied" || item.status === "needs_setup"
        ? L("permissions.chromeDataDescAction")
        : L("permissions.chromeDataDesc")
      : item.id === "files_folders"
        ? L("permissions.filesDesc")
        : L("permissions.automationDesc");

  const permBadge = (status: SystemPermissionStatus["status"]) => {
    if (status === "granted") return { text: L("permissions.granted"), color: "#28a948" };
    if (status === "denied") return { text: L("permissions.denied"), color: "#d97706" };
    if (status === "needs_setup") return { text: L("permissions.needsSetup"), color: "#d97706" };
    return { text: L("permissions.onDemand"), color: "#8a8a94" };
  };

  return (
    <View class="flex-col gap-3.5 pb-4">
      <Text class="text-[15px] font-semibold text-foreground">{L("settings.tabGeneral")}</Text>

      {/* Section 1: Appearance & Language */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.sectionAppearance")} />
        <View class="rounded-xl bg-card border border-border/80">
          <View class="px-4 py-3 border-b border-border/70 flex-row items-center justify-between">
            <Text class="text-[13px] font-medium text-foreground">{L("settings.language")}</Text>
            <View class="p-0.5 rounded-lg bg-muted flex-row">
              <Each of={SUPPORTED_LOCALES}>
                {(loc) => (
                  <View
                    role="button"
                    class={`px-2.5 py-1 rounded-md transition-colors ${
                      props.locale() === loc().code ? "bg-card shadow-xs" : ""
                    }`}
                    onPress={() => props.onSetLocale(loc().code)}
                  >
                    <Text class="text-[11px] font-medium text-foreground">{loc().nativeName}</Text>
                  </View>
                )}
              </Each>
            </View>
          </View>

          <View class="px-4 py-3 flex-row items-center justify-between">
            <Text class="text-[13px] font-medium text-foreground">{L("settings.appearance")}</Text>
            <View class="p-0.5 rounded-lg bg-muted flex-row">
              <View
                role="button"
                class={`px-2.5 py-1 rounded-md transition-colors ${
                  props.themePref() === "system" ? "bg-card shadow-xs" : ""
                }`}
                onPress={() => props.onSetTheme("system")}
              >
                <Text class="text-[11px] font-medium text-foreground">{L("common.themeAuto")}</Text>
              </View>
              <View
                role="button"
                class={`px-2.5 py-1 rounded-md transition-colors ${
                  props.themePref() === "light" ? "bg-card shadow-xs" : ""
                }`}
                onPress={() => props.onSetTheme("light")}
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {L("common.themeLight")}
                </Text>
              </View>
              <View
                role="button"
                class={`px-2.5 py-1 rounded-md transition-colors ${
                  props.themePref() === "dark" ? "bg-card shadow-xs" : ""
                }`}
                onPress={() => props.onSetTheme("dark")}
              >
                <Text class="text-[11px] font-medium text-foreground">{L("common.themeDark")}</Text>
              </View>
            </View>
          </View>
        </View>
      </View>

      {/* Section 2: Behavior & Permissions */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.sectionBehavior")} />
        <View class="rounded-xl bg-card border border-border/80">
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

          {/* Default Agent Permission Policy */}
          <View class="px-4 py-3 border-b border-border/70 flex-row items-center justify-between gap-3">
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
                class={`px-2.5 py-1 rounded-md transition-colors ${
                  props.permissionMode() === "ask" ? "bg-card shadow-xs" : ""
                }`}
                onPress={() => props.onSetPermissionMode("ask")}
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {L("composer.permAsk").replace(/^.*:\s*/, "")}
                </Text>
              </View>
              <View
                role="button"
                class={`px-2.5 py-1 rounded-md transition-colors ${
                  props.permissionMode() === "readonly" ? "bg-card shadow-xs" : ""
                }`}
                onPress={() => props.onSetPermissionMode("readonly")}
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {L("composer.permReadonly").replace(/^.*:\s*/, "")}
                </Text>
              </View>
              <View
                role="button"
                class={`px-2.5 py-1 rounded-md transition-colors ${
                  props.permissionMode() === "auto" ? "bg-card shadow-xs" : ""
                }`}
                onPress={() => props.onSetPermissionMode("auto")}
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {L("composer.permAuto").replace(/^.*:\s*/, "")}
                </Text>
              </View>
            </View>
          </View>

          {/* Mid-Stream Send Behavior */}
          <View class="px-4 py-3 flex-row items-center justify-between gap-3">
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
                class={`px-2.5 py-1 rounded-md transition-colors ${
                  props.midStreamBehavior() === "queue" ? "bg-card shadow-xs" : ""
                }`}
                onPress={() => props.onSetMidStreamBehavior("queue")}
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {L("settings.midStreamQueue")}
                </Text>
              </View>
              <View
                role="button"
                class={`px-2.5 py-1 rounded-md transition-colors ${
                  props.midStreamBehavior() === "steer" ? "bg-card shadow-xs" : ""
                }`}
                onPress={() => props.onSetMidStreamBehavior("steer")}
              >
                <Text class="text-[11px] font-medium text-foreground">
                  {L("settings.midStreamSteer")}
                </Text>
              </View>
            </View>
          </View>
        </View>
      </View>

      {/* Section 3: Persona & Collapsible Slash Skills */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.sectionPersona")} />
        <View class="rounded-xl bg-card border border-border/80 overflow-hidden">
          <View class="p-4 flex-col gap-2.5 border-b border-border/70">
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={PRESETS}>
                {(p) => {
                  const sel = () => props.activePresetId() === p().id;
                  return (
                    <View
                      role="button"
                      class={`px-2.5 py-1 rounded-[8px] border active:scale-[0.96] transition-all duration-150 ${
                        sel()
                          ? "bg-primary border-primary"
                          : "bg-secondary border-border/80 hover:bg-muted/80"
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
            <Input
              class="w-full min-h-[52px] px-3 py-2 rounded-lg bg-background border border-border/80 text-[12px] text-foreground"
              multiline
              placeholder={PRESETS.find((p) => p.id === props.activePresetId())?.systemPrompt ?? ""}
              value={props.customSystemPrompt()}
              onChange={(e) => props.onCustomSystemPromptChange(e.value)}
            />
          </View>

          {/* Collapsible Custom / Skills Disclosure */}
          <View
            role="button"
            class="px-4 py-3 flex-row items-center justify-between hover:bg-muted/40 transition-colors"
            onPress={() => skillsExpanded.update((v) => !v)}
          >
            <Text class="text-[12.5px] font-medium text-foreground">
              {props.t().customSkillsTitle} ({props.customSkills().length})
            </Text>
            <Text class="text-[10px] text-muted-foreground">
              {skillsExpanded() ? "▲" : "▼"}
            </Text>
          </View>

          <If when={skillsExpanded()}>
            <View class="px-4 pb-3.5 pt-2 border-t border-border/70 bg-secondary/25 flex-col gap-2">
              <Each of={props.customSkills()}>
                {(sk) => (
                  <View class="px-2.5 py-1.5 rounded-[8px] bg-card border border-border/70 flex-row items-center justify-between gap-2">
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
              <View class="flex-row gap-1.5 pt-1">
                <Input
                  class="w-[96px] px-2.5 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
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
                  class="px-3 py-1.5 rounded-lg bg-primary justify-center active:scale-[0.96] transition-all duration-150"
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
          </If>
        </View>
      </View>

      {/* Section 4: macOS System Permissions Check & 1-Click Jump */}
      <If when={perms().length > 0}>
        <View class="flex-col gap-1.5">
          <View class="flex-row items-center justify-between pr-1">
            <SectionLabel title={L("permissions.title")} />
            <View
              role="button"
              class={`px-2 py-0.5 rounded-md active:scale-[0.94] transition-all duration-150 ${
                permCheckState() === "done" ? "bg-muted" : "hover:bg-muted/70"
              }`}
              onPress={() => runPermissionCheck(true)}
            >
              <Text
                class={`text-[11px] font-medium ${
                  permCheckState() === "done" ? "text-accent" : "text-muted-foreground"
                }`}
              >
                {permCheckState() === "checking"
                  ? L("permissions.checking")
                  : permCheckState() === "done"
                    ? L("permissions.checked")
                    : L("permissions.recheck")}
              </Text>
            </View>
          </View>
          <View class="rounded-xl bg-card border border-border/80 overflow-hidden">
            <Each of={perms()}>
              {(item, idx) => {
                const badge = () => permBadge(item().status);
                return (
                  <View
                    class={`px-4 py-3 flex-row items-center justify-between gap-3 ${
                      idx() > 0 ? "border-t border-border/70" : ""
                    }`}
                  >
                    <View class="flex-1 min-w-0 flex-col gap-0.5">
                      <View class="flex-row items-center gap-2">
                        <Text class="text-[12.5px] font-medium text-foreground">
                          {permTitle(item().id)}
                        </Text>
                        <If when={item().status !== "granted"}>
                          <View class="flex-row items-center gap-1 px-1.5 py-0.5 rounded-md bg-secondary">
                            <View
                              class="w-1.5 h-1.5 rounded-full"
                              style={{ backgroundColor: badge().color }}
                            />
                            <Text class="text-[10.5px] font-medium text-muted-foreground">
                              {badge().text}
                            </Text>
                          </View>
                        </If>
                      </View>
                      <Text class="text-[11px] text-muted-foreground">
                        {permDesc(item())}
                      </Text>
                    </View>
                    <If
                      when={item().status === "granted"}
                      else={
                        <View
                          role="button"
                          class={`px-2.5 py-1.5 rounded-lg active:scale-[0.96] transition-all ${
                            item().status === "denied" || item().status === "needs_setup"
                              ? "bg-primary hover:opacity-90"
                              : "hover:bg-muted/70"
                          }`}
                          onPress={() => void openSystemPermissionSettings(item().settingsUrl)}
                        >
                          <Text
                            class={`text-[11px] font-medium ${
                              item().status === "denied" || item().status === "needs_setup"
                                ? "text-primary-foreground"
                                : "text-muted-foreground"
                            }`}
                          >
                            {item().status === "denied" || item().status === "needs_setup"
                              ? L("permissions.openSettings")
                              : L("permissions.manageSettings")}
                          </Text>
                        </View>
                      }
                    >
                      <View
                        role="button"
                        class="px-2 py-1 rounded-md hover:bg-muted/60 flex-row items-center gap-1.5 transition-colors"
                        onPress={() => void openSystemPermissionSettings(item().settingsUrl)}
                      >
                        <View
                          class="w-1.5 h-1.5 rounded-full"
                          style={{ backgroundColor: "#28a948" }}
                        />
                        <Text class="text-[11.5px] font-medium text-muted-foreground">
                          {L("permissions.granted")}
                        </Text>
                      </View>
                    </If>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </If>

      {/* Section 5: Keyboard Shortcuts Cheat Sheet */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("shortcuts.title")} />
        <View class="rounded-xl bg-card border border-border/80 px-4 py-2 flex-col">
          {(
            [
              ["shortcuts.newThread", "⌘N"],
              ["shortcuts.search", "⌘K"],
              ["shortcuts.focusInput", "⌘L / ⌘/"],
              ["shortcuts.settings", "⌘,"],
              ["shortcuts.models", "⌘⇧M"],
              ["shortcuts.toggleSidebar", "⌘\\"],
              ["shortcuts.copyLastReply", "⌘⇧C"],
              ["shortcuts.deleteThread", "⌘⌫"],
              ["shortcuts.toggleThinking", "⌘T"],
              ["shortcuts.toggleWeb", "⌘⇧W"],
            ] as const
          ).map(([key, combo], idx) => (
            <View
              class={`py-1.5 flex-row items-center justify-between ${
                idx > 0 ? "border-t border-border/60" : ""
              }`}
            >
              <Text class="text-[12px] text-foreground">{L(key)}</Text>
              <Text class="text-[11px] font-medium text-muted-foreground px-1.5 py-0.5 rounded-[5px] bg-secondary">
                {combo}
              </Text>
            </View>
          ))}
        </View>
      </View>

      {/* Quiet Version & Update Footer */}
      <View class="px-1 pt-1 flex-row items-center justify-between">
        <Text class="text-[11px] text-muted-foreground/75">Stoa v0.1.3</Text>
        <View
          role="button"
          class="px-2.5 py-1 rounded-[7px] hover:bg-muted/70 active:scale-[0.96] transition-all duration-150"
          onPress={props.onCheckUpdates}
        >
          <Text class="text-[11.5px] text-muted-foreground">{L("settings.checkUpdates")}</Text>
        </View>
      </View>
    </View>
  );
}
