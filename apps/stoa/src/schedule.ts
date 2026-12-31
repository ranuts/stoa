import { tr, type I18nKey, type Locale } from "./i18n";
import type { ScheduledTask } from "./types";

/** A task with what is known about its runs. */
export interface TaskRecord extends ScheduledTask {
  /** Every run goes into this thread. */
  threadId?: string;
  /** The request of the last run, which tells its replies from what the user asks in that thread. */
  runMessageId?: string;
  /** Belongs to the run that started at `runAt`; any later run makes it void. */
  retry?: {
    runAt: number;
    count: number;
    at?: number;
    /** The app closed during this run, which is made up for once. */
    cutOff?: boolean;
  };
  /** The launch of the app in which a run began that has not ended yet. */
  openRun?: string;
}

export type ScheduleTiming = Pick<ScheduledTask, "intervalMins" | "dailyAtMin" | "weekday">;

/** What the person decides about a task. */
export interface TaskDraft extends ScheduleTiming {
  title: string;
  prompt: string;
  workspaceDir?: string;
}

export interface ParsedSchedule extends ScheduleTiming {
  /** The request without the words that describe when to run it. */
  prompt: string;
}

const DAY_MINS = 1440;
const WEEK_MINS = 7 * DAY_MINS;

const ZH_DIGITS: Record<string, number> = {
  零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10,
};
const ZH_NUMBER = "\\d{1,3}|[零一二两三四五六七八九十]{1,3}";
const ZH_TIME = `(凌晨|早上|上午|中午|下午|傍晚|晚上)?\\s*(${ZH_NUMBER})\\s*(?:[点點](?:\\s*(半|[一三]刻|(?:${ZH_NUMBER})\\s*分?))?|[:：](\\d{2}))`;
const ZH_DAY = "(每天|每日|(?:每周|每星期|每礼拜)([一二三四五六日天]))";
const ZH_EVERY = `每隔?\\s*(${ZH_NUMBER})?\\s*个?\\s*(小时|分钟|天)`;

const EN_WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const EN_TIME =
  "(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm|a\\.m\\.?|p\\.m\\.?|in\\s+the\\s+(?:morning|afternoon|evening)|at\\s+night)?";
const EN_DAY = `(?:(daily|every\\s+day)|every\\s+(${EN_WEEKDAYS.join("|")}))\\s+at\\s+${EN_TIME}`;
const EN_EVERY = "every\\s+(\\d{1,3})?\\s*(hours?|minutes?|days?)";

/** A question about something regular is not a request to repeat it. */
const QUESTION = /[?？]|\bwhy\b|(?:吗|呢|多少钱?|怎么办|为什么)[。.!！]?$/i;

const WEEKDAY_KEYS: I18nKey[] = [
  "scheduled.sunday",
  "scheduled.monday",
  "scheduled.tuesday",
  "scheduled.wednesday",
  "scheduled.thursday",
  "scheduled.friday",
  "scheduled.saturday",
];

function zhNumber(raw: string): number {
  if (/^\d+$/.test(raw)) return Number(raw);
  const ten = raw.indexOf("十");
  if (ten < 0) return raw.length === 1 ? (ZH_DIGITS[raw] ?? NaN) : NaN;
  const tens = ten === 0 ? 1 : (ZH_DIGITS[raw.slice(0, ten)] ?? NaN);
  const rest = raw.slice(ten + 1);
  return tens * 10 + (rest ? (ZH_DIGITS[rest] ?? NaN) : 0);
}

function minuteOfDay(hour: number, minute: number): number | null {
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  return hour >= 0 && hour < 24 && minute >= 0 && minute < 60 ? hour * 60 + minute : null;
}

