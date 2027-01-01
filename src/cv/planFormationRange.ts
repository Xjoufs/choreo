/**
 * 改一个队形从几秒到几秒：改完各个队形是什么样、别的队形的起止有没有跟着变。
 * reducer 照它改，页面照它说。以前只有 reducer 自己知道结果，页面只会说「时间已改为 0:13–0:17」，
 * 前一个队形跟着从 0:14 结束变成 0:12.5 结束，没人告诉用户（盲审第九轮 2.11、3.5）。
 */
import type { Formation } from "../types/formation";
import { nameAfterRetiming } from "../utils/addFormation";
import { buildFormationTimeline, endMakingWay, formationRangeProblem, keptUntil, ownRangeOf, type HoldSpan, type TimelineBlock } from "./formationTimeline";

/** 页面上按 0.1 秒显示：变得比这还少，看起来就是没变。 */
const SHOWN_STEP_SECONDS = 0.1;

/** 一个队形的起止跟着变了：现在从 start 到 end，两头里哪一头变了。index 是它现在排第几（从 1 起）；estimated：它原来的结束只是推算的，不是定好的。 */
interface NeighbourRangeChange { name: string; index: number; start: number; end: number; startChanged: boolean; endChanged: boolean; estimated: boolean }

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
      ? [{ name: block.name, index: block.index, start: block.start, end: block.end, startChanged, endChanged, estimated: was.estimated === true }] : [];
  });
  return { own: after[at], next: after[at + 1] ?? null, neighbours };
}

/** 把一个队形定成从 start 到 end。代表时刻留在这一段里：原来就在里面的不动，被甩到外面的贴到最近的一头。 */
function formationWithRange(formation: Formation, start: number, end: number): Formation {
  return { ...formation, startTime: start, endTime: end, videoTime: Math.min(end, Math.max(start, formation.videoTime)) };
}

/**
 * 有一个队形要从 start 开始，落在 timeline 上某个队形站着的那一段里：那一个的起止不动，画的时候才让（buildFormationTimeline），
 * 新来的挪走或删掉它自己就回来（盲审第十轮 2.4；以前真的改了它的结束，只有撤销才还得回来）。
 * 这里让代表时刻排在后来那个的前面。临时让路不算改过站位。
 */
function makingWay(formations: Formation[], timeline: readonly TimelineBlock[], start: number, except?: string): Formation[] {
  const before = timeline.filter((block) => block.formationId !== except && block.start < start - 1e-6).pop();
  if (!before || before.estimated || (before.endBeforeWalk ?? before.end) <= start + 1e-6) return formations;
  const end = endMakingWay(before.start, start);
  return formations.map((formation) => formation.formationId === before.formationId
    ? { ...formation, videoTime: Math.min(formation.videoTime, end) } : formation);
}

/** 按时间排进去一个队形；它落在前一个站着的那一段里时，前一个给它让路。timeline 是加之前的时间线。 */
export function withFormationAdded(formations: Formation[], added: Formation, timeline: readonly TimelineBlock[]): Formation[] {
  return [...makingWay(formations, timeline, added.videoTime), added].sort((a, b) => a.videoTime - b.videoTime);
}

/**
 * 去掉一个队形以后，给它让出过时间的那个队形回到了原来的结束：是哪一个，排第几。没有让过返回 null。before 是去掉之前的时间线。
 */
