/**
 * 改一个队形从几秒到几秒：改完各个队形是什么样、别的队形的起止有没有跟着变。
 * reducer 照它改，页面照它说。以前只有 reducer 自己知道结果，页面只会说「时间已改为 0:13–0:17」，
 * 前一个队形跟着从 0:14 结束变成 0:12.5 结束，没人告诉用户（盲审第九轮 2.11、3.5）。
 */
import type { Formation } from "../types/formation";
import { nameAfterRetiming } from "../utils/addFormation";
import { buildFormationTimeline, formationRangeProblem, ownRangeOf, type HoldSpan, type TimelineBlock } from "./formationTimeline";

/** 页面上按 0.1 秒显示：变得比这还少，看起来就是没变。 */
const SHOWN_STEP_SECONDS = 0.1;

/** 一个队形的起止跟着变了：现在从 start 到 end，两头里哪一头变了。index 是它现在排第几（从 1 起）。 */
interface NeighbourRangeChange { name: string; index: number; start: number; end: number; startChanged: boolean; endChanged: boolean }

/** 改了、加了一个队形以后的时间线上：它自己占的那一段，它后面的那个队形，和起止跟着变了的别的队形。 */
export interface TimeEffect {
  own: TimelineBlock;
  next: TimelineBlock | null;
  neighbours: NeighbourRangeChange[];
  /** 它的结束不是人填的，是后面放不下、替人缩短的（页面上只改了开始、整段往后挪时）。 */
  cramped?: boolean;
}

function timeEffect(before: readonly TimelineBlock[], after: readonly TimelineBlock[], formationId: string): TimeEffect {
  const old = new Map(before.map((block) => [block.formationId, block]));
  const differs = (a: number, b: number) => Math.abs(a - b) >= SHOWN_STEP_SECONDS - 1e-6;
  const at = after.findIndex((block) => block.formationId === formationId);
  const neighbours = after.flatMap((block) => {
    const was = old.get(block.formationId);
    if (!was || block.formationId === formationId) return [];
    const startChanged = differs(block.start, was.start);
    const endChanged = differs(block.end, was.end);
    return startChanged || endChanged
      ? [{ name: block.name, index: block.index, start: block.start, end: block.end, startChanged, endChanged }] : [];
  });
  return { own: after[at], next: after[at + 1] ?? null, neighbours };
}

/** 把一个队形定成从 start 到 end。代表时刻留在这一段里：原来就在里面的不动，被甩到外面的贴到最近的一头。 */
function formationWithRange(formation: Formation, start: number, end: number): Formation {
  return { ...formation, startTime: start, endTime: end, videoTime: Math.min(end, Math.max(start, formation.videoTime)), isManuallyEdited: true };
}

/** 按时间排进去一个队形。shorten：前面那个队形同时改成从 start 到 end，给走过来的人让出时间（planAddedFormation 定的）。 */
export function withFormationAdded(formations: Formation[], added: Formation, shorten?: { formationId: string; start: number; end: number }): Formation[] {
  const lender = shorten && formations.find((formation) => formation.formationId === shorten.formationId);
  if (!lender) return [...formations, added].sort((a, b) => a.videoTime - b.videoTime);
  const { startTime, endTime, videoTime } = lender;
  const borrowed = { from: lender.formationId, start: shorten.start, end: shorten.end, before: { videoTime, ...(ownRangeOf(lender) ? { startTime, endTime } : {}) } };
  return [...formations.map((formation) => formation === lender ? formationWithRange(formation, shorten.start, shorten.end) : formation), { ...added, borrowed }]
    .sort((a, b) => a.videoTime - b.videoTime);
}

/**
 * 去掉一个队形。加它时前面那个队形让出过时间，就还回去：以前加了又删，前面那个还停在让出后的结束，
 * 播放时大家比视频早走一秒，用户却没改过它（盲审第九轮合并后复查）。那以后它的起止又改过，或者中间又加了别的队形，就不动。
 */
export function withFormationRemoved(formations: Formation[], formationId: string): Formation[] {
  const gone = formations.find((formation) => formation.formationId === formationId);
  const left = formations.filter((formation) => formation !== gone);
  const loan = gone?.borrowed;
  const lender = left.find((formation) => formation.formationId === loan?.from);
  if (!gone || !loan || !lender || lender.startTime !== loan.start || lender.endTime !== loan.end || !Number.isFinite(loan.before?.videoTime) ||
    left.some((formation) => formation.videoTime > lender.videoTime && formation.videoTime < gone.videoTime)) return left;
  const { startTime: _start, endTime: _end, ...rest } = lender;
  const own = ownRangeOf(loan.before);
  const returned: Formation = { ...rest, videoTime: loan.before.videoTime, ...(own ? { startTime: own.start, endTime: own.end } : {}) };
  return left.map((formation) => formation === lender ? returned : formation);
}

/** 加进来以后它站几秒到几秒，别的队形的起止变了没有。before 是加之前的时间线。 */
export function addedFormationEffect(before: readonly TimelineBlock[], formations: Formation[], holds: HoldSpan[] | undefined,
  duration: number | null | undefined, formationId: string): TimeEffect {
  return timeEffect(before, buildFormationTimeline(formations, holds, duration), formationId);
}

interface RangePlan extends TimeEffect {
  formations: Formation[];
  /** 代表时刻换了。 */
  momentMoved: boolean;
  /** 越过了别的队形，先后变了（formations 还没重新排）。 */
  reordered: boolean;
}

/**
 * 不能改（formationRangeProblem 说得出原因），或者和现在一样，返回 null。
 * 改完它自己的结束可能比要求的早：早出来的那一会儿留给大家走到下一个队形（own.endBeforeWalk，见 buildFormationTimeline）。
 */
export function planFormationRange(
  formations: Formation[],
  holds: HoldSpan[] | undefined,
  duration: number | null | undefined,
  change: { formationId: string; startTime: number; endTime: number },
): RangePlan | null {
  const { formationId, startTime, endTime } = change;
  const timeline = buildFormationTimeline(formations, holds, duration);
  const index = timeline.findIndex((item) => item.formationId === formationId);
  if (index < 0 || formationRangeProblem(timeline, formationId, startTime, endTime)) return null;
  const target = formations.find((formation) => formation.formationId === formationId)!;
  const same = (range: { start: number; end: number } | null) =>
    range !== null && Math.abs(range.start - startTime) < 1e-9 && Math.abs(range.end - endTime) < 1e-9;
  if (same(timeline[index]) || same(ownRangeOf(target))) return null;
  // 手工队形可以挪到别的队形前面或后面去（formationRangeProblem 已经查过那一段空着）：代表时刻从新的开始算起。
  const reordered = timeline.some((other, i) => i < index ? other.start > startTime : i > index && other.start < startTime);
  const ranged = formationWithRange(target, startTime, endTime);
  const changed = { ...ranged, name: nameAfterRetiming(target.name, startTime), ...(reordered ? { videoTime: startTime } : {}) };
  const next = formations.map((formation) => formation.formationId === formationId ? changed : formation);
  return {
    formations: next, reordered, momentMoved: changed.videoTime !== target.videoTime,
    ...timeEffect(timeline, buildFormationTimeline(next, holds, duration), formationId),
  };
}
