const MIN_MS = 3500;
const MAX_MS = 30_000;
/** Slow reading, about 15 letters or 5 Chinese characters a second, after a moment to notice it. */
const NOTICE_MS = 1500;
const LETTER_MS = 65;
const HAN_MS = 200;

/** Optional one-tap action shown inline inside a notice banner (e.g. "Open Settings"). */
export interface NoticeAction {
  label: string;
  onPress: () => void;
}

/** Shows a passing notice; one that says something did not work is marked. */
export type ShowNotice = (msg: string, isFailure?: boolean, action?: NoticeAction) => void;

export function noticeDuration(text: string): number {
  const han = text.match(/[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]/g)?.length ?? 0;
  const readingMs = NOTICE_MS + han * HAN_MS + (text.length - han) * LETTER_MS;
  return Math.min(MAX_MS, Math.max(MIN_MS, readingMs));
}
