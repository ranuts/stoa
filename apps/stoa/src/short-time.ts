import { tr, type Locale } from "./i18n";

/** When something last changed, short enough for the end of a row: "5m", "Yesterday", "Dec 3". */
export function shortTime(at: number, locale: Locale, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return tr(locale, "time.now");
  if (minutes < 60) return tr(locale, "time.minutes", { count: minutes });
  const then = new Date(at);
  const today = new Date(now);
  if (then.toDateString() === today.toDateString()) {
    return tr(locale, "time.hours", { count: Math.floor(minutes / 60) });
  }
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (then.toDateString() === yesterday.toDateString()) return tr(locale, "sidebar.groupYesterday");
  const month = tr(locale, "time.months").split(" ")[then.getMonth()];
  const year = then.getFullYear();
  return year === today.getFullYear()
    ? tr(locale, "time.monthDay", { month, day: then.getDate() })
    : tr(locale, "time.monthYear", { month, year });
}
