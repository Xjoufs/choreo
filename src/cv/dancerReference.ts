import type { AutoFormationAnalysisRun, NativePoseBBox } from "../types/nativePose";

/** 「几号是谁」的对照：点名时刻的一帧画面，加上每个编号在这一帧里的人框。坐标都是 0–1。 */
export interface DancerReference {
  /** 这一帧在视频里的时刻（秒）。 */
  time: number;
  imageSize: { width: number; height: number };
  /** 按编号排列（下标 0 是 1 号）：这个人在这一帧里的框；这一帧里没有这个人时为 null。 */
  dancerBoxes: Array<NativePoseBBox | null>;
}

/**
 * 从识别结果里取出对照用的那一帧：用户点名的几个时刻里，编号最全的那一个（一样全时取最早的）。
 * 点名时刻的编号是用户自己点的，所以拿它当「几号原本是谁」的依据。
 * 不是点名识别出来的结果、或者点名时刻没有抽样帧时返回 null。
 */
export function buildDancerReference(run: AutoFormationAnalysisRun | null | undefined): DancerReference | null {
  const anchorTimes = run?.identity?.anchorTimes ?? [];
  if (!run || anchorTimes.length === 0 || !(run.sampleFps > 0)) return null;
  let best: { time: number; frame: AutoFormationAnalysisRun["frames"][number]; count: number } | null = null;
  for (const time of anchorTimes) {
    const frame = run.frames.reduce<AutoFormationAnalysisRun["frames"][number] | null>((nearest, item) =>
      !nearest || Math.abs(item.timestamp - time) < Math.abs(nearest.timestamp - time) ? item : nearest, null);
    if (!frame || Math.abs(frame.timestamp - time) > 0.6 / run.sampleFps) continue;
    if (!(frame.imageSize.width > 0) || !(frame.imageSize.height > 0)) continue;
    const count = new Set(frame.persons.flatMap((person) =>
      person.targetDancerId !== undefined && person.targetDancerId >= 1 && person.targetDancerId <= run.expectedPeople
        ? [person.targetDancerId] : [])).size;
    if (!best || count > best.count) best = { time: frame.timestamp, frame, count };
  }
  if (!best || best.count === 0) return null;
  const { width, height } = best.frame.imageSize;
  const boxOf = (dancer: number): NativePoseBBox | null => {
    const person = best!.frame.persons.find((item) => item.targetDancerId === dancer);
    if (!person) return null;
    return {
      x1: Math.max(0, person.bbox.x1 / width), y1: Math.max(0, person.bbox.y1 / height),
      x2: Math.min(1, person.bbox.x2 / width), y2: Math.min(1, person.bbox.y2 / height),
    };
  };
  const dancerBoxes = Array.from({ length: run.expectedPeople }, (_, index) => boxOf(index + 1));
  return { time: best.time, imageSize: { width, height }, dancerBoxes };
}