function zhMinuteOfDay(period: string | undefined, hourRaw: string, rest: string | undefined): number | null {
  let hour = zhNumber(hourRaw);
  const isLate = period === "下午" || period === "傍晚" || period === "晚上";
  if (period === "晚上" && hour === 12) hour = 0;
  else if (isLate && hour < 12) hour += 12;
  else if (period === "中午" && hour < 3) hour += 12;
  else if ((period === "凌晨" || period === "早上" || period === "上午") && hour === 12) hour = 0;
  const minute = !rest ? 0 : rest === "半" ? 30 : rest.endsWith("刻") ? zhNumber(rest[0]) * 15 : zhNumber(rest.replace(/\s*分$/, ""));
  return minuteOfDay(hour, minute);
}

/** Matches `source` only as the opening words, or after a comma at the very end. */
function matchAtEdge(text: string, source: string): { groups: string[]; prompt: string } | null {
  const head = new RegExp(`^(?:请|麻烦|帮我|please\\s+)?\\s*${source}(?![a-z0-9])[\\s,，、:：。.]*`, "i").exec(text);
  if (head) return { groups: [...head], prompt: text.slice(head[0].length).trim() };
  const tail = new RegExp(`\\s*[,，、。.;；]\\s*${source}\\s*(?:运行|执行)?[。.!！]?$`, "i").exec(text);
  if (tail) return { groups: [...tail], prompt: text.slice(0, tail.index).trim() };
  return null;
}

function everyMins(count: number, unit: string): number | null {
  if (!Number.isInteger(count) || count < 1) return null;
  if (unit === "天" || unit.startsWith("day")) return count * DAY_MINS;
  if (unit === "小时" || unit.startsWith("hour")) return count * 60;
  return count >= 5 ? count : null;
}

/** Recognizes "every day at 9 …" style requests in Chinese and English. */
export function parseSchedule(input: string): ParsedSchedule | null {
  const text = input.trim();
  if (QUESTION.test(text)) return null;

  const zhDay = matchAtEdge(text, `${ZH_DAY}\\s*的?\\s*${ZH_TIME}`);
  if (zhDay?.prompt) {
    const [, , day, period, hour, rest, colonMinute] = zhDay.groups;
    const dailyAtMin = zhMinuteOfDay(period, hour, rest ?? colonMinute);
    if (dailyAtMin === null) return null;
    const weekday = day === undefined ? undefined : "日天".includes(day) ? 0 : ZH_DIGITS[day];
    return { prompt: zhDay.prompt, dailyAtMin, weekday, intervalMins: weekday === undefined ? DAY_MINS : WEEK_MINS };
  }

  const enDay = matchAtEdge(text, EN_DAY);
  if (enDay?.prompt) {
    const [, , dayName, hourRaw, minuteRaw, half] = enDay.groups;
    let hour = Number(hourRaw);
    if (half && (hour < 1 || hour > 12)) return null;
    const isMidnight = hour === 12 && /night|^a|morning/i.test(half ?? "");
    if (isMidnight) hour = 0;
    else if (/^p|afternoon|evening|night/i.test(half ?? "") && hour < 12) hour += 12;
    const dailyAtMin = minuteOfDay(hour, Number(minuteRaw ?? 0));
    if (dailyAtMin === null) return null;
    const weekday = dayName ? EN_WEEKDAYS.indexOf(dayName.toLowerCase()) : undefined;
    return { prompt: enDay.prompt, dailyAtMin, weekday, intervalMins: weekday === undefined ? DAY_MINS : WEEK_MINS };
  }

  const every = matchAtEdge(text, ZH_EVERY) ?? matchAtEdge(text, EN_EVERY);
  if (!every?.prompt) return null;
  const [, countRaw, unit] = every.groups;
  // "每天" and "every day" alone say nothing about when, and often just open a sentence
  if (!countRaw && !/^(?:小时|hour)/i.test(unit)) return null;
  const intervalMins = everyMins(countRaw ? zhNumber(countRaw) : 1, unit.toLowerCase());
  return intervalMins === null ? null : { prompt: every.prompt, intervalMins };
}

/** Every task is made here, so that none runs before its time comes. */
export function newTask(draft: TaskDraft, id: string, now: number): TaskRecord {
  return { ...draft, id, enabled: true, createdAt: now };
}

