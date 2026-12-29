import { Scroll, Text, View, signal } from "nsh";
import { Input, Switch } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
import { formatSchedule, nextRetryAt, type TaskRecord } from "../schedule";
import { Icon, type IconName } from "./Icon";
import { ConfirmActionButton } from "./settings/shared";

export interface ScheduledPageProps {
  locale: () => Locale;
  tasks: () => TaskRecord[];
  onAddTask: (title: string, prompt: string, intervalMins: number) => void;
  onToggleTask: (id: string) => void;
  onRunTaskNow: (task: TaskRecord) => void;
  onDeleteTask: (id: string) => void;
  /** Absent where a sidebar already leads back. */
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
    titleZh: "检查项目改动",
    titleEn: "Check project changes",
    descZh: "每 4 小时看一遍文件夹里的改动，列出最该处理的 3 件事",
    descEn: "Every 4 hours, looks at what changed in the folder and lists the 3 things to handle first",
    promptZh: "分析当前工作区目录下的最新改动与潜在问题，列出 3 条最优先的处理建议。",
    promptEn: "Inspect the bound workspace directory and list the top 3 actionable items.",
    intervalMins: 240,
  },
  {
    icon: "sparkles",
    titleZh: "每天的技术新闻",
    titleEn: "Daily tech news",
    descZh: "每天整理 5 条 AI 和工程新闻，附原文链接。需要先连接 Chrome",
    descEn: "Five AI and engineering stories a day, with links. Needs Chrome connected",
    promptZh: "检索今天最值得关注的 5 条 AI 与前端/系统工程技术动态，用简洁要点汇总并附上原始链接。",
    promptEn: "Fetch the top 5 engineering and AI updates today and summarize them with source links.",
    intervalMins: 1440,
  },
  {
    icon: "book-open",
    titleZh: "工作进展草稿",
    titleEn: "Progress draft",
    descZh: "每天根据最近的改动，写一份进展和下一步计划",
    descEn: "Every day, drafts progress and next steps from recent changes",
    promptZh: "读取当前工作区目录的近期提交与文档更新，整理一份简洁的进展摘要与下一步计划。",
    promptEn: "Review recent commits and docs in the workspace and draft a concise progress summary.",
    intervalMins: 1440,
  },
];

const twoDigits = (n: number) => String(n).padStart(2, "0");

function clockTime(ts: number): string {
  const d = new Date(ts);
  return `${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}`;
}

/** The time, with the date unless it is today. */
export function whenRun(ts: number, now = Date.now()): string {
  const d = new Date(ts);
  if (d.toDateString() === new Date(now).toDateString()) return clockTime(ts);
  return `${twoDigits(d.getMonth() + 1)}-${twoDigits(d.getDate())} ${clockTime(ts)}`;
}

