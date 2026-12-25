import { Scroll, Text, View, signal } from "nsh";
import { Input, Switch } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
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
    icon: "folder",
    titleZh: "本地工作区变更巡检",
    titleEn: "Workspace Health Check",
    descZh: "每 4 小时检查当前绑定目录的关键文件、Git 状态与待办事项",
    descEn: "Inspect bound workspace files, git status, and pending TODOs every 4h",
    promptZh: "分析当前工作区目录下的最新改动与潜在问题，列出 3 条最优先的处理建议。",
    promptEn: "Inspect the bound workspace directory and list the top 3 actionable items.",
    intervalMins: 240,
  },
  {
    icon: "sparkles",
    titleZh: "每日技术动态摘要",
    titleEn: "Daily Tech Digest",
    descZh: "每 24 小时通过已连接的 Chrome 浏览器整理核心工程与 AI 动态",
    descEn: "Summarize key engineering and AI updates every 24h via Chrome MCP",
    promptZh: "检索今天最值得关注的 5 条 AI 与前端/系统工程技术动态，用简洁要点汇总并附上原始链接。",
    promptEn: "Fetch the top 5 engineering and AI updates today and summarize them with source links.",
    intervalMins: 1440,
  },
  {
    icon: "book-open",
    titleZh: "工作区周报草稿整理",
    titleEn: "Weekly Progress Draft",
    descZh: "每天自动梳理工作区近期改动，生成结构化进展草稿",
    descEn: "Review recent workspace changes daily and draft structured progress notes",
    promptZh: "读取当前工作区目录的近期提交与文档更新，整理一份简洁的进展摘要与下一步计划。",
    promptEn: "Review recent commits and docs in the workspace and draft a concise progress summary.",
    intervalMins: 1440,
  },
];

function formatInterval(mins: number, locale: Locale): string {
  if (mins >= 1440) return tr(locale, "scheduled.intervalDaily");
  if (mins >= 60) return tr(locale, "scheduled.intervalHours", { n: mins / 60 });
  return tr(locale, "scheduled.intervalMins", { n: mins });
}

function formatLastRun(ts: number | undefined, locale: Locale): string {
  if (!ts) return tr(locale, "scheduled.neverRun");
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return tr(locale, "scheduled.lastRun", { time: `${hh}:${mm}` });
}