/** A new rhythm counts from now on; the time that has just been left behind is not a missed run. */
export function changedTask(task: TaskRecord, draft: TaskDraft, now: number): TaskRecord {
  const isSameTiming =
    task.intervalMins === draft.intervalMins &&
    task.dailyAtMin === draft.dailyAtMin &&
    task.weekday === draft.weekday;
  // Named one by one: a time or folder that was removed has to go from the task too
  const { title, prompt, intervalMins, dailyAtMin, weekday, workspaceDir } = draft;
  const next = { ...task, title, prompt, intervalMins, dailyAtMin, weekday, workspaceDir };
  return isSameTiming ? next : { ...next, createdAt: now, retry: undefined };
}

/** The last time of day at or before `now` at which the task was to run. */
function lastSlot({ dailyAtMin = 0, weekday }: ScheduleTiming, now: number): Date {
  const slot = new Date(now);
  slot.setHours(Math.floor(dailyAtMin / 60), dailyAtMin % 60, 0, 0);
  if (slot.getTime() > now) slot.setDate(slot.getDate() - 1);
  if (weekday !== undefined) {
    slot.setDate(slot.getDate() - ((slot.getDay() - weekday + 7) % 7));
  }
  return slot;
}

const roundDays = ({ weekday }: ScheduleTiming) => (weekday === undefined ? 1 : 7);

const roundMinsOf = (timing: ScheduleTiming) =>
  timing.dailyAtMin === undefined ? timing.intervalMins : roundDays(timing) * DAY_MINS;

/** The first time of day after `after` at which the task runs. */
function nextSlot(timing: ScheduleTiming, after: number): Date {
  const slot = lastSlot(timing, after);
  slot.setDate(slot.getDate() + roundDays(timing));
  return slot;
}

/**
 * What the rhythm counts from. A clock that was ahead leaves times that are still to come. One less
 * than a round away stands for the next run, which has taken place; a later one says nothing.
 * Tasks saved by older versions may have neither time.
 */
function countsFrom(task: ScheduledTask, now: number): number {
  const known = [task.lastRunAt ?? 0, task.createdAt ?? 0].filter((at) => at < now + roundMinsOf(task) * 60_000);
  return Math.max(0, ...known);
}

/**
 * Forgets times left by a clock that was far ahead. Judged anew at every check, they would count as
 * the next run once they are less than a round away.
 */
export function withoutWrongTimes(task: TaskRecord, now: number): TaskRecord {
  const isWrong = (at = 0) => at >= now + roundMinsOf(task) * 60_000;
  if (!isWrong(task.lastRunAt) && !isWrong(task.createdAt)) return task;
  // A time of day that is still to come today is waited for
  const instead = task.dailyAtMin === undefined || isTaskDue({ ...task, enabled: true }, now) ? 0 : now;
  const righted = (at?: number) => (isWrong(at) ? instead : at);
  return { ...task, lastRunAt: righted(task.lastRunAt), createdAt: righted(task.createdAt) };
}

/** Whether a task should run now. A time missed while the computer was off runs once afterwards. */
export function isTaskDue(task: ScheduledTask, now: number): boolean {
  if (!task.enabled) return false;
  const from = countsFrom(task, now);
  if (task.dailyAtMin === undefined) return now - from >= task.intervalMins * 60_000;
  if (from >= lastSlot(task, now).getTime()) return false;
  // After the clock was wrong nobody knows what was missed, and the run still to come today will do
  const isClockCorrected = Math.max(task.lastRunAt ?? 0, task.createdAt ?? 0) > now;
  return !isClockCorrected || nextSlot(task, now).toDateString() !== new Date(now).toDateString();
}

/** When a task runs next. */
export function nextRunAt(task: ScheduledTask, now: number): number {
  if (isTaskDue(task, now)) return now;
  const from = countsFrom(task, now);
  if (task.dailyAtMin === undefined) return from + task.intervalMins * 60_000;
  return nextSlot(task, Math.max(from, now)).getTime();
}

const RETRY_DELAYS_MS = [2, 10, 30].map((mins) => mins * 60_000);

