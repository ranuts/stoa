import { signal, Text, View } from "nsh";
import { Input, Switch } from "nsh/base";
import { Icon } from "../Icon";
import type { SettingsModalProps } from "./shared";

export function MemoryTab(props: SettingsModalProps) {
  const newMemoryText = signal("");
  const zh = () => props.locale() === "zh";

  const commitMemory = () => {
    const v = newMemoryText().trim();
    if (!v) return;
    props.onAddMemory(v);
    newMemoryText.set("");
  };

  return (
    <View class="flex-col gap-4">
      <View>
        <Text class="text-[15px] font-medium text-foreground">
          {zh() ? "长期记忆" : "Memory"}
        </Text>
        <Text class="text-[12px] text-muted-foreground mt-1">
          {zh()
            ? "已开启的记忆会自动融入每段对话，无需重复交代你的背景与偏好。"
            : "Enabled memories automatically carry across conversations without repeating context."}
        </Text>
      </View>

      <View class="rounded-xl bg-card border border-border p-3 flex-row items-center gap-2">
        <Input
          class="flex-1 text-[12.5px] text-foreground bg-transparent border-0"
          placeholder={
            zh()
              ? "添加一条记忆，如：回答优先给极简 TypeScript 代码…"
              : "Add a memory, e.g. Prefer concise TypeScript solutions…"
          }
          value={newMemoryText()}
          onChange={(e) => newMemoryText.set(e.value)}
          onSubmit={commitMemory}
        />
        <View
          role="button"
          class="px-3 py-1.5 rounded-[8px] bg-primary active:scale-[0.96] transition-all duration-150"
          onPress={commitMemory}
        >
          <Text class="text-[11.5px] font-medium text-primary-foreground">
            {zh() ? "添加" : "Add"}
          </Text>
        </View>
      </View>

      <If
        when={props.memories().length > 0}
        else={
          <View class="rounded-xl bg-secondary/60 border border-border p-5 flex-col items-center gap-2.5">
            <Icon name="sparkles" size={18} tone="muted" />
            <Text class="text-[12.5px] text-muted-foreground text-center">
              {zh()
                ? "还没有保存的记忆 · 点下方示例快速添加"
                : "No memories yet · Click a starter below"}
            </Text>
            <View class="flex-row flex-wrap justify-center gap-1.5 pt-1">
              <Each
                of={
                  zh()
                    ? [
                        "我是全栈工程师，优先给简洁可执行的代码",
                        "所有回复默认使用中文，技术术语保留英文",
                        "除非我要求，否则不要写长篇开场白和总结",
                      ]
                    : [
                        "I am a full-stack engineer; prefer concise code",
                        "Skip filler intros and conclusions",
                      ]
                }
              >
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
                <Text class="flex-1 text-[12.5px] text-foreground">{mem().content}</Text>
                <View class="flex-row items-center gap-2">
                  <Switch
                    checked={mem().enabled}
                    onChange={() => props.onToggleMemory(mem().id)}
                    trackClass="w-8 h-4.5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                    thumbClass="w-3.5 h-3.5 rounded-full bg-background shadow-sm checked:translate-x-3.5 transition-transform"
                  />
                  <View
                    role="button"
                    accessibilityLabel={zh() ? "删除记忆" : "Delete memory"}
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
