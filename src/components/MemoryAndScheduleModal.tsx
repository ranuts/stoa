import { Scroll, Text, View, signal } from "nsh";
import { Input, Switch } from "nsh/base";
import type { Locale } from "../i18n";
import type { MemoryItem, ScheduledTask } from "../types";
import { Icon } from "./Icon";

export type HubTab = "memory" | "scheduled";

export interface MemoryAndScheduleModalProps {
  locale: () => Locale;
  activeTab: () => HubTab;
  onSelectTab: (tab: HubTab) => void;
  memories: () => MemoryItem[];
  onAddMemory: (content: string) => void;
  onToggleMemory: (id: string) => void;
  onDeleteMemory: (id: string) => void;
  tasks: () => ScheduledTask[];
  onAddTask: (title: string, prompt: string, intervalMins: number) => void;
  onToggleTask: (id: string) => void;
  onRunTaskNow: (task: ScheduledTask) => void;
  onDeleteTask: (id: string) => void;
  onClose: () => void;
}

export function MemoryAndScheduleModal(props: MemoryAndScheduleModalProps) {
  const zh = () => props.locale() === "zh";
  const newMemory = signal("");
  const newTaskTitle = signal("");
  const newTaskPrompt = signal("");
  const newTaskInterval = signal(60);

  return (
    <View class="absolute inset-0 items-center justify-center p-6">
      <View
        role="button"
        class="absolute inset-0"
        style={{ backgroundColor: "rgba(0, 0, 0, 0.28)" }}
        onPress={props.onClose}
      />
      <View class="w-[600px] max-w-full h-[460px] max-h-full rounded-[20px] bg-background border border-border shadow-2xl overflow-hidden flex-col">
        {/* Top Tab Header */}
        <View class="px-5 py-3.5 border-b border-border flex-row items-center justify-between">
          <View class="p-0.5 rounded-[10px] bg-muted flex-row">
            <View
              role="button"
              class={`px-3 py-1.5 rounded-[8px] flex-row items-center gap-1.5 transition-colors ${
                props.activeTab() === "memory" ? "bg-card" : ""
              }`}
              onPress={() => props.onSelectTab("memory")}
            >
              <Icon name="sparkles" size={13} tone="foreground" />
              <Text class="text-[12.5px] font-medium text-foreground">
                {zh() ? "长期记忆" : "Memory"}
              </Text>
            </View>
            <View
              role="button"
              class={`px-3 py-1.5 rounded-[8px] flex-row items-center gap-1.5 transition-colors ${
                props.activeTab() === "scheduled" ? "bg-card" : ""
              }`}
              onPress={() => props.onSelectTab("scheduled")}
            >
              <Icon name="sliders" size={13} tone="foreground" />
              <Text class="text-[12.5px] font-medium text-foreground">
                {zh() ? "本地定时任务" : "Scheduled Tasks"}
              </Text>
            </View>
          </View>

          <View
            role="button"
            class="px-2.5 py-1 rounded-[8px] bg-muted hover:bg-muted/80"
            onPress={props.onClose}
          >
            <Text class="text-[12px] font-medium text-foreground">{zh() ? "完成" : "Done"}</Text>
          </View>
        </View>

        {/* TAB 1: PERSISTENT MEMORY */}
        <If when={props.activeTab() === "memory"}>
          <View class="flex-1 flex-col p-5 gap-3">
            <Text class="text-[12px] text-muted-foreground">
              {zh()
                ? "开启的记忆会自动注入每次本地与云端对话，让模型长期记住你的偏好与工作背景。"
                : "Enabled memories are automatically injected into every local and cloud conversation."}
            </Text>

            <View class="flex-row gap-2">
              <Input
                class="flex-1 px-3 py-2 rounded-[10px] bg-card border border-border text-[13px] text-foreground"
                placeholder={
                  zh()
                    ? "例如：我是 TypeScript 工程师，回答请直接给精简代码…"
                    : "e.g. I prefer concise TypeScript answers with minimal prose…"
                }
                value={newMemory()}
                onChange={(e) => newMemory.set(e.value)}
                onSubmit={() => {
                  const text = newMemory().trim();
                  if (!text) return;
                  props.onAddMemory(text);
                  newMemory.set("");
                }}
              />
              <View
                role="button"
                class="px-3.5 py-2 rounded-[10px] bg-primary justify-center active:scale-[0.97] transition-all duration-150"
                onPress={() => {
                  const text = newMemory().trim();
                  if (!text) return;
                  props.onAddMemory(text);
                  newMemory.set("");
                }}
              >
                <Text class="text-[12px] font-medium text-primary-foreground">
                  {zh() ? "记住" : "Save"}
                </Text>
              </View>
            </View>

            <Scroll class="flex-1">
              <If
                when={props.memories().length > 0}
                else={
                  <View class="py-10 items-center">
                    <Text class="text-[12.5px] text-muted-foreground">
                      {zh() ? "暂无保存的长期记忆" : "No saved memories yet"}
                    </Text>
                  </View>
                }
              >
                <View class="rounded-[14px] bg-card border border-border overflow-hidden">
                  <Each of={props.memories()}>
                    {(mem, idx) => (
                      <View
                        class={`px-3.5 py-2.5 flex-row items-center justify-between gap-3 ${
                          idx() < props.memories().length - 1 ? "border-b border-border" : ""
                        }`}
                      >
                        <Text class="flex-1 text-[13px] text-foreground">{mem().content}</Text>
                        <View class="flex-row items-center gap-2">
                          <Switch
                            checked={mem().enabled}
                            onChange={() => props.onToggleMemory(mem().id)}
                            trackClass="w-8 h-4.5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                            thumbClass="w-3.5 h-3.5 rounded-full bg-background shadow-sm checked:translate-x-3.5 transition-transform"
                          />
                          <View
                            role="button"
                            class="px-1.5 py-0.5"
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
            </Scroll>
          </View>
        </If>

        {/* TAB 2: LOCAL SCHEDULED TASKS */}
        <If when={props.activeTab() === "scheduled"}>
          <View class="flex-1 flex-col p-5 gap-3">
            <Text class="text-[12px] text-muted-foreground">
              {zh()
                ? "配合后台菜单栏常驻，按设定周期自动唤醒本地模型执行任务并推送 macOS 通知。"
                : "Runs automatically on schedule while Stoa stays alive in the menu bar and notifies on completion."}
            </Text>

            <View class="flex-col gap-2 rounded-[14px] bg-card border border-border p-3">
              <View class="flex-row gap-2">
                <Input
                  class="w-[150px] px-2.5 py-1.5 rounded-[8px] bg-background border border-border text-[12.5px] text-foreground"
                  placeholder={zh() ? "任务名称（如：早间行情）" : "Task title"}
                  value={newTaskTitle()}
                  onChange={(e) => newTaskTitle.set(e.value)}
                />
                <View
                  role="button"
                  class="px-2.5 py-1.5 rounded-[8px] bg-muted justify-center"
                  onPress={() => {
                    const order = [15, 60, 240, 1440];
                    const next = order[(order.indexOf(newTaskInterval()) + 1) % order.length];
                    newTaskInterval.set(next);
                  }}
                >
                  <Text class="text-[11.5px] font-medium text-foreground">
                    {newTaskInterval() >= 60
                      ? `${newTaskInterval() / 60}h`
                      : `${newTaskInterval()}m`}
                  </Text>
                </View>
                <View
                  role="button"
                  class="px-3 py-1.5 rounded-[8px] bg-primary justify-center ml-auto active:scale-[0.97]"
                  onPress={() => {
                    const title = newTaskTitle().trim();
                    const prompt = newTaskPrompt().trim();
                    if (!title || !prompt) return;
                    props.onAddTask(title, prompt, newTaskInterval());
                    newTaskTitle.set("");
                    newTaskPrompt.set("");
                  }}
                >
                  <Text class="text-[12px] font-medium text-primary-foreground">
                    {zh() ? "创建" : "Create"}
                  </Text>
                </View>
              </View>
              <Input
                class="w-full px-2.5 py-1.5 rounded-[8px] bg-background border border-border text-[12.5px] text-foreground"
                placeholder={
                  zh()
                    ? "定时执行的指令，例如：汇总今天 A 股和美股主要指数表现…"
                    : "Prompt to execute on schedule…"
                }
                value={newTaskPrompt()}
                onChange={(e) => newTaskPrompt.set(e.value)}
              />
            </View>

            <Scroll class="flex-1">
              <If
                when={props.tasks().length > 0}
                else={
                  <View class="py-8 items-center">
                    <Text class="text-[12.5px] text-muted-foreground">
                      {zh() ? "暂无定时任务" : "No scheduled tasks yet"}
                    </Text>
                  </View>
                }
              >
                <View class="rounded-[14px] bg-card border border-border overflow-hidden">
                  <Each of={props.tasks()}>
                    {(tk, idx) => (
                      <View
                        class={`px-3.5 py-2.5 flex-row items-center justify-between gap-2 ${
                          idx() < props.tasks().length - 1 ? "border-b border-border" : ""
                        }`}
                      >
                        <View class="flex-1 min-w-0">
                          <Text class="text-[13px] font-medium text-foreground">
                            {tk().title} ·{" "}
                            {tk().intervalMins >= 60
                              ? `${tk().intervalMins / 60}h`
                              : `${tk().intervalMins}m`}
                          </Text>
                          <Text class="text-[11.5px] text-muted-foreground" style={{ numberOfLines: 1 }}>
                            {tk().prompt}
                          </Text>
                        </View>
                        <View class="flex-row items-center gap-2">
                          <View
                            role="button"
                            class="px-2 py-1 rounded-[6px] bg-muted hover:bg-muted/80 active:scale-[0.95]"
                            onPress={() => props.onRunTaskNow(tk())}
                          >
                            <Text class="text-[11px] font-medium text-foreground">
                              {zh() ? "立即跑" : "Run"}
                            </Text>
                          </View>
                          <Switch
                            checked={tk().enabled}
                            onChange={() => props.onToggleTask(tk().id)}
                            trackClass="w-8 h-4.5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                            thumbClass="w-3.5 h-3.5 rounded-full bg-background shadow-sm checked:translate-x-3.5 transition-transform"
                          />
                          <View
                            role="button"
                            class="px-1 py-0.5"
                            onPress={() => props.onDeleteTask(tk().id)}
                          >
                            <Text class="text-[13px] text-muted-foreground">×</Text>
                          </View>
                        </View>
                      </View>
                    )}
                  </Each>
                </View>
              </If>
            </Scroll>
          </View>
        </If>
      </View>
    </View>
  );
}