function formatLastRun(task: TaskRecord, locale: Locale): string {
  const retryAt = nextRetryAt(task);
  if (retryAt !== null) return tr(locale, "scheduled.retryAt", { time: clockTime(retryAt) });
  if (!task.lastRunAt) return tr(locale, "scheduled.neverRun");
  return tr(locale, "scheduled.lastRun", { time: whenRun(task.lastRunAt) });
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
      <View class="max-w-2xl w-full self-center flex-col gap-6 pb-12">
        {/* Editorial Page Header */}
        <View class="flex-row flex-wrap items-end justify-between gap-3">
          <View class="flex-1 min-w-48">
            <Text class="text-2xl font-medium text-foreground">{L("scheduled.title")}</Text>
            <Text class="text-sm text-muted-foreground mt-1">{L("scheduled.subtitle")}</Text>
          </View>
          <View
            role="button"
            class="px-3.5 py-2 rounded-xl bg-primary hover:opacity-90 active:scale-95 flex-row items-center gap-1.5 transition-all duration-150"
            onPress={() => creating.update((v) => !v)}
          >
            <Icon name="plus" size={14} tone="primary-foreground" />
            <Text class="text-sm font-medium text-primary-foreground">
              {L("scheduled.newTask")}
            </Text>
          </View>
        </View>

        {/* Inline Creation Composer Card (only shown when user clicks New Task) */}
        <If when={creating()}>
          <View class="rounded-2xl bg-card border border-border shadow-md p-4 flex-col gap-3">
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class="text-sm font-medium text-foreground">
                {L("scheduled.createTitle")}
              </Text>
              <View class="flex-row flex-wrap items-center gap-1">
                <Each of={INTERVAL_OPTIONS} key={(o) => String(o.mins)}>
                  {(opt) => {
                    const active = () => intervalDraft() === opt().mins;
                    return (
                      <View
                        role="button"
                        class={`px-2.5 py-1 rounded-lg border transition-colors ${
                          active()
                            ? "bg-primary border-primary"
                            : "bg-secondary border-border hover:bg-muted/80"
                        }`}
                        onPress={() => intervalDraft.set(opt().mins)}
                      >
                        <Text
                          class={`text-xs font-medium ${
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
              class="w-full px-3 py-2 rounded-xl bg-background border border-border text-sm text-foreground placeholder:text-muted-foreground"
              placeholder={L("scheduled.titlePlaceholder")}
              value={titleDraft()}
              onChange={(e) => titleDraft.set(e.value)}
            />

            <Input
              multiline
              class="w-full min-h-16 px-3 py-2 rounded-xl bg-background border border-border text-sm text-foreground placeholder:text-muted-foreground"
              placeholder={L("scheduled.promptPlaceholder")}
              value={promptDraft()}
              onChange={(e) => promptDraft.set(e.value)}
            />

            <View class="flex-row justify-end gap-2">
              <View
                role="button"
                class="px-3 py-1.5 rounded-xl bg-secondary border border-border hover:bg-muted/80"
                onPress={() => creating.set(false)}
              >
                <Text class="text-xs text-foreground">{L("common.cancel")}</Text>
              </View>
              <View
                role="button"
                class={`px-3.5 py-1.5 rounded-xl bg-primary active:scale-95 transition-all duration-150 ${
                  titleDraft().trim() && promptDraft().trim() ? "hover:opacity-90" : "opacity-50"
                }`}
                onPress={submitTask}
              >
                <Text class="text-xs font-medium text-primary-foreground">
                  {L("scheduled.saveTask")}
                </Text>
              </View>
            </View>
          </View>
        </If>

        {/* Active Tasks List */}
        <If when={props.tasks().length > 0}>
          <View class="flex-col gap-2.5">
            <Text class="text-xs font-medium text-muted-foreground px-1">
              {L("scheduled.activeTasks", { count: props.tasks().length })}
            </Text>
            <Each of={props.tasks()} key={(tk) => tk.id}>
              {(tk) => (
                <View class="rounded-2xl bg-card border border-border p-4 flex-col gap-2.5 hover:border-foreground/20 transition-colors">
                  <View class="flex-row items-start justify-between gap-3">
                    <View class="flex-1 min-w-0">
                      <View class="flex-row items-center gap-2">
                        <Text
                          class="shrink min-w-0 text-sm font-medium text-foreground"
                          style={{ numberOfLines: 2 }}
                        >
                          {tk().title}
                        </Text>
                        <View class="shrink-0 px-2 py-0.5 rounded-md bg-secondary border border-border">
                          <Text class="text-xs text-muted-foreground">
                            {formatSchedule(tk(), props.locale())}
                          </Text>
                        </View>
                      </View>
                      <Text
                        class="text-sm text-muted-foreground mt-1 leading-5"
                        style={{ numberOfLines: 2 }}
                      >
                        {tk().prompt}
                      </Text>
                    </View>
                    <Switch
                      checked={tk().enabled}
                      accessibilityLabel={tk().title}
                      onChange={() => props.onToggleTask(tk().id)}
                      trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                      thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
                    />
                  </View>

                  <View class="flex-row items-center justify-between pt-2 border-t border-border">
                    <Text class="text-xs text-muted-foreground">
                      {formatLastRun(tk(), props.locale())}
                    </Text>
                    <View class="flex-row items-center gap-2">
                      <View
                        role="button"
                        class="px-2.5 py-1 rounded-lg bg-secondary border border-border hover:bg-muted/80 active:scale-95 transition-all duration-150"
                        onPress={() => props.onRunTaskNow(tk())}
                      >
                        <Text class="text-xs font-medium text-foreground">
                          {L("scheduled.runNow")}
                        </Text>
                      </View>
                      <ConfirmActionButton
                        label={L("common.delete")}
                        confirmLabel={L("common.confirmDelete")}
                        onConfirm={() => props.onDeleteTask(tk().id)}
                      />
                    </View>
                  </View>
                </View>
              )}
            </Each>
          </View>
        </If>

        {/* Curated 1-Click Starter Templates */}
        <View class="flex-col gap-2.5">
          <Text class="text-xs font-medium text-muted-foreground px-1">
            {L("scheduled.starterHeader")}
          </Text>
          <View class="flex-col gap-2">
            <Each of={STARTER_TEMPLATES} key={(tpl) => tpl.titleEn}>
              {(tpl) => {
                const isZh = () => props.locale() === "zh";
                return (
                  <View
                    role="button"
                    class="rounded-2xl bg-secondary/70 border border-border p-4 flex-row items-center justify-between gap-4 hover:bg-muted/70 hover:border-foreground/20 active:scale-95 transition-all duration-150"
                    onPress={() =>
                      props.onAddTask(
                        isZh() ? tpl().titleZh : tpl().titleEn,
                        isZh() ? tpl().promptZh : tpl().promptEn,
                        tpl().intervalMins,
                      )
                    }
                  >
                    <View class="flex-row items-start gap-3 flex-1 min-w-0">
                      <View class="w-8 h-8 rounded-xl bg-card border border-border items-center justify-center mt-0.5">
                        <Icon name={tpl().icon} size={15} tone="foreground" />
                      </View>
                      <View class="flex-1 min-w-0">
                        <Text class="text-sm font-medium text-foreground">
                          {isZh() ? tpl().titleZh : tpl().titleEn}
                        </Text>
                        <Text class="text-xs text-muted-foreground mt-0.5">
                          {isZh() ? tpl().descZh : tpl().descEn}
                        </Text>
                      </View>
                    </View>
                    <View class="px-2.5 py-1 rounded-lg bg-card border border-border">
                      <Text class="text-xs font-medium text-foreground">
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
