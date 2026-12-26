import { stageTweenMs } from "../cv/formationTimeline";

/**
 * 两次时间更新隔得比这还近：不是视频自己在播（播放器每 100 毫秒报一次时间），是手指在拖时间条或进度条。
 */
export const SCRUB_GAP_MS = 80;

/**
 * 「跟视频看」舞台上的人滑到新位置用多久（毫秒）。
 *
 * 手指拖着时间走的时候人要跟着手指，不滑：以前每来一个新时间都重新起一段缓动（往回拖 240 毫秒一段），
 * 起了又被下一格打断，人一直追不上。iPhone 上量到手指停住那一下，人离该在的位置最远差 122 点（舞台 361 点见方），
 * 往回拖时显示的是两三秒以前的站位（2026-12-23 检查 F-1，12-24 复测）。
 * 其余照旧：连续播放按两次更新之间实际过去的时间走，点一下跳过去用一小段固定时间滑过去。
 *
 * elapsedMs 是和上一次时间更新隔了多久。
 */
export function stageGlideMs(fromTime: number, toTime: number, elapsedMs: number): number {
  if (elapsedMs >= 0 && elapsedMs < SCRUB_GAP_MS) return 0;
  return stageTweenMs(fromTime, toTime, elapsedMs);
}
