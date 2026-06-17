/**
 * T-016 — 时间 ↔ 节拍映射工具
 *
 * 在项目创建时，根据视频总时长和节拍标记数量，
 * 将 beat 索引映射到秒数。
 *
 * 算法（第一版简化）：
 *   const beatDuration = videoDuration / (beatMarkers.length + 1);
 *   const timeAtBeat = (beat - firstBeat) * beatDuration;
 */

/**
 * 将节拍值映射到时间（秒）
 * @param beat 当前节拍值
 * @param beatMarkers 节拍标记数组（如 [24, 28, 32, 36, 40]）
 * @param videoDuration 视频总时长（秒）
 */
export function beatToTime(
  beat: number,
  beatMarkers: number[],
  videoDuration: number,
): number {
  if (videoDuration <= 0 || beatMarkers.length === 0) return 0;

  const firstBeat = beatMarkers[0];
  const lastBeat = beatMarkers[beatMarkers.length - 1];
  const beatCount = beatMarkers.length + 1; // intervals between markers
  const beatDuration = videoDuration / beatCount;

  // Clamp beat to [firstBeat, lastBeat]
  const clampedBeat = Math.max(firstBeat, Math.min(beat, lastBeat));
  const offset = clampedBeat - firstBeat;

  return Math.round(offset * beatDuration * 100) / 100;
}

/**
 * 将时间（秒）映射到最近的节拍值
 * @param time 当前时间（秒）
 * @param beatMarkers 节拍标记数组
 * @param videoDuration 视频总时长（秒）
 */
export function timeToBeat(
  time: number,
  beatMarkers: number[],
  videoDuration: number,
): number {
  if (videoDuration <= 0 || beatMarkers.length === 0) return 0;

  const firstBeat = beatMarkers[0];
  const lastBeat = beatMarkers[beatMarkers.length - 1];
  const beatCount = beatMarkers.length + 1;
  const beatDuration = videoDuration / beatCount;

  const offset = Math.round(time / beatDuration);
  return Math.max(firstBeat, Math.min(firstBeat + offset, lastBeat));
}
