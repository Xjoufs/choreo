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
  return `${formatTime(startTime)}–${formatTime(endTime)}`;
}
