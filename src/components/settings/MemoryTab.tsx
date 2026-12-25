import { signal, Text, View } from "nsh";
import { Input, Switch } from "nsh/base";
import { tr, type I18nKey } from "../../i18n";
import { Icon } from "../Icon";
import type { SettingsModalProps } from "./shared";

export function MemoryTab(props: SettingsModalProps) {
  const newMemoryText = signal("");
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);

  const commitMemory = () => {
    const v = newMemoryText().trim();
    if (!v) return;
    props.onAddMemory(v);
    newMemoryText.set("");
  };

  return (
    <View class="flex-col gap-4">
      <View>
        <Text class="text-[15px] font-medium text-foreground">{L("memory.title")}</Text>
        <Text class="text-[12px] text-muted-foreground mt-1">{L("memory.subtitle")}</Text>
      </View>

      <View class="rounded-xl bg-card border border-border p-3 flex-row items-center gap-2">
        <Input
          class="flex-1 text-[12.5px] text-foreground bg-transparent border-0"
          placeholder={L("memory.placeholder")}
          value={newMemoryText()}
          onChange={(e) => newMemoryText.set(e.value)}
          onSubmit={commitMemory}
        />
        <View
          role="button"
          class="px-3 py-1.5 rounded-[8px] bg-primary active:scale-[0.96] transition-all duration-150"
          onPress={commitMemory}
        >
          <Text class="text-[11.5px] font-medium text-primary-foreground">{L("common.add")}</Text>
        </View>
      </View>

      <If
        when={props.memories().length > 0}
        else={
          <View class="rounded-xl bg-secondary/60 border border-border p-5 flex-col items-center gap-2.5">
            <Icon name="sparkles" size={18} tone="muted" />
            <Text class="text-[12.5px] text-muted-foreground text-center">
              {L("memory.emptyHint")}
            </Text>
            <View class="flex-row flex-wrap justify-center gap-1.5 pt-1">
              <Each of={[L("memory.starter1"), L("memory.starter2")]}>
                {(sample) => (
                  <View
                    role="button"
                    class="px-2.5 py-1 rounded-[8px] bg-card border border-border hover:bg-muted/80 active:scale-[0.97] transition-all duration-150"
                    onPress={() => props.onAddMemory(sample())}
                  >
                    <Text class="text-[11.5px] text-foreground">+ {sample()}</Text>
                  </View>
                )}
              </Each>
            </View>
          </View>
        }
      >
        <View class="rounded-xl bg-card border border-border overflow-hidden">
          <Each of={props.memories()}>
            {(mem, idx) => (
              <View
                class={`px-4 py-3 flex-row items-center justify-between gap-3 ${
                  idx() < props.memories().length - 1 ? "border-b border-border" : ""
                }`}
              >
                <View class="flex-1 min-w-0 flex-col gap-0.5">
                  <Text class="text-[12.5px] text-foreground">{mem().content}</Text>
                  <If when={Boolean(mem().scope && mem().scope !== "global")}>
                    <Text class="text-[10.5px] text-muted-foreground">
                      @{mem().scope}
                    </Text>
                  </If>
                </View>
                <View class="flex-row items-center gap-2">
                  <Switch
                    checked={mem().enabled}
                    onChange={() => props.onToggleMemory(mem().id)}
                    trackClass="w-8 h-4.5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                    thumbClass="w-3.5 h-3.5 rounded-full bg-background shadow-sm checked:translate-x-3.5 transition-transform"
                  />
                  <View
                    role="button"
                    accessibilityLabel={L("memory.deleteMemory")}
                    class="w-6 h-6 rounded-md items-center justify-center opacity-60 hover:opacity-100 hover:bg-muted"
                    onPress={() => props.onDeleteMemory(mem().id)}
                  >
                    <Text class="text-[13px] text-muted-foreground">×</Text>
                  </View>
                </View>
              </View>
            )}
          </Each>
        </View>
      </If>
    </View>
  );
}
