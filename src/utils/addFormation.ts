/**
 * 「加一个队形」放在哪、叫什么、带谁的站位：只在这里定一次。
 * 编辑器的「添加队形」和检查页的「加队形」都走它；以前各写一份，检查页那份不认识没有视频的项目，
 * 手工项目加第二个队形时被拦在「请先把视频拖到别的时刻」（2026-12-23 盲审）。
 */
import type { Formation } from "../types/formation";
import { formatTime, roundToHundredths } from "./formatTime";

/** 两个队形在时间上至少隔这么久；更近就算同一个时刻（reducer 也按它拒收）。 */
export const FORMATION_MIN_GAP = 0.5;
/** 没有视频时，新队形默认比末尾晚这么多秒：常见速度下约一个八拍，时间轴上看得出先后。 */
const APPEND_AFTER_SECONDS = 4;
/** 没有视频、末尾队形的结束时间是定好的：新队形在它结束之后留这么多秒走位再开始（和上面隔 4 秒时拿一半走位是同一个数）。 */
const MOVE_AFTER_HOLD_SECONDS = 2;
/** 视频停在离末尾这么近以内就算放完了（播放器停下的时刻常比标称长度早一点；一起播放页判「播到头」用的也是这个数）。 */
const VIDEO_END_SLACK_SECONDS = 0.2;

/**
 * 一个队形占着哪一段时间：就是 buildFormationTimeline 的结果（这里只写出用到的几项，本层不引用算法层）。
 * estimated：这一段只是按前后队形推算的（手工队形没定过起止），别的队形挤过来它会让。
 */
interface FormationSpan { formationId: string; start: number; end: number; estimated: boolean }

type AddFormationPlan =
  /** insert：按时间排进去（INSERT_FORMATION）；append：接在末尾（ADD_FORMATION）。 */
  | { kind: "add"; placement: "insert" | "append"; formation: Formation }
  /**
   * 视频此刻已经有队形了：离 clash 的时刻不到 FORMATION_MIN_GAP 秒，或者落在它站着的那段时间里。
   * 后一种带 within（那一段的起止）：要在这里另加一个，得先把它的起止改开。
   */
  | { kind: "clash"; time: number; clash: Formation; within?: { start: number; end: number } }
  /** 视频此刻不是一个能用的时刻（不是数，或比 0 小）。 */
  | { kind: "out-of-range" };

/**
 * 对着视频加的队形叫什么：「新队形 0:47」，带形状时接在后面（「新队形 0:47 · 一排」）。
 * 时刻按整秒写，和各页写时间的办法一样（盲审第六轮 3.14：原来写到百分之一秒，「新队形 0:47.87」）；精确的时刻在时间框里。
 * 编辑页的「添加」和检查页的「存此刻」都用它。
 */
export function addedFormationName(time: number, shape?: string): string {
  return `新队形 ${formatTime(time)}${shape ? ` · ${shape}` : ""}`;
}

/** 改了一个队形的时间以后它叫什么：自动名里的时刻跟着走（盲审第七轮：排到 0:20 了还叫「新队形 0:49」）；人起的名字不动。 */
export function nameAfterRetiming(name: string, time: number): string {
  return name.replace(/^新队形 \d+:\d{2}(?= |$)/, addedFormationName(time));
}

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
  /**
   * 现在每个队形各占哪一段时间（buildFormationTimeline 的结果）。一个队形是从几秒到几秒的一段（主人 2026-12-25），
   * 新队形不能落进别人已经定好的那一段里：那样会把人家的结束时间悄悄改短（盲审第六轮 2.3）。
   */
  ranges: ReadonlyArray<FormationSpan>;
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
  // 接在最后一个队形后面的时刻。末尾队形定过结束时间的，从它结束之后留出走位的时间再开始，不落进它里面。
  // 不拿视频长度拦：队形可以排到视频结束之后，视频放完以后只播队形（主人 2026-12-25，盲审第六轮 2.1）。
  const afterLast = () => {
    const lastStart = Math.max(0, ...formations.map((formation) => formation.videoTime));
    const last = Math.max(lastStart, ...input.ranges.filter((span) => !span.estimated).map((span) => span.end));
    return Math.max(lastStart + APPEND_AFTER_SECONDS, last + MOVE_AFTER_HOLD_SECONDS);
  };
  if (hasWatchableVideo(input.videoUri)) {
    // 对着视频补队形：加在视频现在停的时刻。
    const raw = input.videoTime;
    if (!Number.isFinite(raw) || raw < 0) return { kind: "out-of-range" };
    const time = roundToHundredths(raw);
    const near = formations.find((formation) => Math.abs(formation.videoTime - time) < FORMATION_MIN_GAP);
    // 这一刻落在某个队形站着的那段时间里（识别出来的站定段，或人定的起止）：它已经有队形了。只是推算出来的那一段不算。
    const held = input.ranges.find((span) => !span.estimated && time >= span.start - 1e-6 && time <= span.end + 1e-6);
    const holder = held && formations.find((formation) => formation.formationId === held.formationId);
    if (near || (held && holder)) {
      // 视频已经放完，这一刻又有队形了：新队形接在最后一个队形后面，排到视频结束之后。
      if (duration !== null && raw >= duration - VIDEO_END_SLACK_SECONDS) {
        const later = afterLast();
        return { kind: "add", placement: "insert", formation: build(addedFormationName(later), later) };
      }
      return near ? { kind: "clash", time, clash: near }
        : { kind: "clash", time, clash: holder!, within: { start: held!.start, end: held!.end } };
    }
    return formations.length === 0
      ? { kind: "add", placement: "append", formation: build("队形 1", time) }
      : { kind: "add", placement: "insert", formation: build(addedFormationName(time), time) };
  }
  if (formations.length === 0) return { kind: "add", placement: "append", formation: build("队形 1", 0) };
  // 没有视频：时间是凭空排的，接在末尾。
  return { kind: "add", placement: "append", formation: build(`队形 ${formations.length + 1}`, afterLast()) };
}

function nearestInTime(formations: readonly Formation[], time: number): Formation | undefined {
  return formations.reduce<Formation | undefined>((best, formation) =>
    !best || Math.abs(formation.videoTime - time) < Math.abs(best.videoTime - time) ? formation : best, undefined);
}
