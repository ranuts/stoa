import { describeSkill } from "../../commands";
import { signal, Text, View } from "nsh";
import { Input, Switch } from "nsh/base";
import { scopeLabel } from "../../harness/memory";
import { tr, type I18nKey } from "../../i18n";
import { PRESETS } from "../../inference/presets";
import {
  CliIgnoresNote,
  ConfirmActionButton,
  SectionLabel,
  SettingsGroup,
  SettingsPageHeader,
  SwitchRow,
  type SettingsModalProps,
} from "./shared";

/**
 * Assistant Tab (merges Persona/Presets, Persistent Memory, Custom /Skills,
 * and Local RAG into one cohesive "How Stoa thinks and remembers" surface).
 */
const PRESET_LABEL_KEYS: Record<string, I18nKey> = {
  "fast-9b": "presets.fast",
  "deep-think": "presets.deep",
  "vision-4b": "presets.extract",
  "logic-12b": "presets.review",
};

export function MemoryTab(props: SettingsModalProps) {
  const draft = signal("");
  const newSkillCmd = signal("");
  const newSkillPrompt = signal("");
  /** Tall enough for a finger on the phone. */
  const height = (onDesktop: string) => (props.desktop ? onDesktop : "min-h-11 justify-center");
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const submitMemory = () => {
    const clean = draft().trim();
    if (!clean) return;
    props.onAddMemory(clean);
    draft.set("");
  };

  const submitSkill = () => {
    const raw = newSkillCmd().trim().replace(/^\/+/, "").toLowerCase();
    const pr = newSkillPrompt().trim();
    if (!raw || !pr) return;
    props.onAddCustomSkill({
      id: `sk-${Date.now().toString(36)}`,
      command: `/${raw}`,
      label: raw.charAt(0).toUpperCase() + raw.slice(1),
      prompt: pr,
    });
    newSkillCmd.set("");
    newSkillPrompt.set("");
  };

  return (
    <View class="flex-col gap-6">
      <SettingsPageHeader
        title={L("settings.tabAssistant")}
      />

      {/* Section 1: Agent Persona & System Prompt */}
      <View class="flex-col gap-1.5">
        <SectionLabel id="settings.sectionPersona" title={L("settings.sectionPersona")} />
        <SettingsGroup>
          <View class={`${props.desktop ? "px-0" : "px-4"} py-3.5 border-b border-border/60 flex-col gap-2`}>
            <Text class="text-sm font-medium text-foreground">{props.t().agentPreset}</Text>
            <CliIgnoresNote locale={props.locale} cliName={props.cliName} />
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={PRESETS} key={(p) => p.id}>
                {(p) => {
                  const active = () => props.activePresetId() === p().id;
                  return (
                    <View
                      role="button"
                      class={`px-2.5 ${height("py-1")} rounded-lg border transition-colors active:scale-95 focus-visible:ring-2 focus-visible:ring-ring ${
                        active()
                          ? "bg-primary border-primary"
                          : "bg-background border-border hover:bg-muted"
                      }`}
                      onPress={() => props.onSelectPreset(p().id)}
                    >
                      <Text
                        class={`text-xs font-medium ${
                          active() ? "text-primary-foreground" : "text-foreground"
                        }`}
                      >
                        {L(PRESET_LABEL_KEYS[p().id] ?? "presets.fast")}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          <View class={`${props.desktop ? "px-0" : "px-4"} py-3.5 flex-col gap-1.5`}>
            <Text class="text-sm font-medium text-foreground">{L("settings.customSysPrompt")}</Text>
            <Input
              multiline
              class="w-full min-h-14 px-3 py-2 rounded-lg bg-background border border-border text-xs text-foreground placeholder:text-muted-foreground"
              placeholder={L("settings.customSysPromptPlaceholder")}
              value={props.customSystemPrompt()}
              onChange={(e) => props.onCustomSystemPromptChange(e.value)}
            />
          </View>
        </SettingsGroup>
      </View>

      {/* Section 2: Long-Term Persistent Memory */}
      <View class="flex-col gap-1.5">
        <SectionLabel id="memory.title" title={L("memory.title")} />
        <SettingsGroup padded class="flex-col gap-3">
          <View class="flex-row items-center gap-2">
            <Input
              class={`flex-1 px-3 ${props.desktop ? "py-1.5" : "min-h-11 py-2"} rounded-lg bg-background border border-input text-sm text-foreground placeholder:text-muted-foreground`}
              placeholder={L("memory.placeholder")}
              value={draft()}
              onChange={(e) => draft.set(e.value)}
              onSubmit={submitMemory}
            />
            <View
              role="button"
              class={`px-3.5 ${height("py-1.5")} rounded-lg bg-primary hover:opacity-90 active:scale-95 transition-all`}
              onPress={submitMemory}
            >
              <Text class="text-xs font-medium text-primary-foreground">{L("common.add")}</Text>
            </View>
          </View>

          <If
            when={props.memories().length > 0}
            else={
              <View class="py-3 items-center gap-2">
                <Text class="text-xs text-muted-foreground">{L("memory.emptyHint")}</Text>
                <View class="flex-row flex-wrap justify-center gap-1.5">
                  <View
                    role="button"
                    class={`px-2.5 ${height("py-1")} rounded-lg border border-border bg-background hover:bg-muted`}
                    onPress={() => props.onAddMemory(L("memory.starter1"))}
                  >
                    <Text class="text-xs text-foreground">+ {L("memory.starter1")}</Text>
                  </View>
                  <View
                    role="button"
                    class={`px-2.5 ${height("py-1")} rounded-lg border border-border bg-background hover:bg-muted`}
                    onPress={() => props.onAddMemory(L("memory.starter2"))}
                  >
                    <Text class="text-xs text-foreground">+ {L("memory.starter2")}</Text>
                  </View>
                </View>
              </View>
            }
          >
            <View class="flex-col border-t border-border/60">
              <Each of={props.memories()} key={(m) => m.id}>
                {(mem, idx) => (
                  <View
                    class={`py-2.5 flex-row items-center justify-between gap-3 ${
                      idx() > 0 ? "border-t border-border/60" : ""
                    }`}
                  >
                    <View class="flex-1 min-w-0 flex-col gap-0.5">
                      <Text
                        class={`text-sm leading-4 ${
                          mem().enabled ? "text-foreground" : "text-muted-foreground line-through"
                        }`}
                      >
                        {mem().content}
                      </Text>
                      <If when={Boolean(mem().scope && mem().scope !== "global")}>
                        <Text class="text-xs text-muted-foreground">
                          {L("memory.onlyIn", { name: scopeLabel(mem().scope ?? "") })}
                        </Text>
                      </If>
                    </View>
                    <View class="flex-row items-center gap-2">
                      <Switch
                        class={props.desktop ? "" : "min-w-11 min-h-11 items-center justify-center"}
                        checked={mem().enabled}
                        accessibilityLabel={mem().content}
                        onChange={() => props.onToggleMemory(mem().id)}
                        trackClass="w-9 h-5 rounded-full bg-foreground/15 checked:bg-primary p-0.5 transition-colors"
                        thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
                      />
                      <ConfirmActionButton
                        label={L("common.delete")}
                        confirmLabel={L("common.deleteShort")}
                        accessibilityLabel={L("memory.deleteMemory")}
                        onConfirm={() => props.onDeleteMemory(mem().id)}
                      />
                    </View>
                  </View>
                )}
              </Each>
            </View>
          </If>
        </SettingsGroup>
      </View>

      {/* Section 3: Custom Slash Skills */}
      <View class="flex-col gap-1.5">
        <SectionLabel id="settings.customSkills" title={L("settings.customSkills", { count: props.customSkills().length })} />
        <SettingsGroup padded class="flex-col gap-3">
          <If when={props.customSkills().length > 0}>
            <View class="flex-col">
              <Each of={props.customSkills()} key={(sk) => sk.id}>
                {(sk, idx) => (
                  <View
                    class={`py-2.5 flex-row items-center justify-between gap-2 ${
                      idx() > 0 ? "border-t border-border/60" : ""
                    }`}
                  >
                    <View class="flex-1 min-w-0">
                      <Text class="text-sm font-medium text-foreground">{sk().command}</Text>
                      <Text class="text-xs text-muted-foreground" style={{ numberOfLines: 1 }}>
                        {describeSkill(sk(), props.locale()).desc}
                      </Text>
                    </View>
                    <If
                      when={!sk().id.startsWith("skill-builtin-") && !sk().id.startsWith("skill-user-")}
                      else={
                        <View class="shrink-0 px-2 py-0.5 rounded bg-muted">
                          <Text class="text-xs text-muted-foreground">
                            {sk().id.startsWith("skill-user-")
                              ? L("settings.skillLocalFile")
                              : L("settings.skillBuiltIn")}
                          </Text>
                        </View>
                      }
                    >
                      <ConfirmActionButton
                        label={L("common.delete")}
                        confirmLabel={L("common.deleteShort")}
                        onConfirm={() => props.onDeleteCustomSkill(sk().id)}
                      />
                    </If>
                  </View>
                )}
              </Each>
            </View>
          </If>
          <View class={props.desktop ? "flex-row gap-2" : "flex-col gap-2"}>
            <Input
              class={`${props.desktop ? "w-28 py-1.5" : "w-full min-h-11 py-2"} px-2.5 rounded-lg bg-background border border-input text-xs text-foreground`}
              placeholder="/translate"
              value={newSkillCmd()}
              onChange={(e) => newSkillCmd.set(e.value)}
            />
            <View class="flex-1 flex-row gap-2">
              <Input
                class={`flex-1 px-2.5 ${props.desktop ? "py-1.5" : "min-h-11 py-2"} rounded-lg bg-background border border-input text-xs text-foreground placeholder:text-muted-foreground`}
                placeholder={L("settings.skillPromptPlaceholder")}
                value={newSkillPrompt()}
                onChange={(e) => newSkillPrompt.set(e.value)}
                onSubmit={submitSkill}
              />
              <View
                role="button"
                class={`px-3 ${height("py-1.5")} rounded-lg bg-primary active:scale-95 transition-all ${
                  newSkillCmd().trim() && newSkillPrompt().trim() ? "hover:opacity-90" : "opacity-50"
                }`}
                onPress={submitSkill}
              >
                <Text class="text-xs font-medium text-primary-foreground">{L("common.add")}</Text>
              </View>
            </View>
          </View>
        </SettingsGroup>
      </View>

      {/* Section 4: Context Retrieval */}
      <View class="flex-col gap-1.5">
        <SectionLabel id="advanced.sectionIntelligence" title={L("advanced.sectionIntelligence")} />
        <SettingsGroup>
          <SwitchRow
            label={L("advanced.localRag")}
            desc={L("settings.localRagDesc")}
            checked={props.localRag()}
            last
            onToggle={props.onToggleLocalRag}
          />
        </SettingsGroup>
      </View>
    </View>
  );
}
