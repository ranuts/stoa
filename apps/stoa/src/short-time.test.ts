import { expect, test } from "nsh/test";
import { shortTime } from "./short-time";

const NOW = new Date(2026, 11, 3, 14, 30).getTime();
const at = (month: number, day: number, hour: number, minute = 0, year = 2026) =>
  new Date(year, month - 1, day, hour, minute).getTime();

test("times are short, and tell days apart by the calendar", () => {
  const times = [NOW + 5000, at(12, 3, 14, 25), at(12, 3, 9), at(12, 2, 23), at(12, 1, 23), at(3, 9, 8, 0, 2025)];
  expect(times.map((t) => shortTime(t, "zh", NOW))).toEqual([
    "刚刚",
    "5 分钟",
    "5 小时",
    "昨天",
    "12月1日",
    "2025年3月",
  ]);
  expect(times.map((t) => shortTime(t, "en", NOW))).toEqual(["now", "5m", "5h", "Yesterday", "Dec 1", "Mar 2025"]);
});