export function timeGivenBack(before: readonly TimelineBlock[], left: Formation[], holds: HoldSpan[] | undefined,
  duration: number | null | undefined): Pick<TimelineBlock, "name" | "index"> | null {
  const gaveWay = new Map(before.flatMap((block) => block.endBeforeWalk === undefined ? [] : [[block.formationId, block.end] as const]));
  return buildFormationTimeline(left, holds, duration)
    .find((block) => block.end >= (gaveWay.get(block.formationId) ?? Infinity) + SHOWN_STEP_SECONDS - 1e-6) ?? null;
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

interface RangeChange { formationId: string; startTime: number; endTime: number }

/** 仅用于没有视频的手工编排。延长的是屏幕上的站定时间，留给走位的尾巴跟着后面的队形一起挪。 */
export function planManualExtension(formations: Formation[], { formationId, startTime, endTime }: RangeChange) {
  if (!Number.isFinite(endTime) || formations.some(f => f.isAIGenerated)) return null;
  const before = buildFormationTimeline(formations, undefined);
  const at = before.findIndex(b => b.formationId === formationId);
  const own = before[at];
  if (!own || !before[at + 1] || startTime !== own.start || endTime < own.end + 0.1 - 1e-6 ||
      before.length !== formations.length || new Set(before.map(b => b.formationId)).size !== before.length) return null;
  const delta = endTime - own.end;
  const later = new Set(before.slice(at + 1).map(b => b.formationId));
  const next = formations.map(f => {
    if (f.formationId === formationId) return retimed(f, startTime, (own.endBeforeWalk ?? own.end) + delta);
    if (!later.has(f.formationId)) return f;
    const range = ownRangeOf(f);
    const videoTime = f.videoTime + delta;
    if (range) return { ...retimed(f, range.start + delta, range.end + delta), videoTime };
    return { ...f, videoTime, name: f.nameEdited ? f.name : nameAfterRetiming(f.name, videoTime) };
  });
  const after = buildFormationTimeline(next, undefined);
  const same = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  if (after.length !== before.length || after.some((b, i) => b.formationId !== before[i].formationId ||
    !same(b.start, before[i].start + (i > at ? delta : 0)) || !same(b.end, before[i].end + (i >= at ? delta : 0)))) return null;
  return { formations: next, count: later.size, delta, first: after[at + 1].start, last: after[after.length - 1].start };
}

/** 改一个队形的起止：名字里的时刻跟着走。 */
function retimed(formation: Formation, start: number, end: number): Formation {
  return { ...formationWithRange(formation, start, end), name: formation.nameEdited ? formation.name : nameAfterRetiming(formation.name, start) };
}

/**
 * 不能改（formationRangeProblem 说得出原因），或者和现在一样，返回 null。
 * 改完它自己的结束可能比要求的早：早出来的那一会儿留给大家走到下一个队形（own.endBeforeWalk，见 buildFormationTimeline）。
 */
export function planFormationRange(
  formations: Formation[],
  holds: HoldSpan[] | undefined,
  duration: number | null | undefined,
  { formationId, startTime, endTime }: RangeChange,
): RangePlan | null {
  const timeline = buildFormationTimeline(formations, holds, duration);
  const index = timeline.findIndex((item) => item.formationId === formationId);
  if (index < 0 || formationRangeProblem(timeline, formationId, startTime, endTime)) return null;
  const target = formations.find((formation) => formation.formationId === formationId)!;
  const block = timeline[index];
  const same = (range: { start: number; end: number } | null) =>
    range !== null && Math.abs(range.start - startTime) < 1e-9 && Math.abs(range.end - endTime) < 1e-9;
  if (same(block) || same(ownRangeOf(target))) return null;
  // 结束没动过（页面上写的是让出走位以后的那个数）：存着的仍是原来的结束，后一个挪走时还回得来。
  const end = block.endBeforeWalk !== undefined && Math.abs(block.end - endTime) < 1e-6 ? block.endBeforeWalk : endTime;
  // 手工队形可以挪到别的队形前面或后面去（formationRangeProblem 已经查过那一段空着）：代表时刻从新的开始算起。
  const reordered = timeline.some((other, i) => i < index ? other.start > startTime : i > index && other.start < startTime);
  const changed = { ...retimed(target, startTime, end), ...(reordered ? { videoTime: startTime } : {}) };
  const next = makingWay(formations, timeline, startTime, formationId).map((formation) => formation.formationId === formationId ? changed : formation);
  return {
    formations: next, reordered, momentMoved: changed.videoTime !== target.videoTime,
    ...timeEffect(timeline, buildFormationTimeline(next, holds, duration), formationId),
  };
}

/**
 * 想排到紧挨着的那个手工队形前面（或后面），可那一段正被它占着：两个对调先后，它的长短不变。不是这种情形、或对调完放不下，返回 null。
 * 以前两边互相挡着，先改哪一个都不行，只能先把一个挪到用不着的地方去（盲审第十轮 2.2）。页面先问过人才用（swapped 是它要挪到哪）。
 */
export function planOrderSwap(
  formations: Formation[],
  holds: HoldSpan[] | undefined,
  duration: number | null | undefined,
  { formationId, startTime, endTime }: RangeChange,
): (RangePlan & { swapped: NeighbourRangeChange }) | null {
  const timeline = buildFormationTimeline(formations, holds, duration);
  const index = timeline.findIndex((item) => item.formationId === formationId);
  const found = index < 0 ? null : formationRangeProblem(timeline, formationId, startTime, endTime);
  if (!timeline[index]?.byHand || (found?.kind !== "before-previous" && found?.kind !== "after-next")) return null;
  const wholeEnd = (block: TimelineBlock) => block.endBeforeWalk ?? block.end;
  const kept = keptUntil(timeline);
  const own = timeline[index];
  const earlier = startTime < own.start;
  const other = timeline[earlier ? index - 1 : index + 1];
  // 往后排：盖过了它在页面上写着的那一段就算，不必盖到让给走位之前的结束（盲审第十轮复查：页面写 0:51，照着填 0:51 却不问）。
  if (!other?.byHand || (earlier ? startTime > other.start + 1e-6 : startTime < other.start - 1e-6 && endTime < other.end - 1e-6)) return null;
  const length = wholeEnd(other) - other.start;
  // 两个原来占着的那一段，对调完还是从头站到尾：往前排时另一个顶到这一段的末尾，往后排时顶到开头。起止没定过的就站到空出来的地方。
  const start = earlier ? Math.max(endTime, other.estimated ? own.start : wholeEnd(own) - length) : Math.min(own.start, startTime - length);
  const free = (from: number, to: number) => from >= 0 && timeline.every((block) => block === own || block === other || from >= kept(block) - 1e-6 || to <= block.start + 1e-6);
  if (!free(startTime, endTime) || !free(start, start + length)) return null;
  const moved = (formation: Formation) => other.estimated
    ? { ...formation, videoTime: start, name: formation.nameEdited ? formation.name : nameAfterRetiming(formation.name, start) }
    : { ...retimed(formation, start, start + length), videoTime: start };
  const next = formations.map((formation) => formation.formationId === formationId ? { ...retimed(formation, startTime, endTime), videoTime: startTime }
    : formation.formationId === other.formationId ? moved(formation) : formation);
  const effect = timeEffect(timeline, buildFormationTimeline(next, holds, duration), formationId);
  const swapped = effect.neighbours.find((change) => change.index === effect.own.index + (earlier ? 1 : -1));
  return swapped ? { formations: next, reordered: true, momentMoved: true, ...effect, swapped } : null;
}