const retryOf = (task: TaskRecord) =>
  task.retry && task.retry.runAt === task.lastRunAt ? task.retry : { runAt: task.lastRunAt ?? 0, count: 0 };

/** When a run that failed is tried again; null when nothing is planned. */
export function nextRetryAt(task: TaskRecord): number | null {
  return task.enabled ? (retryOf(task).at ?? null) : null;
}

/** Plans another try after a failure, unless all of them are used up. */
export function planRetry(task: TaskRecord, now: number): TaskRecord {
  const { runAt, count, cutOff } = retryOf(task);
  const delay = RETRY_DELAYS_MS[count];
  return delay === undefined ? task : { ...task, retry: { runAt, count, cutOff, at: now + delay } };
}

/** The planned try has begun, or is not wanted any more. */
export function withoutPlannedRetry(task: TaskRecord): TaskRecord {
  const { runAt, count, cutOff } = retryOf(task);
  return { ...task, retry: { runAt, count: count + 1, cutOff } };
}

/** The planned try makes up for a run that the app was closed during. */
export const makesUpForCutOff = (task: TaskRecord): boolean =>
  nextRetryAt(task) !== null && Boolean(retryOf(task).cutOff);

/** Plans to make up for a run the app was closed during. Only once, or a run that crashes the app would do so for ever. */
export function planAfterCutOff(task: TaskRecord, now: number): TaskRecord {
  const { runAt, count, cutOff } = retryOf(task);
  if (cutOff) return task;
  return planRetry({ ...task, retry: { runAt, count, cutOff: true } }, now);
}

function formatInterval(mins: number, locale: Locale): string {
  if (mins >= DAY_MINS) {
    const days = Math.round(mins / DAY_MINS);
    if (days === 1) return tr(locale, "scheduled.intervalDaily");
    if (days === 7) return tr(locale, "scheduled.intervalWeekly");
    return tr(locale, "scheduled.intervalDays", { n: days });
  }
  if (mins >= 60) return tr(locale, "scheduled.intervalHours", { n: mins / 60 });
  return tr(locale, "scheduled.intervalMins", { n: mins });
}

/** A minute of the day as `9:05`. */
export const clockOf = (minute: number): string =>
  `${Math.floor(minute / 60)}:${String(minute % 60).padStart(2, "0")}`;

/** Reads `9:05`, `21：30` or just `9`; null when it is no time of day. */
export function parseClock(text: string): number | null {
  const m = /^(\d{1,2})(?:[:：.](\d{2}))?$/.exec(text.trim());
  return m ? minuteOfDay(Number(m[1]), Number(m[2] ?? 0)) : null;
}

/** When something happens, in words where these are shorter: "today 18:00", "Friday 9:00", "01-24 9:00". */
export function formatMoment(at: number, now: number, locale: Locale): string {
  const day = new Date(at);
  const time = clockOf(day.getHours() * 60 + day.getMinutes());
  const midnight = (ts: number) => new Date(ts).setHours(0, 0, 0, 0);
  // Rounded, as a day with a clock change is an hour longer or shorter
  const days = Math.round((midnight(at) - midnight(now)) / (DAY_MINS * 60_000));
  if (days === 0) return tr(locale, "scheduled.todayAt", { time });
  if (days === 1) return tr(locale, "scheduled.tomorrowAt", { time });
  if (days > 1 && days < 7) return `${tr(locale, WEEKDAY_KEYS[day.getDay()])} ${time}`;
  const twoDigits = (n: number) => String(n).padStart(2, "0");
  return `${twoDigits(day.getMonth() + 1)}-${twoDigits(day.getDate())} ${time}`;
}

export function formatSchedule(timing: ScheduleTiming, locale: Locale): string {
  if (timing.dailyAtMin === undefined) return formatInterval(timing.intervalMins, locale);
  const time = clockOf(timing.dailyAtMin);
  return timing.weekday === undefined
    ? tr(locale, "scheduled.dailyAt", { time })
    : tr(locale, "scheduled.weeklyAt", { day: tr(locale, WEEKDAY_KEYS[timing.weekday]), time });
}
