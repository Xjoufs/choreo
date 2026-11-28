/**
 * 同步播放页（无视频或拆开播放时）的纯时钟步进。
 *
 * - 不播放时时间不变，仅推进 lastTickMs，避免恢复播放时一次跳一大段。
 * - 单步不超过 maxStepSec（默认 0.1 s），防止切后台回来或掉帧时时间猛跳。
 * - 不超过 duration；时钟倒退（nowMs < lastTickMs）按 0 步处理。
 */
export function advanceStageClock(
  prevTime: number,
  lastTickMs: number,
  nowMs: number,
  playing: boolean,
  duration: number,
  maxStepSec = 0.1,
): { time: number; lastTickMs: number } {
  if (!playing) {
    return { time: prevTime, lastTickMs: nowMs };
  }
  const rawDeltaSec = (nowMs - lastTickMs) / 1000;
  const capSec = Number.isFinite(maxStepSec) && maxStepSec > 0 ? maxStepSec : 0;
  const stepSec = Number.isFinite(rawDeltaSec) && rawDeltaSec > 0
    ? Math.min(rawDeltaSec, capSec)
    : 0;
  const advanced = prevTime + stepSec;
  const time = Number.isFinite(duration) && duration >= 0
    ? Math.min(advanced, duration)
    : advanced;
  return { time, lastTickMs: nowMs };
}
