import { describe, expect, test } from "nsh/test";
import { formatMoment, formatSchedule, isTaskDue, newTask, nextRunAt, parseClock, parseSchedule } from "./schedule";
import type { ScheduledTask } from "./types";

const at = (y: number, mo: number, d: number, h: number, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime();

const task = (extra: Partial<ScheduledTask>): ScheduledTask => ({
  id: "t",
  title: "t",
  prompt: "p",
  intervalMins: 1440,
  enabled: true,
  ...extra,
});

describe("Schedules written in plain words", () => {
  test("recognizes daily, weekly and repeating requests in Chinese and English", () => {
    expect(parseSchedule("每天早上 9 点整理昨天的改动")).toEqual({
      prompt: "整理昨天的改动",
      dailyAtMin: 540,
      weekday: undefined,
      intervalMins: 1440,
    });
    expect(parseSchedule("每天晚上八点半，提醒我写日记")?.dailyAtMin).toBe(1230);
    expect(parseSchedule("整理下载目录，每天 18:05")).toEqual({
      prompt: "整理下载目录",
      dailyAtMin: 1085,
      weekday: undefined,
      intervalMins: 1440,
    });
    const weekly = parseSchedule("每周五下午 3 点 15 分写周报");
    expect([weekly?.prompt, weekly?.dailyAtMin, weekly?.weekday]).toEqual(["写周报", 915, 5]);
    expect(parseSchedule("每周日十二点备份照片")?.weekday).toBe(0);
    expect(parseSchedule("每隔 4 小时检查一次磁盘")?.intervalMins).toBe(240);
    expect(parseSchedule("every day at 9:30pm summarize my notes")?.dailyAtMin).toBe(1290);
    expect(parseSchedule("Back up photos, every Monday at 8am")?.weekday).toBe(1);
    expect(parseSchedule("every 2 hours check disk space")?.intervalMins).toBe(120);
  });

  test("reads the time of day the way people write it", () => {
    for (const [text, mins, prompt] of [
      ["every day at 9 p.m. summarize news", 1260, "summarize news"],
      ["every day at 9 in the evening summarize news", 1260, "summarize news"],
      ["every day at 12am back up", 0, "back up"],
      ["每天晚上12点总结今天", 0, "总结今天"],
      ["每天9点一刻提醒我喝水", 555, "提醒我喝水"],
      ["每天中午12点提醒我吃饭", 720, "提醒我吃饭"],
    ] as const) {
      const parsed = parseSchedule(text);
      expect([parsed?.dailyAtMin, parsed?.prompt]).toEqual([mins, prompt]);
    }
  });

  test("leaves ordinary sentences alone", () => {
    for (const text of [
      "每天都很累怎么办",
      "写一封信，说我每天 9 点上班，希望调整时间",
      "每天 25 点运行",
      "every day I feel tired",
      "每天早上 9 点",
      "Explain why every hour matters",
      "Write a cron expression that runs every 5 minutes",
      "Every 5 minutes my server crashes, why?",
      "Explain why my cat wakes me every day at 5am",
      "每小时工资100元，一个月多少钱",
    ]) {
      expect(parseSchedule(text)).toBeNull();
    }
  });

  test("runs once a day at the chosen time and catches up after a missed one", () => {
    const daily = task({ dailyAtMin: 540, createdAt: at(2026, 12, 27, 10) });
    expect(isTaskDue(daily, at(2026, 12, 27, 23))).toBe(false);
    expect(isTaskDue(daily, at(2026, 12, 28, 8, 59))).toBe(false);
    expect(isTaskDue(daily, at(2026, 12, 28, 9))).toBe(true);
    const ran = { ...daily, lastRunAt: at(2026, 12, 28, 9) };
    expect(isTaskDue(ran, at(2026, 12, 28, 20))).toBe(false);
    expect(isTaskDue(ran, at(2026, 12, 30, 7))).toBe(true);
    expect(isTaskDue({ ...ran, enabled: false }, at(2026, 12, 30, 7))).toBe(false);
  });

  test("runs weekly tasks on their weekday and keeps interval tasks as they were", () => {
    const friday = task({
      dailyAtMin: 900,
      weekday: 5,
      intervalMins: 10080,
      createdAt: at(2026, 12, 27, 10),
    });
    expect(isTaskDue(friday, at(2026, 12, 31, 16))).toBe(false);
    expect(isTaskDue(friday, at(2027, 1, 1, 14, 59))).toBe(false);
    expect(isTaskDue(friday, at(2027, 1, 1, 15))).toBe(true);
    const hourly = task({ intervalMins: 60, lastRunAt: at(2026, 12, 27, 10) });
    expect(isTaskDue(hourly, at(2026, 12, 27, 10, 59))).toBe(false);
    expect(isTaskDue(hourly, at(2026, 12, 27, 11))).toBe(true);
  });

  test("says when a task runs", () => {
    expect(formatSchedule({ intervalMins: 1440, dailyAtMin: 545 }, "zh")).toBe("每天 9:05");
    expect(formatSchedule({ intervalMins: 10080, dailyAtMin: 900, weekday: 5 }, "zh")).toBe("每周五 15:00");
    expect(formatSchedule({ intervalMins: 10080 }, "zh")).toBe("每周");
    expect(formatSchedule({ intervalMins: 4320 }, "en")).toBe("Every 3 days");
  });

  test("says when a new task runs first, which is never at once", () => {
    const now = at(2026, 12, 30, 10);
    const first = (timing: Partial<ScheduledTask>) => {
      const made = newTask({ title: "t", prompt: "p", intervalMins: 1440, ...timing }, "t", now);
      expect(isTaskDue(made, now + 60_000)).toBe(false);
      return formatMoment(nextRunAt(made, now), now, "zh");
    };
    expect(first({ dailyAtMin: 1080 })).toBe("今天 18:00");
    expect(first({ dailyAtMin: 540 })).toBe("明天 9:00");
    expect(first({ dailyAtMin: 540, weekday: 1, intervalMins: 10080 })).toBe("周一 9:00");
    expect(first({ dailyAtMin: 540, weekday: 3, intervalMins: 10080 })).toBe("01-06 9:00");
    expect(first({ intervalMins: 240 })).toBe("今天 14:00");
  });

  test("tasks saved without any time go on as before", () => {
    const old = task({ lastRunAt: at(2026, 12, 29, 18) });
    expect(isTaskDue(old, at(2026, 12, 30, 17))).toBe(false);
    expect(isTaskDue(old, at(2026, 12, 30, 18))).toBe(true);
    expect(isTaskDue(task({}), at(2026, 12, 30, 18))).toBe(true);
  });

  describe("after the clock was ahead", () => {
    /** The times at which the task runs between two moments, looked at every minute. */
    const runsBetween = (start: ScheduledTask, from: number, to: number) => {
      const runs: string[] = [];
      let now = start;
      for (let t = from; t <= to; t += 60_000) {
        if (!isTaskDue(now, t)) continue;
        runs.push(formatMoment(t, from, "en"));
        now = { ...now, lastRunAt: t };
      }
      return runs;
    };
    const createdAt = at(2026, 12, 1, 10);
    const lastRunAt = at(2028, 3, 1, 9);

    test("a daily task runs at its time again, and once on the day of the correction", () => {
      const daily = task({ dailyAtMin: 540, createdAt, lastRunAt });
      const until = at(2027, 1, 1, 12);
      expect(runsBetween(daily, at(2026, 12, 30, 7), until)).toEqual(["today at 9:00", "tomorrow at 9:00", "Friday 9:00"]);
      expect(runsBetween(daily, at(2026, 12, 30, 14), until)).toEqual(["today at 14:00", "tomorrow at 9:00", "Friday 9:00"]);
      expect(runsBetween({ ...daily, createdAt: lastRunAt }, at(2026, 12, 30, 7), until).length).toBe(3);
    });

    test("weekly and repeating tasks go on too", () => {
      const friday = task({ dailyAtMin: 900, weekday: 5, intervalMins: 10080, createdAt, lastRunAt });
      const runs = runsBetween(friday, at(2027, 1, 1, 8), at(2027, 1, 8, 23));
      expect(runs).toEqual(["today at 15:00", "01-08 15:00"]);
      const often = task({ intervalMins: 240, createdAt, lastRunAt });
      expect(runsBetween(often, at(2026, 12, 30, 8), at(2026, 12, 30, 17))).toEqual(["today at 8:00", "today at 12:00", "today at 16:00"]);
    });

    test("a run made a little early is not made again when its time really comes", () => {
      const early = task({ dailyAtMin: 540, createdAt, lastRunAt: at(2026, 12, 30, 9) });
      const now = at(2026, 12, 30, 7);
      expect(runsBetween(early, now, at(2026, 12, 31, 12))).toEqual(["tomorrow at 9:00"]);
      expect(formatMoment(nextRunAt(early, now), now, "en")).toBe("tomorrow at 9:00");
      const hourly = task({ intervalMins: 60, createdAt, lastRunAt: at(2026, 12, 30, 7, 5) });
      expect(runsBetween(hourly, now, at(2026, 12, 30, 8, 30))).toEqual(["today at 8:05"]);
    });
  });

  test("reads a time of day as people write it", () => {
    expect(["9", "9:05", "21：30", " 0:00 "].map(parseClock)).toEqual([540, 545, 1290, 0]);
    expect(["", "24:00", "9:60", "9:5", "soon"].map(parseClock)).toEqual([null, null, null, null, null]);
  });
});
