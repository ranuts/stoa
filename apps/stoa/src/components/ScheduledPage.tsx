import { Scroll, Text, View, signal } from "nsh";
import { Input, Switch, Tooltip } from "nsh/base";
import { tr, type I18nKey, type Locale } from "../i18n";
import {
  clockOf,
  formatSchedule,
  nextRetryAt,
  parseClock,
  type ScheduleTiming,
  type TaskDraft,
  type TaskRecord,
} from "../schedule";
import { Icon, type IconName } from "./Icon";
import { ConfirmActionButton } from "./settings/shared";

export interface ScheduledPageProps {
  locale: () => Locale;
  tasks: () => TaskRecord[];
  /** The folder of the window, offered for new tasks. */
  folder: () => string;
  /** Resolves with null when none was chosen. */
  onPickFolder: () => Promise<string | null>;
  onAddTask: (draft: TaskDraft) => void;
  onEditTask: (id: string, draft: TaskDraft) => void;
  onToggleTask: (id: string) => void;
  onRunTaskNow: (task: TaskRecord) => void;
  onDeleteTask: (id: string) => void;
}

interface StarterTemplate {
  icon: IconName;
  titleZh: string;
  titleEn: string;
  descZh: string;
  descEn: string;
  promptZh: string;
  promptEn: string;
  intervalMins: number;
  /** It reads what is in a folder, so without one there is nothing to do. */
  needsFolder: boolean;
}

