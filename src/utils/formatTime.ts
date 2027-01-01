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

/** 0:12.4：写到十分之一秒，整秒也带「.0」。要比先后的时刻用它：按整秒写，差零点几秒的几个人就都一样（盲审第十轮 3.4）。 */
export function formatTenths(seconds: number): string {
  const tenths = Math.round((Number.isFinite(seconds) ? Math.max(0, seconds) : 0) * 10);
  return `${formatTime(Math.floor(tenths / 10))}.${tenths % 10}`;
}

export function formatTimeRange(startTime: number, endTime: number): string {
  // 走位中的造型只有一个实测时刻。保留小数，和跳转落点一致。
  if (startTime === endTime && Number.isFinite(startTime)) return clockLabel(startTime);
  const start = formatTime(startTime);
  const end = formatTime(endTime);
  // 落在同一秒里的一段按整秒写是「0:14–0:14」，看着像没有长度：这时写到小数。
  return start === end && endTime > startTime ? `${clockLabel(startTime)}–${clockLabel(endTime)}` : `${start}–${end}`;
}

export const roundToHundredths = (value: number) => Math.round(value * 100) / 100;

/**
 * 取「视频现在停在哪」来用（点「此刻」、点「添加」）时，取到十分之一秒。
 * 识别给出的时刻本来就是十分之一秒一格（每秒看 10 帧），视频停在哪却是任意的（0:47.87）；原样取来，
 * 提示和时间框里就是两位小数，和别的队形的写法对不上（盲审第六轮复查）。差出来的不到二十分之一秒，比视频的两帧还短。
 * limit（视频长度）：四舍五入不能把视频里的时刻推到视频外面。播放头本来就停在视频之后的（视频比舞短，后面只播队形），
 * 照那一刻取，不拉回视频末尾（盲审第八轮 4.7：停在 1:00 点「加队形」，加到了 0:48）。用户自己打的时间不经过这里。
 */
export function snapToTenth(seconds: number, limit?: number | null): number {
  if (!Number.isFinite(seconds)) return 0;
  const snapped = Math.round(Math.max(0, seconds) * 10) / 10;
  return typeof limit === "number" && Number.isFinite(limit) && seconds <= limit && snapped > limit ? Math.floor(limit * 10) / 10 : snapped;
}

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