export function ScheduledPage(props: ScheduledPageProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const creating = signal(false);
  const titleDraft = signal("");
  const promptDraft = signal("");
  const intervalDraft = signal(1440);

  const INTERVAL_OPTIONS: Array<{ mins: number; key: I18nKey }> = [
    { mins: 15, key: "scheduled.opt15m" },
    { mins: 60, key: "scheduled.opt1h" },
    { mins: 240, key: "scheduled.opt4h" },
    { mins: 1440, key: "scheduled.optDaily" },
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
    <Scroll class="flex-1" contentClass="px-4 sm:px-8 py-6">
      <View class="max-w-[700px] w-full self-center flex-col gap-6 pb-12">
        {/* Editorial Page Header with Back to Chat button */}
        <View class="flex-row flex-wrap items-end justify-between gap-3">
          <View class="flex-1 min-w-[200px]">
            <View
              role="button"
              class="self-start flex-row items-center gap-1 px-2 py-1 -ml-2 mb-1 rounded-lg hover:bg-muted/70 active:scale-95 transition-all"
              onPress={props.onBackToChat}
            >
              <Icon name="chevron-left" size={14} tone="muted" />
              <Text class="text-xs font-medium text-muted-foreground">
                {L("settings.backToChat")}
              </Text>
            </View>
            <Text class="text-[22px] font-medium text-foreground">{L("scheduled.title")}</Text>
            <Text class="text-[13px] text-muted-foreground mt-1">{L("scheduled.subtitle")}</Text>
          </View>
          <View
            role="button"
            class="px-3.5 py-2 rounded-[10px] bg-primary hover:opacity-90 active:scale-[0.97] flex-row items-center gap-1.5 transition-all duration-150"
            onPress={() => creating.update((v) => !v)}
          >
            <Icon name="plus" size={14} tone="primary-foreground" />
            <Text class="text-[12.5px] font-medium text-primary-foreground">
              {L("scheduled.newTask")}
            </Text>
          </View>
        </View>

        {/* Inline Creation Composer Card (only shown when user clicks New Task) */}
        <If when={creating()}>
          <View class="rounded-[16px] bg-card border border-border shadow-md p-4 flex-col gap-3">
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class="text-[13.5px] font-medium text-foreground">
                {L("scheduled.createTitle")}
              </Text>
              <View class="flex-row flex-wrap items-center gap-1">
                <Each of={INTERVAL_OPTIONS} key={(o) => String(o.mins)}>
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
                          {L(opt().key)}
                        </Text>
                      </View>
                    );
                  }}
                </Each>
              </View>
            </View>

            <Input
              autoFocus
              class="w-full px-3 py-2 rounded-[10px] bg-background border border-border text-[13px] text-foreground"
              placeholder={L("scheduled.titlePlaceholder")}
              value={titleDraft()}
              onChange={(e) => titleDraft.set(e.value)}
            />

            <Input
              multiline
              class="w-full min-h-[72px] px-3 py-2 rounded-[10px] bg-background border border-border text-[13px] text-foreground"
              placeholder={L("scheduled.promptPlaceholder")}
              value={promptDraft()}
              onChange={(e) => promptDraft.set(e.value)}
            />

            <View class="flex-row justify-end gap-2">
              <View
                role="button"
                class="px-3 py-1.5 rounded-[10px] bg-secondary border border-border hover:bg-muted/80"
                onPress={() => creating.set(false)}
              >
                <Text class="text-[12px] text-foreground">{L("common.cancel")}</Text>
              </View>
              <View
                role="button"
                class={`px-3.5 py-1.5 rounded-[10px] bg-primary active:scale-[0.97] transition-all duration-150 ${
                  titleDraft().trim() && promptDraft().trim() ? "hover:opacity-90" : "opacity-50"
                }`}
                onPress={submitTask}
              >
                <Text class="text-[12px] font-medium text-primary-foreground">
                  {L("scheduled.saveTask")}
                </Text>
              </View>
            </View>
          </View>
        </If>

        {/* Active Tasks List */}
        <If when={props.tasks().length > 0}>
          <View class="flex-col gap-2.5">
            <Text class="text-[11.5px] font-medium text-muted-foreground px-1">
              {L("scheduled.activeTasks", { count: props.tasks().length })}
            </Text>
            <Each of={props.tasks()} key={(tk) => tk.id}>
              {(tk) => (
                <View class="rounded-[16px] bg-card border border-border p-4 flex-col gap-2.5 hover:border-foreground/20 transition-colors">
                  <View class="flex-row items-start justify-between gap-3">
                    <View class="flex-1 min-w-0">
                      <View class="flex-row items-center gap-2">
                        <Text class="text-[14px] font-medium text-foreground">{tk().title}</Text>
                        <View class="px-2 py-0.5 rounded-[6px] bg-secondary border border-border">
                          <Text class="text-[11px] text-muted-foreground">
                            {formatInterval(tk().intervalMins, props.locale())}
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
                      {formatLastRun(tk().lastRunAt, props.locale())}
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-[8px] bg-secondary border border-border hover:bg-muted/80 active:scale-[0.96] transition-all duration-150"
                        onPress={() => props.onRunTaskNow(tk())}
                      >
                        <Text class="text-[11.5px] font-medium text-foreground">
                          {L("scheduled.runNow")}
                        </Text>
                      </View>
                      <View
                        role="button"
                        class="px-2 py-1 rounded-[8px] hover:bg-muted/80"
                        onPress={() => props.onDeleteTask(tk().id)}
                      >
                        <Text class="text-[11.5px] text-muted-foreground">
                          {L("common.delete")}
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
            {L("scheduled.starterHeader")}
          </Text>
          <View class="flex-col gap-2">
            <Each of={STARTER_TEMPLATES} key={(tpl) => tpl.titleEn}>
              {(tpl) => {
                const isZh = () => props.locale() === "zh";
                return (
                  <View
                    role="button"
                    class="rounded-[16px] bg-secondary/70 border border-border p-4 flex-row items-center justify-between gap-4 hover:bg-muted/70 hover:border-foreground/20 active:scale-[0.99] transition-all duration-150"
                    onPress={() =>
                      props.onAddTask(
                        isZh() ? tpl().titleZh : tpl().titleEn,
                        isZh() ? tpl().promptZh : tpl().promptEn,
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
                          {isZh() ? tpl().titleZh : tpl().titleEn}
                        </Text>
                        <Text class="text-[12px] text-muted-foreground mt-0.5">
                          {isZh() ? tpl().descZh : tpl().descEn}
                        </Text>
                      </View>
                    </View>
                    <View class="px-2.5 py-1 rounded-[8px] bg-card border border-border">
                      <Text class="text-[11.5px] font-medium text-foreground">
                        {L("common.addPlus")}
                      </Text>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>
        </View>
      </View>
    </Scroll>
  );
}
