import { signal, Text, View } from "nsh";
import { Input, Switch } from "nsh/base";
import { tr, type I18nKey } from "../../i18n";
import { PRESETS } from "../../presets";
import {
  ConfirmActionButton,
  SectionLabel,
  SettingsPageHeader,
  SwitchRow,
  type SettingsModalProps,
} from "./shared";

/**
 * Assistant Tab (merges Persona/Presets, Persistent Memory, Custom /Skills,
 * and Local RAG into one cohesive "How Stoa thinks and remembers" surface).
 */
export function MemoryTab(props: SettingsModalProps) {
  const draft = signal("");
  const newSkillCmd = signal("");
  const newSkillPrompt = signal("");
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
    <View class="flex-col gap-5">
      <SettingsPageHeader
        title={L("settings.tabAssistant")}
        subtitle={L("settings.assistantSubtitle")}
      />

      {/* Section 1: Agent Persona & System Prompt */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.sectionPersona")} />
        <View class="rounded-xl bg-card border border-border/80">
          <View class="px-4 py-3 border-b border-border/70 flex-col gap-2">
            <Text class="text-[13px] font-medium text-foreground">{props.t().agentPreset}</Text>
            <View class="flex-row flex-wrap gap-1.5">
              <Each of={PRESETS} key={(p) => p.id}>
                {(p) => {
                  const active = () => props.activePresetId() === p().id;
                  return (
                    <View
                      role="button"
                      class={`px-2.5 py-1 rounded-[8px] border transition-all duration-150 active:scale-[0.96] focus-visible:ring-2 focus-visible:ring-ring ${
                        active()
                          ? "bg-primary border-primary"
                          : "bg-secondary/70 border-border/80 hover:bg-muted/80"
                      }`}
                      onPress={() => props.onSelectPreset(p().id)}
                    >
                      <Text
                        class={`text-[11.5px] font-medium ${
                          active() ? "text-primary-foreground" : "text-foreground"
                        }`}
                      >
                        {p().label}
                      </Text>
                    </View>
                  );
                }}
              </Each>
            </View>
          </View>

          <View class="px-4 py-3 flex-col gap-1.5">
            <Text class="text-[13px] font-medium text-foreground">{L("settings.customSysPrompt")}</Text>
            <Input
              multiline
              class="w-full min-h-[58px] px-3 py-2 rounded-[9px] bg-background border border-border/80 text-[12px] text-foreground"
              placeholder={L("settings.customSysPromptPlaceholder")}
              value={props.customSystemPrompt()}
              onChange={(e) => props.onCustomSystemPromptChange(e.value)}
            />
          </View>
        </View>
      </View>

      {/* Section 2: Long-Term Persistent Memory */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("memory.title")} />
        <View class="rounded-xl bg-card border border-border/80 p-3.5 flex-col gap-3">
          <View class="flex-row items-center gap-2">
            <Input
              class="flex-1 px-3 py-1.5 rounded-[8px] bg-background border border-input text-[12.5px] text-foreground"
              placeholder={L("memory.placeholder")}
              value={draft()}
              onChange={(e) => draft.set(e.value)}
              onSubmit={submitMemory}
            />
            <View
              role="button"
              class="px-3.5 py-1.5 rounded-[8px] bg-primary hover:opacity-90 active:scale-95 transition-all"
              onPress={submitMemory}
            >
              <Text class="text-[12px] font-medium text-primary-foreground">{L("common.add")}</Text>
            </View>
          </View>

          <If
            when={props.memories().length > 0}
            else={
              <View class="py-3 items-center gap-2">
                <Text class="text-[12px] text-muted-foreground">{L("memory.emptyHint")}</Text>
                <View class="flex-row flex-wrap justify-center gap-1.5">
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-full bg-secondary hover:bg-muted/80"
                    onPress={() => props.onAddMemory(L("memory.starter1"))}
                  >
                    <Text class="text-[11.5px] text-foreground">+ {L("memory.starter1")}</Text>
                  </View>
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-full bg-secondary hover:bg-muted/80"
                    onPress={() => props.onAddMemory(L("memory.starter2"))}
                  >
                    <Text class="text-[11.5px] text-foreground">+ {L("memory.starter2")}</Text>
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
                        class={`text-[12.5px] leading-[18px] ${
                          mem().enabled ? "text-foreground" : "text-muted-foreground line-through"
                        }`}
                      >
                        {mem().content}
                      </Text>
                      <If when={Boolean(mem().scope && mem().scope !== "global")}>
                        <Text class="text-[10.5px] text-muted-foreground">
                          workspace: {mem().scope}
                        </Text>
                      </If>
                    </View>
                    <View class="flex-row items-center gap-2">
                      <Switch
                        checked={mem().enabled}
                        onChange={() => props.onToggleMemory(mem().id)}
                        trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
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
        </View>
      </View>

      {/* Section 3: Custom Slash Skills */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("settings.customSkills", { count: props.customSkills().length })} />
        <View class="rounded-xl bg-card border border-border/80 p-3.5 flex-col gap-2.5">
          <If when={props.customSkills().length > 0}>
            <View class="flex-col gap-1.5">
              <Each of={props.customSkills()} key={(sk) => sk.id}>
                {(sk) => (
                  <View class="px-3 py-2 rounded-[9px] bg-secondary/50 border border-border/60 flex-row items-center justify-between gap-2">
                    <View class="flex-1 min-w-0">
                      <Text class="text-[12.5px] font-medium text-accent">{sk().command}</Text>
                      <Text class="text-[11px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                        {sk().prompt}
                      </Text>
                    </View>
                    <ConfirmActionButton
                      label={L("common.delete")}
                      confirmLabel={L("common.deleteShort")}
                      onConfirm={() => props.onDeleteCustomSkill(sk().id)}
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>
          <View class={props.desktop ? "flex-row gap-2" : "flex-col gap-2"}>
            <Input
              class={`${props.desktop ? "w-[104px]" : "w-full"} px-2.5 py-1.5 rounded-[8px] bg-background border border-input text-[12px] text-foreground`}
              placeholder="/translate"
              value={newSkillCmd()}
              onChange={(e) => newSkillCmd.set(e.value)}
            />
            <View class="flex-1 flex-row gap-2">
              <Input
                class="flex-1 px-2.5 py-1.5 rounded-[8px] bg-background border border-input text-[12px] text-foreground"
                placeholder={L("settings.skillPromptPlaceholder")}
                value={newSkillPrompt()}
                onChange={(e) => newSkillPrompt.set(e.value)}
                onSubmit={submitSkill}
              />
              <View
                role="button"
                class={`px-3 py-1.5 rounded-[8px] bg-primary active:scale-95 transition-all ${
                  newSkillCmd().trim() && newSkillPrompt().trim() ? "hover:opacity-90" : "opacity-50"
                }`}
                onPress={submitSkill}
              >
                <Text class="text-[11.5px] font-medium text-primary-foreground">{L("common.add")}</Text>
              </View>
            </View>
          </View>
        </View>
      </View>

      {/* Section 4: Context Retrieval */}
      <View class="flex-col gap-1.5">
        <SectionLabel title={L("advanced.sectionIntelligence")} />
        <View class="rounded-xl bg-card border border-border/80">
          <SwitchRow
            label={L("advanced.localRag")}
            desc={L("settings.localRagDesc")}
            checked={props.localRag()}
            last
            onToggle={props.onToggleLocalRag}
          />
        </View>
      </View>
    </View>
  );
}