const STARTER_TEMPLATES: StarterTemplate[] = [
  {
    icon: "folder",
    titleZh: "检查项目改动",
    titleEn: "Check project changes",
    descZh: "每 4 小时看一遍文件夹里的改动，列出最该处理的 3 件事",
    descEn: "Every 4 hours, looks at what changed in the folder and lists the 3 things to handle first",
    promptZh: "分析当前工作区目录下的最新改动与潜在问题，列出 3 条最优先的处理建议。",
    promptEn: "Inspect the bound workspace directory and list the top 3 actionable items.",
    intervalMins: 240,
    needsFolder: true,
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
    needsFolder: false,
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
    needsFolder: true,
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

const FOLDER_PROMPTS = new Set(
  STARTER_TEMPLATES.filter((tpl) => tpl.needsFolder).flatMap((tpl) => [tpl.promptZh, tpl.promptEn]),
);
/** Older versions added these templates without a folder. */
const lacksFolder = (task: { prompt: string; workspaceDir?: string }) =>
  !task.workspaceDir && FOLDER_PROMPTS.has(task.prompt);

const folderName = (path: string) => path.split(/[/\\]/).filter(Boolean).pop() ?? path;

const DAILY_MINS = 1440;
const DEFAULT_MINUTE = 9 * 60;
const INTERVAL_OPTIONS: Array<{ mins: number; key: I18nKey }> = [
  { mins: 15, key: "scheduled.opt15m" },
  { mins: 60, key: "scheduled.opt1h" },
  { mins: 240, key: "scheduled.opt4h" },
  { mins: DAILY_MINS, key: "scheduled.optDaily" },
];
const hasOption = (timing: ScheduleTiming) =>
  timing.weekday === undefined && INTERVAL_OPTIONS.some((o) => o.mins === timing.intervalMins);

function minuteToOffer(task: Partial<TaskRecord>): number {
  if (task.dailyAtMin !== undefined) return task.dailyAtMin;
  if (!task.lastRunAt) return DEFAULT_MINUTE;
  const last = new Date(task.lastRunAt);
  return last.getHours() * 60 + last.getMinutes();
}

function ChoiceChip(p: { label: () => string; active: () => boolean; onPress: () => void }) {
  return (
    <View
      role="button"
      accessibilityState={{ selected: p.active() }}
      class={`px-2.5 py-1 rounded-lg border transition-colors focus-visible:ring-2 focus-visible:ring-ring ${
        p.active() ? "bg-primary border-primary" : "bg-secondary border-border hover:bg-muted/80"
      }`}
      onPress={p.onPress}
    >
      <Text class={`text-xs font-medium ${p.active() ? "text-primary-foreground" : "text-foreground"}`}>
        {p.label()}
      </Text>
    </View>
  );
}

interface TaskFormProps {
  locale: () => Locale;
  heading: I18nKey;
  start: TaskDraft & Partial<TaskRecord>;
  onPickFolder: () => Promise<string | null>;
  onSave: (draft: TaskDraft) => void;
  onCancel: () => void;
}

/** Everything the person decides about a task, for a new one as well as a saved one. */
function TaskForm(props: TaskFormProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  const { start } = props;
  const title = signal(start.title);
  const prompt = signal(start.prompt);
  const folder = signal(start.workspaceDir ?? "");
  const timing = signal<ScheduleTiming>({ intervalMins: start.intervalMins, weekday: start.weekday });
  const clock = signal(clockOf(minuteToOffer(start)));

  const hasClock = () => timing().weekday !== undefined || timing().intervalMins === DAILY_MINS;
  const minute = () => parseClock(clock());
  const needsFolder = () => lacksFolder({ prompt: prompt().trim(), workspaceDir: folder() });
  const canSave = () =>
    Boolean(title().trim() && prompt().trim()) && (!hasClock() || minute() !== null) && !needsFolder();
  const isOwnRhythm = !hasOption(start);

  const save = () => {
    if (!canSave()) return;
    props.onSave({
      title: title().trim(),
      prompt: prompt().trim(),
      intervalMins: timing().intervalMins,
      weekday: timing().weekday,
      dailyAtMin: hasClock() ? (minute() ?? undefined) : undefined,
      workspaceDir: folder() || undefined,
    });
  };
  const pickFolder = async () => {
    const picked = await props.onPickFolder();
    if (picked) folder.set(picked);
  };

  return (
    <View class="rounded-2xl bg-card border border-border shadow-md p-4 flex-col gap-3">
      <Text class="text-sm font-medium text-foreground">{L(props.heading)}</Text>

      <Input
        autoFocus
        class="w-full px-3 py-2 rounded-xl bg-background border border-border text-sm text-foreground placeholder:text-muted-foreground"
        placeholder={L("scheduled.titlePlaceholder")}
        value={title()}
        onChange={(e) => title.set(e.value)}
      />

      <Input
        multiline
        class="w-full min-h-16 px-3 py-2 rounded-xl bg-background border border-border text-sm text-foreground placeholder:text-muted-foreground"
        placeholder={L("scheduled.promptPlaceholder")}
        value={prompt()}
        onChange={(e) => prompt.set(e.value)}
      />

      <View class="flex-row flex-wrap items-center gap-1.5">
        <If when={isOwnRhythm}>
          <ChoiceChip
            label={() =>
              formatSchedule(
                { ...start, dailyAtMin: start.dailyAtMin === undefined ? undefined : (minute() ?? start.dailyAtMin) },
                props.locale(),
              )
            }
            active={() => !hasOption(timing())}
            onPress={() => timing.set({ intervalMins: start.intervalMins, weekday: start.weekday })}
          />
        </If>
        <Each of={INTERVAL_OPTIONS} key={(o) => String(o.mins)}>
          {(opt) => (
            <ChoiceChip
              label={() => L(opt().key)}
              active={() => hasOption(timing()) && timing().intervalMins === opt().mins}
              onPress={() => timing.set({ intervalMins: opt().mins })}
            />
          )}
        </Each>
        <If when={hasClock()}>
          <View class="flex-row items-center gap-1.5 pl-1.5">
            <Icon name="clock" size={13} tone="muted" />
            <Input
              accessibilityLabel={L("scheduled.timeLabel")}
              class={`w-16 px-2 py-1 rounded-lg bg-background border text-xs text-foreground placeholder:text-muted-foreground ${
                minute() === null ? "border-destructive" : "border-border"
              }`}
              placeholder="9:00"
              value={clock()}
              onChange={(e) => clock.set(e.value)}
            />
          </View>
        </If>
      </View>
      <If when={hasClock() && minute() === null}>
        <Text class="text-xs text-destructive">{L("scheduled.timeInvalid")}</Text>
      </If>

      <View class="flex-row flex-wrap items-center gap-2">
        <View class="shrink min-w-0 flex-row items-center gap-1.5">
          <Icon name="folder" size={13} tone="muted" />
          <Text
            class={`shrink min-w-0 text-xs ${
              needsFolder() ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"
            }`}
            style={{ numberOfLines: 2 }}
          >
            {folder() || L(needsFolder() ? "scheduled.folderNeeded" : "scheduled.noFolder")}
          </Text>
        </View>
        <View
          role="button"
          class="px-2.5 py-1 rounded-lg bg-secondary border border-border hover:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={() => void pickFolder()}
        >
          <Text class="text-xs font-medium text-foreground">
            {L(folder() ? "scheduled.changeFolder" : "scheduled.pickFolder")}
          </Text>
        </View>
        <If when={Boolean(folder())}>
          <View
            role="button"
            class="px-2 py-1 rounded-lg hover:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring"
            onPress={() => folder.set("")}
          >
            <Text class="text-xs text-muted-foreground">{L("scheduled.clearFolder")}</Text>
          </View>
        </If>
      </View>

      <View class="flex-row justify-end gap-2">
        <View
          role="button"
          class="px-3 py-1.5 rounded-xl bg-secondary border border-border hover:bg-muted/80 focus-visible:ring-2 focus-visible:ring-ring"
          onPress={props.onCancel}
        >
          <Text class="text-xs text-foreground">{L("common.cancel")}</Text>
        </View>
        <View
          role="button"
          accessibilityState={{ disabled: !canSave() }}
          class={`px-3.5 py-1.5 rounded-xl bg-primary transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring ${
            canSave() ? "hover:opacity-90 active:scale-95" : "opacity-50"
          }`}
          onPress={save}
        >
          <Text class="text-xs font-medium text-primary-foreground">{L("scheduled.saveTask")}</Text>
        </View>
      </View>
    </View>
  );
}

export function ScheduledPage(props: ScheduledPageProps) {
  const L = (k: I18nKey, p?: Record<string, string | number>) => tr(props.locale(), k, p);
  /** Where the form is open: at the top for a new task, else in place of what it is about. */
  const formAt = signal<string | null>(null);
  const NEW = "new";
  const closeForm = () => formAt.set(null);
  const add = (draft: TaskDraft) => {
    props.onAddTask(draft);
    closeForm();
  };

  return (
    <Scroll keyboardShouldPersistTaps="handled" class="flex-1" contentClass="px-4 sm:px-8 pt-2 pb-6">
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
            onPress={() => formAt.update((at) => (at === NEW ? null : NEW))}
          >
            <Icon name="plus" size={14} tone="primary-foreground" />
            <Text class="text-sm font-medium text-primary-foreground">
              {L("scheduled.newTask")}
            </Text>
          </View>
        </View>

        <If when={formAt() === NEW}>
          <TaskForm
            locale={props.locale}
            heading="scheduled.createTitle"
            start={{
              title: "",
              prompt: "",
              intervalMins: DAILY_MINS,
              workspaceDir: props.folder() || undefined,
            }}
            onPickFolder={props.onPickFolder}
            onSave={add}
            onCancel={closeForm}
          />
        </If>

        {/* Active Tasks List */}
        <If when={props.tasks().length > 0}>
          <View class="flex-col gap-2.5">
            <Text class="text-xs font-medium text-muted-foreground px-1">
              {L("scheduled.activeTasks", { count: props.tasks().length })}
            </Text>
            <Each of={props.tasks()} key={(tk) => tk.id}>
              {(tk) => (
                <If
                  when={formAt() !== tk().id}
                  else={
                    <TaskForm
                      locale={props.locale}
                      heading="scheduled.editTitle"
                      start={tk()}
                      onPickFolder={props.onPickFolder}
                      onSave={(draft) => {
                        props.onEditTask(tk().id, draft);
                        closeForm();
                      }}
                      onCancel={closeForm}
                    />
                  }
                >
                  <View class="rounded-xl bg-background border border-border p-4 flex-col gap-2.5 hover:border-foreground/25 transition-colors">
                    <View class="flex-row items-start justify-between gap-3">
                      <View class="flex-1 min-w-0">
                        <View class="flex-row items-center gap-2">
                          <Text
                            class="shrink min-w-0 text-sm font-medium text-foreground"
                            style={{ numberOfLines: 2 }}
                          >
                            {tk().title}
                          </Text>
                          <View class="shrink-0 px-1.5 py-0.5 rounded bg-muted">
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
                        <If when={Boolean(tk().workspaceDir) || lacksFolder(tk())}>
                          <View
                            class="self-start max-w-full mt-1.5 flex-row items-center gap-1.5"
                            tooltip={tk().workspaceDir ? <Tooltip>{tk().workspaceDir ?? ""}</Tooltip> : undefined}
                          >
                            <Icon name="folder" size={12} tone="muted" />
                            <Text
                              class={`shrink min-w-0 text-xs ${
                                lacksFolder(tk()) ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground"
                              }`}
                              style={{ numberOfLines: tk().workspaceDir ? 1 : 2 }}
                            >
                              {tk().workspaceDir ? folderName(tk().workspaceDir ?? "") : L("scheduled.folderMissing")}
                            </Text>
                          </View>
                        </If>
                      </View>
                      <Switch
                        checked={tk().enabled}
                        accessibilityLabel={tk().title}
                        onChange={() => props.onToggleTask(tk().id)}
                        trackClass="w-9 h-5 rounded-full bg-muted checked:bg-primary p-0.5 transition-colors"
                        thumbClass="w-4 h-4 rounded-full bg-background shadow-sm checked:translate-x-4 transition-transform"
                      />
                    </View>

                    <View class="flex-row flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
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
                        <View
                          role="button"
                          accessibilityLabel={L("scheduled.editNamed", { title: tk().title })}
                          class="px-2.5 py-1 rounded-lg hover:bg-muted/80 active:scale-95 transition-all duration-150 focus-visible:ring-2 focus-visible:ring-ring"
                          onPress={() => formAt.set(tk().id)}
                        >
                          <Text class="text-xs font-medium text-muted-foreground">{L("scheduled.edit")}</Text>
                        </View>
                        <ConfirmActionButton
                          label={L("common.delete")}
                          confirmLabel={L("common.deleteShort")}
                          onConfirm={() => props.onDeleteTask(tk().id)}
                        />
                      </View>
                    </View>
                  </View>
                </If>
              )}
            </Each>
          </View>
        </If>

        {/* Curated Starter Templates */}
        <View class="flex-col gap-1.5">
          <Text class="text-xs font-semibold text-muted-foreground pb-2 border-b border-border">
            {L("scheduled.starterHeader")}
          </Text>
          <View class="flex-col">
            <Each of={STARTER_TEMPLATES} key={(tpl) => tpl.titleEn}>
              {(tpl, idx) => {
                const isZh = () => props.locale() === "zh";
                return (
                  <If
                    when={formAt() !== tpl().titleEn}
                    else={
                      <TaskForm
                        locale={props.locale}
                        heading="scheduled.createTitle"
                        start={{
                          title: isZh() ? tpl().titleZh : tpl().titleEn,
                          prompt: isZh() ? tpl().promptZh : tpl().promptEn,
                          intervalMins: tpl().intervalMins,
                          workspaceDir: tpl().needsFolder ? props.folder() || undefined : undefined,
                        }}
                        onPickFolder={props.onPickFolder}
                        onSave={add}
                        onCancel={closeForm}
                      />
                    }
                  >
                    <View
                      role="button"
                      class={`py-3 px-2 rounded-lg flex-row items-center justify-between gap-4 hover:bg-muted/60 active:scale-95 transition-colors ${
                        idx() > 0 ? "border-t border-border/60" : ""
                      }`}
                      onPress={() => formAt.set(tpl().titleEn)}
                    >
                      <View class="flex-row items-start gap-3 flex-1 min-w-0">
                        <View class="w-8 h-8 rounded-lg bg-muted items-center justify-center mt-0.5 shrink-0">
                          <Icon name={tpl().icon} size={14} tone="foreground" />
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
                      <View class="px-2.5 py-1 rounded-lg bg-background border border-border shrink-0">
                        <Text class="text-xs font-medium text-foreground">
                          {L("common.addPlus")}
                        </Text>
                      </View>
                    </View>
                  </If>
                );
              }}
            </Each>
          </View>
        </View>
      </View>
    </Scroll>
  );
}
