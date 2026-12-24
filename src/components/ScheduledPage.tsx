import { Scroll, Text, View, signal } from "nsh";
import { Input, Switch } from "nsh/base";
import type { Locale } from "../i18n";
import type { ScheduledTask } from "../types";
import { Icon, type IconName } from "./Icon";

export interface ScheduledPageProps {
  locale: () => Locale;
  tasks: () => ScheduledTask[];
  onAddTask: (title: string, prompt: string, intervalMins: number) => void;
  onToggleTask: (id: string) => void;
  onRunTaskNow: (task: ScheduledTask) => void;
  onDeleteTask: (id: string) => void;
  onBackToChat: () => void;
}

const STARTER_TEMPLATES: Array<{
  icon: IconName;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  promptZh: string;
  promptEn: string;
  intervalMins: number;
}> = [
  {
    icon: "sparkles",
    titleZh: "每日股市行情简报",
    titleEn: "Daily Market Brief",
    descZh: "每 24 小时自动汇总 A 股、港股与美股核心指数表现",
    descEn: "Summarize A-share, HK, and US major indices every 24h",
    promptZh: "查询今天最新的 A 股、港股和美股主要指数行情，用简洁表格汇总并给出一句话点评。",
    promptEn: "Fetch today's latest major stock market indices and summarize in a concise table.",
    intervalMins: 1440,
  },
  {
    icon: "folder",
    titleZh: "本地工作区变更巡检",
    titleEn: "Workspace Health Check",
    descZh: "每 4 小时检查当前绑定目录的关键文件与待办事项",
    descEn: "Inspect bound workspace files and pending TODOs every 4h",
    promptZh: "分析当前工作区目录下的最新改动与潜在问题，列出 3 条最优先的处理建议。",
    promptEn: "Inspect the bound workspace directory and list the top 3 actionable items.",
    intervalMins: 240,
  },
  {
    icon: "book-open",
    titleZh: "本地天气与出行提醒",
    titleEn: "Local Weather Digest",
    descZh: "每天自动查一次实时天气与穿衣建议并推送通知",
    descEn: "Check real-time weather and send a daily macOS notification",
    promptZh: "查询今天成都的实时天气与温度区间，给出简短的穿衣和带伞建议。",
    promptEn: "Check today's real-time local weather and give brief outfit advice.",
    intervalMins: 1440,
  },
];

function formatInterval(mins: number, zh: boolean): string {
  if (mins >= 1440) return zh ? "每天" : "Daily";
  if (mins >= 60) return zh ? `每 ${mins / 60} 小时` : `Every ${mins / 60}h`;
  return zh ? `每 ${mins} 分钟` : `Every ${mins}m`;
}

function formatLastRun(ts: number | undefined, zh: boolean): string {
  if (!ts) return zh ? "尚未运行" : "Never run";
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return zh ? `上次运行 ${hh}:${mm}` : `Last run ${hh}:${mm}`;
}

