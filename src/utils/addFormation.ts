/**
 * 「加一个队形」放在哪、叫什么、带谁的站位：只在这里定一次。
 * 编辑器的「添加队形」和检查页的「加队形」都走它；以前各写一份，检查页那份不认识没有视频的项目，
 * 手工项目加第二个队形时被拦在「请先把视频拖到别的时刻」（2026-12-23 盲审）。
 */
import type { Formation } from "../types/formation";
import { clockLabel, roundToHundredths } from "./formatTime";

/** 两个队形在时间上至少隔这么久；更近就算同一个时刻（reducer 也按它拒收）。 */
export const FORMATION_MIN_GAP = 0.5;
/** 没有视频时，新队形默认比末尾晚这么多秒：常见速度下约一个八拍，时间轴上看得出先后。 */
const APPEND_AFTER_SECONDS = 4;

type AddFormationPlan =
  /** insert：按时间排进去（INSERT_FORMATION）；append：接在末尾（ADD_FORMATION）。 */
  | { kind: "add"; placement: "insert" | "append"; formation: Formation }
  /** 视频此刻已经有队形了。 */
  | { kind: "clash"; time: number; clash: Formation }
  /** 视频此刻不在视频范围内。 */
  | { kind: "out-of-range" }
  /** 没有视频可对，而末尾队形已经在终点。 */
  | { kind: "at-end" };

/** 有没有能对着看的视频（mock 检测用的假地址不算）。 */
export function hasWatchableVideo(videoUri: string | null | undefined): boolean {
  return Boolean(videoUri && !videoUri.startsWith("mock://"));
}

export function planAddedFormation(input: {
  formations: readonly Formation[];
  videoUri?: string | null;
  /** 视频现在停在哪（秒）；没有视频时不用。 */
  videoTime: number;
  videoDuration?: number | null;
  /** 站位从哪个队形复制；不给就用时间上离新队形最近的那个。 */
  copyFrom?: Formation;
  formationId: string;
}): AddFormationPlan {
  const { formations, formationId } = input;
  const duration = Number.isFinite(input.videoDuration) && input.videoDuration! > 0 ? input.videoDuration! : null;
  const build = (name: string, videoTime: number): Formation => {
    const source = input.copyFrom ?? nearestInTime(formations, videoTime);
    return {
      formationId, name, videoTime,
      dancers: (source?.dancers ?? []).map((dancer) => ({ ...dancer })),
      isAIGenerated: false, isManuallyEdited: true,
    };
  };
  if (hasWatchableVideo(input.videoUri)) {
    // 对着视频补队形：加在视频现在停的时刻。
    // 先拿没取整的时刻和视频长度比，再取整，并且不超过视频长度：视频播到头时时刻正好等于长度，
    // 取整可能比长度大出一点点，那不算出界（reducer 也拒收比长度大的时刻）。
    const raw = input.videoTime;
    if (!Number.isFinite(raw) || raw < 0 || (duration !== null && raw > duration)) return { kind: "out-of-range" };
    const time = duration === null ? roundToHundredths(raw) : Math.min(roundToHundredths(raw), duration);
    const clash = formations.find((formation) => Math.abs(formation.videoTime - time) < FORMATION_MIN_GAP);
    if (clash) return { kind: "clash", time, clash };
    return formations.length === 0
      ? { kind: "add", placement: "append", formation: build("队形 1", time) }
      : { kind: "add", placement: "insert", formation: build(`新队形 ${clockLabel(time)}`, time) };
  }
  if (formations.length === 0) return { kind: "add", placement: "append", formation: build("队形 1", 0) };
  // 没有视频：时间是凭空排的，接在末尾。
  const last = Math.max(0, ...formations.map((formation) => formation.videoTime));
  const maximum = duration ?? Number.POSITIVE_INFINITY;
  if (last >= maximum) return { kind: "at-end" };
  const time = Math.min(last + APPEND_AFTER_SECONDS, last + (maximum - last) / 2);
  return { kind: "add", placement: "append", formation: build(`队形 ${formations.length + 1}`, time) };
}

function nearestInTime(formations: readonly Formation[], time: number): Formation | undefined {
  return formations.reduce<Formation | undefined>((best, formation) =>
    !best || Math.abs(formation.videoTime - time) < Math.abs(best.videoTime - time) ? formation : best, undefined);
}
