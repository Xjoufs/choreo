/**
 * Clock-style time labels shared by the player, the review step and the viewer.
 * Negative or non-finite input renders as 0:00 instead of leaking "NaN:NaN".
 */
export function formatTime(seconds: number, options?: { padMinutes?: boolean }): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, seconds) : 0;
  const minutes = Math.floor(safe / 60);
  const remainder = Math.floor(safe % 60);
  const minuteLabel = options?.padMinutes ? String(minutes).padStart(2, "0") : String(minutes);
  return `${minuteLabel}:${String(remainder).padStart(2, "0")}`;
}

export function formatTimeRange(startTime: number, endTime: number): string {
  const start = formatTime(startTime);
  const end = formatTime(endTime);
  // 落在同一秒里的一段按整秒写是「0:14–0:14」，看着像没有长度：这时写到小数。
  return start === end && endTime > startTime ? `${clockLabel(startTime)}–${clockLabel(endTime)}` : `${start}–${end}`;
}

export const roundToHundredths = (value: number) => Math.round(value * 100) / 100;

/** 2:14 / 0:34.5：可以手改的时刻用的“分:秒”，保留到百分之一秒（formatTime 只到整秒）。 */
export function clockLabel(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, roundToHundredths(seconds)) : 0;
  const minutes = Math.floor(safe / 60);
  const rest = safe - minutes * 60;
  const whole = Math.min(59, Math.floor(rest));
  const hundredths = Math.round((rest - whole) * 100);
  const fraction = hundredths ? `.${String(hundredths).padStart(2, "0").replace(/0$/, "")}` : "";
  return `${minutes}:${String(whole).padStart(2, "0")}${fraction}`;
}