export function ScheduledPage(props: ScheduledPageProps) {
  const zh = () => props.locale() === "zh";
  const creating = signal(false);
  const titleDraft = signal("");
  const promptDraft = signal("");
  const intervalDraft = signal(1440);

  const INTERVAL_OPTIONS = [
    { mins: 15, zh: "每 15 分钟", en: "15m" },
    { mins: 60, zh: "每小时", en: "1h" },
    { mins: 240, zh: "每 4 小时", en: "4h" },
    { mins: 1440, zh: "每天", en: "Daily" },
  ];

  const submitTask = () => {
    const title = titleDraft().trim();
    const prompt = promptDraft().trim();
    if (!title || !prompt) return;
    props.onAddTask(title, prompt, intervalDraft());
    titleDraft.set("");
    promptDraft.set("");
    creating.set(false);
  };

  return (
    <Scroll class="flex-1 px-8 py-6">
      <View class="max-w-[700px] w-full self-center flex-col gap-6 pb-12">
        {/* Editorial Page Header */}
        <View class="flex-row items-end justify-between gap-4">
          <View class="flex-1">
            <Text class="text-[22px] font-medium text-foreground">
              {zh() ? "定时任务" : "Scheduled Tasks"}
            </Text>
            <Text class="text-[13px] text-muted-foreground mt-1">
              {zh()
                ? "在后台按周期自动唤醒本地模型执行指令，完成后推送 macOS 系统通知。"
                : "Automatically wake your local model on schedule and notify you when results are ready."}
            </Text>
          </View>
          <View
            role="button"
            class="px-3.5 py-2 rounded-[10px] bg-primary hover:opacity-90 active:scale-[0.97] flex-row items-center gap-1.5 transition-all duration-150"
            onPress={() => creating.update((v) => !v)}
          >
            <Icon name="plus" size={14} tone="primary-foreground" />
            <Text class="text-[12.5px] font-medium text-primary-foreground">
              {zh() ? "新建任务" : "New Task"}
            </Text>
          </View>
        </View>

        {/* Inline Creation Composer Card (only shown when user clicks New Task) */}
        <If when={creating()}>
          <View class="rounded-[16px] bg-card border border-border shadow-md p-4 flex-col gap-3">
            <View class="flex-row items-center justify-between">
              <Text class="text-[13.5px] font-medium text-foreground">
                {zh() ? "创建定时自动化" : "Create Automation"}
              </Text>
              <View class="flex-row items-center gap-1">
                <Each of={INTERVAL_OPTIONS}>
                  {(opt) => {
                    const active = () => intervalDraft() === opt().mins;
                    return (
                      <View
                        role="button"
                        class={`px-2.5 py-1 rounded-[8px] border transition-colors ${
                          active()
                            ? "bg-primary border-primary"
                            : "bg-secondary border-border hover:bg-muted/80"
                        }`}
                        onPress={() => intervalDraft.set(opt().mins)}
                      >
                        <Text
                          class={`text-[11.5px] font-medium ${
                            active() ? "text-primary-foreground" : "text-foreground"
                          }`}
                        >
                          {zh() ? opt().zh : opt().en}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            <Input
              class="w-full px-3 py-2 rounded-[10px] bg-background border border-border text-[13px] text-foreground"
              placeholder={zh() ? "任务标题，例如：早间行情简报" : "Task title, e.g. Morning Market Brief"}
              value={titleDraft()}
              onChange={(e) => titleDraft.set(e.value)}
            />

            <Input
              multiline
              class="w-full min-h-[72px] px-3 py-2 rounded-[10px] bg-background border border-border text-[13px] text-foreground"
              placeholder={
                zh()
                  ? "每次触发时要执行的完整指令…"
                  : "Instruction to execute whenever this task triggers…"
              }
              value={promptDraft()}
              onChange={(e) => promptDraft.set(e.value)}
            />

            <View class="flex-row justify-end gap-2">
              <View
                role="button"
                class="px-3 py-1.5 rounded-[10px] bg-secondary border border-border hover:bg-muted/80"
                onPress={() => creating.set(false)}
              >
                <Text class="text-[12px] text-foreground">{zh() ? "取消" : "Cancel"}</Text>
              </View>
              <View
                role="button"
                class="px-3.5 py-1.5 rounded-[10px] bg-primary hover:opacity-90 active:scale-[0.97] transition-all duration-150"
                onPress={submitTask}
              >
                <Text class="text-[12px] font-medium text-primary-foreground">
                  {zh() ? "保存任务" : "Save Task"}
                </Text>
              </View>
            </View>
          </View>
        </If>

        {/* Active Tasks List */}
        <If when={props.tasks().length > 0}>
          <View class="flex-col gap-2.5">
            <Text class="text-[11.5px] font-medium text-muted-foreground px-1">
              {zh() ? `我的任务 (${props.tasks().length})` : `Active Tasks (${props.tasks().length})`}
            </Text>
            <Each of={props.tasks()}>
              {(tk) => (
                <View class="rounded-[16px] bg-card border border-border p-4 flex-col gap-2.5 hover:border-foreground/20 transition-colors">
                  <View class="flex-row items-start justify-between gap-3">
                    <View class="flex-1 min-w-0">
                      <View class="flex-row items-center gap-2">
                        <Text class="text-[14px] font-medium text-foreground">{tk().title}</Text>
                        <View class="px-2 py-0.5 rounded-[6px] bg-secondary border border-border">
                          <Text class="text-[11px] text-muted-foreground">
                            {formatInterval(tk().intervalMins, zh())}
                          </Text>
                        </View>
                      </View>
                      <Text
                        class="text-[12.5px] text-muted-foreground mt-1 leading-[19px]"
                        style={{ numberOfLines: 2 }}
                      >
                        {tk().prompt}
                      </Text>
                    </View>
                    <Switch
                      checked={tk().enabled}
                      onChange={() => props.onToggleTask(tk().id)}
                      trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                      thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
                    />
                  </View>

                  <View class="flex-row items-center justify-between pt-2 border-t border-border">
                    <Text class="text-[11.5px] text-muted-foreground">
                      {formatLastRun(tk().lastRunAt, zh())}
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-[8px] bg-secondary border border-border hover:bg-muted/80 active:scale-[0.96] transition-all duration-150"
                        onPress={() => props.onRunTaskNow(tk())}
                      >
                        <Text class="text-[11.5px] font-medium text-foreground">
                          {zh() ? "立即执行" : "Run now"}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class="px-2 py-1 rounded-[8px] hover:bg-muted/80"
                        onPress={() => props.onDeleteTask(tk().id)}
                      >
                        <Text class="text-[11.5px] text-muted-foreground">
                          {zh() ? "删除" : "Delete"}
                        </Text>
                      </View>
                    </View>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>

        {/* Curated 1-Click Starter Templates */}
        <View class="flex-col gap-2.5">
          <Text class="text-[11.5px] font-medium text-muted-foreground px-1">
            {zh() ? "推荐模板 · 一键启用" : "Starter Templates · One-Click Setup"}
          </Text>
          <View class="flex-col gap-2">
            <Each of={STARTER_TEMPLATES}>
              {(tpl) => (
                <View
                  role="button"
                  class="rounded-[16px] bg-secondary/70 border border-border p-4 flex-row items-center justify-between gap-4 hover:bg-muted/70 hover:border-foreground/20 active:scale-[0.99] transition-all duration-150"
                  onPress={() =>
                    props.onAddTask(
                      zh() ? tpl().titleZh : tpl().titleEn,
                      zh() ? tpl().promptZh : tpl().promptEn,
                      tpl().intervalMins,
                    )
                  }
                >
                  <View class="flex-row items-start gap-3 flex-1 min-w-0">
                    <View class="w-8 h-8 rounded-[10px] bg-card border border-border items-center justify-center mt-0.5">
                      <Icon name={tpl().icon} size={15} tone="foreground" />
                    </View>
                    <View class="flex-1 min-w-0">
                      <Text class="text-[13.5px] font-medium text-foreground">
                        {zh() ? tpl().titleZh : tpl().titleEn}
                      </Text>
                      <Text class="text-[12px] text-muted-foreground mt-0.5">
                        {zh() ? tpl().descZh : tpl().descEn}
                      </Text>
                    </View>
                  </View>
                  <View class="px-2.5 py-1 rounded-[8px] bg-card border border-border">
                    <Text class="text-[11.5px] font-medium text-foreground">
                      {zh() ? "+ 添加" : "+ Add"}
                    </Text>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </View>
      </View>
    </Scroll>
  );
}
