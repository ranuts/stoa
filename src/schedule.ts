import { tr, type I18nKey, type Locale } from "./i18n";
import type { ScheduledTask } from "./types";

/** A task with what is known about its runs. */
export interface TaskRecord extends ScheduledTask {
  /** Every run goes into this thread. */
  threadId?: string;
  /** The request of the last run, which tells its replies from what the user asks in that thread. */
  runMessageId?: string;
  /** Belongs to the run that started at `runAt`; any later run makes it void. */
  retry?: { runAt: number; count: number; at?: number };
}

export type ScheduleTiming = Pick<ScheduledTask, "intervalMins" | "dailyAtMin" | "weekday">;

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

/** Whether a task should run now. A time missed while the computer was off runs once afterwards. */
export function isTaskDue(task: ScheduledTask, now: number): boolean {
  if (!task.enabled) return false;
  if (task.dailyAtMin === undefined) {
    return now - (task.lastRunAt ?? 0) >= task.intervalMins * 60_000;
  }
  const slot = new Date(now);
  slot.setHours(Math.floor(task.dailyAtMin / 60), task.dailyAtMin % 60, 0, 0);
  if (slot.getTime() > now) slot.setDate(slot.getDate() - 1);
  if (task.weekday !== undefined) {
    slot.setDate(slot.getDate() - ((slot.getDay() - task.weekday + 7) % 7));
  }
  return Math.max(task.lastRunAt ?? 0, task.createdAt ?? 0) < slot.getTime();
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
  const { runAt, count } = retryOf(task);
  const delay = RETRY_DELAYS_MS[count];
  return delay === undefined ? task : { ...task, retry: { runAt, count, at: now + delay } };
}

/** The planned try has begun, or is not wanted any more. */
export function withoutPlannedRetry(task: TaskRecord): TaskRecord {
  const { runAt, count } = retryOf(task);
  return { ...task, retry: { runAt, count: count + 1 } };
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

export function formatSchedule(timing: ScheduleTiming, locale: Locale): string {
  if (timing.dailyAtMin === undefined) return formatInterval(timing.intervalMins, locale);
  const time = `${Math.floor(timing.dailyAtMin / 60)}:${String(timing.dailyAtMin % 60).padStart(2, "0")}`;
  return timing.weekday === undefined
    ? tr(locale, "scheduled.dailyAt", { time })
    : tr(locale, "scheduled.weeklyAt", { day: tr(locale, WEEKDAY_KEYS[timing.weekday]), time });
}
