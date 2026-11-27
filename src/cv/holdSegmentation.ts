/**
 * 切队形：从带编号的抽样帧里找出「大家都站定」的时段（hold），每个时段之后成为一个队形。
 * 入口是 frameMotionOf；同一文件里还有比较站位要用的前后深度估计。不看舞台坐标，只看画面里的人框。
 */
import type { NativePoseFrameDetection, NativePosePerson, NativePosePoint } from "../types/nativePose";
import { median } from "../utils/collections";
import { IDENTITY_MIN_DETECTION_SCORE } from "./identityFrames";

/**
 * 一帧里最多几位舞者可以没有编号而仍然出队形（缺的人停在最后一次确定的位置、标成不确定）。
 * 3 人以上允许 1 位，8 人允许 2 位，12 人起允许 3 位；1–2 人不允许。这是产品侧的取舍，没有研究数据支持。
 */
export function maxHeldDancersFor(expectedPeople: number): number {
  return expectedPeople < 3 ? 0 : Math.max(1, Math.floor(expectedPeople / 4));
}

/** 纵队前后多少秒内露面才算「从纵队里走出来的」；离纵队线多远（按人高）以内。 */
const COLUMN_EMERGE_SECONDS = 3;

const COLUMN_EMERGE_DISTANCE = 0.6;

const COLUMN_EMERGE_WINDOW = 0.5;

/**
 * 纵队里每个人的脚底像素纵坐标（越大越靠近镜头），固定机位下不同时刻可以直接比。
 * 纵队期间露过面（包括探身）的人：纵队期间的中位数。从头到尾没露面的人：纵队结束后（不行再看开始前）几秒内第一次露面起 0.5 秒的中位数，
 * 且露面时离纵队线不超过 0.6 个人高；否则不给（推不出来）。
 */
export function columnFeet(frames: NativePoseFrameDetection[], start: number, end: number, ids: number[]): Map<number, number> {
  const out = new Map<number, number>();
  const inColumn = frames.filter((frame) => frame.timestamp >= start - 1e-6 && frame.timestamp <= end + 1e-6);
  const xs: number[] = [];
  const heights: number[] = [];
  const hidden: number[] = [];
  for (const id of ids) {
    const people = inColumn.flatMap((frame) => frame.persons.filter((person) => person.targetDancerId === id));
    if (people.length === 0) {
      hidden.push(id);
      continue;
    }
    out.set(id, median(people.map((person) => person.bbox.y2)));
    xs.push(...people.map((person) => person.footPoint.x));
    heights.push(...people.map((person) => person.bbox.y2 - person.bbox.y1));
  }
  if (xs.length === 0) return out;
  const line = median(xs);
  const height = median(heights);
  const emerge = (id: number, after: boolean) => {
    const near = frames.filter((frame) => after
      ? frame.timestamp > end && frame.timestamp <= end + COLUMN_EMERGE_SECONDS
      : frame.timestamp < start && frame.timestamp >= start - COLUMN_EMERGE_SECONDS);
    if (!after) near.reverse();
    const firstAt = near.findIndex((frame) => frame.persons.some((person) => person.targetDancerId === id));
    if (firstAt < 0) return undefined;
    const t0 = near[firstAt].timestamp;
    const people = near.filter((frame) => Math.abs(frame.timestamp - t0) <= COLUMN_EMERGE_WINDOW)
      .flatMap((frame) => frame.persons.filter((person) => person.targetDancerId === id));
    const x = median(people.map((person) => person.footPoint.x));
    if (Math.abs(x - line) > COLUMN_EMERGE_DISTANCE * height) return undefined;
    return median(people.map((person) => person.bbox.y2));
  };
  for (const id of hidden) {
    const y = emerge(id, true) ?? emerge(id, false);
    if (y !== undefined) out.set(id, y);
  }
  return out;
}

/**
 * 每位舞者在这些抽样帧上「按人高归一的前后位置」：人框底边的像素纵坐标（取各帧中位数）÷ 所有人框高的中位数。
 * 越大越靠近镜头。用几帧的中位数是为了压掉单帧的抖动。
 */
export function relativeDepths(frames: NativePoseFrameDetection[], timestamps: number[]): Map<number, number> {
  const bottoms = new Map<number, number[]>();
  const heights: number[] = [];
  for (const frame of frames) {
    if (!timestamps.some((time) => Math.abs(time - frame.timestamp) < 0.02)) continue;
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const list = bottoms.get(person.targetDancerId) ?? [];
      list.push(person.bbox.y2);
      bottoms.set(person.targetDancerId, list);
      heights.push(person.bbox.y2 - person.bbox.y1);
    }
  }
  const out = new Map<number, number>();
  const height = heights.length ? median(heights) : 0;
  if (!(height > 0)) return out;
  for (const [dancer, list] of bottoms) out.set(dancer, median(list) / height);
  return out;
}

/** 站位差里前后方向的权重：前后挪一点在画面里只有几个像素，但对队形的意义和左右挪一大步一样。 */
export const DEPTH_WEIGHT = 5;

/**
 * 两帧算同一个队形的站位差上限（按人高归一，前后加权，所有人取平均）。
 * 三段真机视频上：同一个队形内的帧互相之间 ≤ 0.18，换了队形的 ≥ 0.30。
 */
export const SAME_FORMATION_DISTANCE = 0.22;

/**
 * 单独一个人两帧之间的站位差上限（同样按人高归一、前后乘 5）。
 * 只看平均值时，一个人走到新位置、其余人不动，会被摊薄成很小的站位差而算成同一个队形；所以每个人也要各自在这个范围内。
 */
export const ONE_DANCER_DISTANCE = 0.6;

/** 两个站定段之间没有一帧换位时，合并用的平均站位差上限（比 SAME_FORMATION_DISTANCE 宽）。 */
export const ADJACENT_FORMATION_DISTANCE = 0.3;

/** 比较站位时每个人的脚点先取前后这么多秒内的中位数，压掉检测抖动和起跳（每秒 10 帧时是前后各 2 帧，每秒 1 帧时不起作用）。 */
const POSITION_SMOOTH_SECONDS = 0.2;

/** 每帧里每位舞者的脚点在前后 POSITION_SMOOTH_SECONDS 秒内的中位数。 */
function smoothFootPoints(sorted: NativePoseFrameDetection[]): Map<NativePoseFrameDetection, Map<number, NativePosePoint>> {
  const out = new Map<NativePoseFrameDetection, Map<number, NativePosePoint>>();
  let from = 0;
  let to = 0;
  sorted.forEach((frame, index) => {
    while (sorted[from].timestamp < frame.timestamp - POSITION_SMOOTH_SECONDS - 1e-6) from += 1;
    if (to < index) to = index;
    while (to + 1 < sorted.length && sorted[to + 1].timestamp <= frame.timestamp + POSITION_SMOOTH_SECONDS + 1e-6) to += 1;
    const points = new Map<number, NativePosePoint>();
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const xs: number[] = [];
      const ys: number[] = [];
      for (let j = from; j <= to; j += 1) {
        const other = sorted[j].persons.find((item) => item.targetDancerId === person.targetDancerId);
        if (!other) continue;
        xs.push(other.footPoint.x);
        ys.push(other.footPoint.y);
      }
      points.set(person.targetDancerId, { x: median(xs), y: median(ys) });
    }
    out.set(frame, points);
  });
  return out;
}

/**
 * 按人高归一时用的「人高」：这位舞者前后 HEIGHT_WINDOW_SECONDS 秒内人框高的 HEIGHT_PERCENTILE 分位。
 * 不用这一帧自己的框高：蹲下、躺地、大跨步时框高会缩到一半甚至更少，按它归一会把脚下没动的人算成走了一大步，
 * 把同一个队形切开（studio-10 第 23–30 秒有人蹲下、第 86–90 秒全体躺地，都被当成了过渡）。
 */
const HEIGHT_WINDOW_SECONDS = 5;

const HEIGHT_PERCENTILE = 0.9;

export type ReferenceHeights = Map<NativePoseFrameDetection, Map<number, number>>;

export function referenceHeights(sorted: NativePoseFrameDetection[]): ReferenceHeights {
  const series = new Map<number, Array<{ t: number; h: number }>>();
  for (const frame of sorted) {
    for (const person of frame.persons) {
      if (person.targetDancerId === undefined) continue;
      const h = person.bbox.y2 - person.bbox.y1;
      if (!(h > 0)) continue;
      const list = series.get(person.targetDancerId) ?? [];
      list.push({ t: frame.timestamp, h });
      series.set(person.targetDancerId, list);
    }
  }
  const lookup = new Map<number, Map<number, number>>();
  for (const [dancer, list] of series) {
    const byTime = new Map<number, number>();
    let from = 0;
    let to = 0;
    list.forEach((sample, index) => {
      while (list[from].t < sample.t - HEIGHT_WINDOW_SECONDS - 1e-6) from += 1;
      if (to < index) to = index;
      while (to + 1 < list.length && list[to + 1].t <= sample.t + HEIGHT_WINDOW_SECONDS + 1e-6) to += 1;
      const heights = list.slice(from, to + 1).map((item) => item.h).sort((a, b) => a - b);
      byTime.set(sample.t, heights[Math.min(heights.length - 1, Math.floor(HEIGHT_PERCENTILE * heights.length))]);
    });
    lookup.set(dancer, byTime);
  }
  const out: ReferenceHeights = new Map();
  for (const frame of sorted) {
    const heights = new Map<number, number>();
    for (const person of frame.persons) {
      const h = person.targetDancerId === undefined ? undefined : lookup.get(person.targetDancerId)?.get(frame.timestamp);
      if (h !== undefined) heights.set(person.targetDancerId!, h);
    }
    out.set(frame, heights);
  }
  return out;
}

/** 相邻抽样帧的典型间隔（秒）；算不出来时按每秒 1 帧。 */
function sampleStep(sorted: NativePoseFrameDetection[]): number {
  const steps = sorted.slice(1).map((frame, index) => frame.timestamp - sorted[index].timestamp).filter((step) => step > 0);
  return steps.length ? median(steps) : 1;
}

/** 均匀挑出至多 limit 个元素（保留首尾）。 */
function evenly<T>(items: T[], limit: number): T[] {
  if (items.length <= limit) return items;
  return Array.from({ length: limit }, (_, index) => items[Math.round((index * (items.length - 1)) / (limit - 1))]);
}

/**
 * 把抽样帧分成「站定段」，并给每帧一个稳不稳的分数。全部按人高归一，不依赖舞台校准。
 *
 * 站位差 = 每个人脚点（左右取脚踝、上下取框底，先取前后 0.2 秒的中位数）的位移，其中前后方向乘 5，再除以人框高。
 * 一帧与当前这一段里的每一帧比：所有人的平均站位差 ≤ 0.22，并且每个人各自的站位差 ≤ ONE_DANCER_DISTANCE，就接在这一段里；否则另起一段。
 * 换位过程中的帧会各自成为只有一两帧的段，随后被「至少站定 1.5 秒」筛掉。
 * calmness = 与前后帧的最大脚步位移 + 人框形状变化的中位数，越小越稳，用来挑队形的代表画面。
 */
export function frameMotionOf(
  frames: NativePoseFrameDetection[],
  expectedPeople?: number,
): Map<number, FrameMotion> {
  const sorted = [...frames].sort((a, b) => a.timestamp - b.timestamp);
  const smoothed = smoothFootPoints(sorted);
  const tall = referenceHeights(sorted);
  // 「隔几帧还能并」按秒算，换抽样率时含义不变（每秒 1 帧时就是 2 帧）。
  const maxGapFrames = Math.max(1, Math.round(MERGE_GAP_SECONDS / sampleStep(sorted)));
  const between = (a: NativePoseFrameDetection, b: NativePoseFrameDetection) => {
    const displacement: number[] = [];
    const moves: Array<{ dx: number; dy: number }> = [];
    const shape: number[] = [];
    for (const person of a.persons) {
      const other = b.persons.find((item) => item.targetDancerId === person.targetDancerId);
      if (!other || person.targetDancerId === undefined) continue;
      const heightA = person.bbox.y2 - person.bbox.y1;
      const heightB = other.bbox.y2 - other.bbox.y1;
      const height = ((tall.get(a)?.get(person.targetDancerId) ?? heightA) + (tall.get(b)?.get(person.targetDancerId) ?? heightB)) / 2;
      if (!(height > 0)) continue;
      const dx = person.footPoint.x - other.footPoint.x;
      const dy = person.footPoint.y - other.footPoint.y;
      displacement.push(Math.hypot(dx, dy) / height);
      const footA = smoothed.get(a)?.get(person.targetDancerId) ?? person.footPoint;
      const footB = smoothed.get(b)?.get(person.targetDancerId) ?? other.footPoint;
      moves.push({ dx: (footA.x - footB.x) / height, dy: (footA.y - footB.y) / height });
      shape.push((Math.abs((person.bbox.x2 - person.bbox.x1) - (other.bbox.x2 - other.bbox.x1)) + Math.abs(heightA - heightB)) / height);
    }
    // 试过「整组一起平移不算换队形」（2026-11-14）：能补上第三段视频 48–73 秒的空档，
    // 但会把用户指出是换位中的画面（第二段 125 秒）重新算成队形，加上限后结果随上限大幅摆动，所以没有采用。
    return displacement.length ? {
      displacement: Math.max(...displacement), shape: median(shape),
      layout: moves.reduce((sum, move) => sum + Math.hypot(move.dx, DEPTH_WEIGHT * move.dy), 0) / moves.length,
      worst: Math.max(...moves.map((move) => Math.hypot(move.dx, DEPTH_WEIGHT * move.dy))),
    } : null;
  };
  const out = new Map<number, FrameMotion>();
  let hold = -1;
  let members: NativePoseFrameDetection[] = [];
  sorted.forEach((frame, index) => {
    const same = members.length > 0 && members.every((member) => {
      const distance = between(frame, member);
      return distance !== null && distance.layout <= SAME_FORMATION_DISTANCE && distance.worst <= ONE_DANCER_DISTANCE;
    });
    if (!same) {
      hold += 1;
      members = [];
    }
    members.push(frame);
    const sides = [index > 0 ? between(frame, sorted[index - 1]) : null, index + 1 < sorted.length ? between(frame, sorted[index + 1]) : null]
      .filter((side): side is NonNullable<ReturnType<typeof between>> => side !== null);
    out.set(frame.timestamp, {
      hold: frame.persons.length === 0 ? null : hold,
      calmness: sides.length
        ? Math.max(...sides.map((side) => side.displacement)) + Math.max(...sides.map((side) => side.shape))
        : Infinity,
    });
  });

  // 同一个站位被一两帧的晃动切成前后两段时并回一段：两段之间最多隔 MERGE_GAP_SECONDS 秒的抽样帧，
  // 且两段的帧两两相比，站位差的中位数仍在「同一个队形」以内。
  const holds: Array<{ id: number; frames: NativePoseFrameDetection[] }> = [];
  for (const frame of sorted) {
    const id = out.get(frame.timestamp)?.hold;
    if (id === null || id === undefined) continue;
    const last = holds[holds.length - 1];
    if (last && last.id === id) last.frames.push(frame);
    else holds.push({ id, frames: [frame] });
  }
  const indexOf = new Map(sorted.map((frame, index) => [frame.timestamp, index]));
  let anchor = 0;
  for (let next = 1; next < holds.length; next += 1) {
    const a = holds[anchor];
    const b = holds[next];
    // 只并本身就够得上队形的两段（各自站满 MERGE_MIN_SECONDS）；一两帧的碎片不并，免得把换位过程吸进来。
    const spans = (hold: { frames: NativePoseFrameDetection[] }) =>
      hold.frames[hold.frames.length - 1].timestamp - hold.frames[0].timestamp + 1e-9 >= MERGE_MIN_SECONDS;
    if (!spans(b)) continue;
    const gap = indexOf.get(b.frames[0].timestamp)! - indexOf.get(a.frames[a.frames.length - 1].timestamp)! - 1;
    // 每秒 10 帧时两段各有几百帧，两两比太慢；各均匀挑至多 40 帧比，中位数不受影响。
    const pairs = evenly(a.frames, 40).flatMap((first) => evenly(b.frames, 40).map((second) => between(first, second)));
    // 试过再加一种「左右没挪、前后顺序没变就并」（2026-11-18）：studio-10 第 50–60 秒是同一排人从 V 字变成一字，
    // studio-08 第 86–88 秒 4 号从前排退回一排，这种只差前后的变化会被并掉，所以没有采用。
    // 两段紧挨着（中间一帧换位都没有）时放宽到 ADJACENT_FORMATION_DISTANCE：这种断点是慢慢挪出来的，
    // 不是走位。开发集上因此并上的有 studio-10 第 87–96 秒（趴地到跪起）、studio-08 第 26–34、99–114 秒
    // （同一排人原地动），对过截图都是同一个队形；studio-08 第 154–161、182–197 秒也会并，没对过截图。
    const layoutLimit = gap === 0 ? ADJACENT_FORMATION_DISTANCE : SAME_FORMATION_DISTANCE;
    if (spans(a) && gap <= maxGapFrames &&
        median(pairs.map((pair) => pair?.layout ?? Infinity)) <= layoutLimit &&
        median(pairs.map((pair) => pair?.worst ?? Infinity)) <= ONE_DANCER_DISTANCE) {
      for (let index = indexOf.get(a.frames[a.frames.length - 1].timestamp)! + 1; index <= indexOf.get(b.frames[b.frames.length - 1].timestamp)!; index += 1) {
        const entry = out.get(sorted[index].timestamp)!;
        if (entry.hold !== null) entry.hold = a.id;
        a.frames.push(sorted[index]);
      }
    } else {
      anchor = next;
    }
  }

  // —— 以下两步只补「没有进任何站定段」的帧，已经成段的站定段成员不变 ——
  let nextHold = hold + 1;
  const holdSpan = new Map<number, { first: number; last: number }>();
  for (const frame of sorted) {
    const id = out.get(frame.timestamp)!.hold;
    if (id === null) continue;
    const span = holdSpan.get(id);
    if (span) span.last = frame.timestamp;
    else holdSpan.set(id, { first: frame.timestamp, last: frame.timestamp });
  }
  const isCore = (id: number | null) => {
    const span = id === null ? undefined : holdSpan.get(id);
    return span !== undefined && span.last - span.first + 1e-9 >= MERGE_MIN_SECONDS;
  };
  const labelledCount = (frame: NativePoseFrameDetection) =>
    frame.persons.filter((person) => person.targetDancerId !== undefined).length;

  // 一路纵队：人都叠在一个身位宽里，镜头只看得见前面一两个。单独成段，哪怕只有一帧。
  if (expectedPeople !== undefined && expectedPeople >= STACK_MIN_PEOPLE) {
    const stacked = sorted.map((frame) => isStackedFrame(frame, expectedPeople));
    const runs: Array<{ start: number; end: number }> = [];
    for (let start = 0; start < sorted.length; start += 1) {
      if (!stacked[start] || (start > 0 && stacked[start - 1])) continue;
      let end = start;
      while (end + 1 < sorted.length && stacked[end + 1]) end += 1;
      // 前后几秒内整组人都还在画面里，才说明少掉的人是被挡住了，而不是还没上场或已经下场。
      const everyoneNear = (from: number, step: -1 | 1) => {
        for (let index = from + step; index >= 0 && index < sorted.length; index += step) {
          if (Math.abs(sorted[index].timestamp - sorted[from].timestamp) > STACK_CONTEXT_SECONDS) return false;
          if (labelledCount(sorted[index]) >= expectedPeople - 1) return true;
        }
        return false;
      };
      // 视频一开头（或到结尾）就是纵队、之前（之后）画面里一个人都没有时，那一侧不要求见过整组人：
      // studio-08 开场 4–12 秒四个人排成一路纵队站在中间，以前因为「之前没见过整组人」被当成了过渡。
      const emptyBefore = sorted.slice(0, start).every((frame) => labelledCount(frame) === 0);
      const emptyAfter = sorted.slice(end + 1).every((frame) => labelledCount(frame) === 0);
      if (!(emptyBefore || everyoneNear(start, -1)) || !(emptyAfter || everyoneNear(end, 1))) continue;
      runs.push({ start, end });
    }
    // 纵队里有人探出身来露个脸（studio-08 第 12–14、17–18 秒）会把一路纵队切成几截。前后两截隔得不到 2 秒、
    // 站在同一条线上（相差不到 0.6 个人高）的，连同中间探身的那几帧并成一个纵队；探身的帧正好用来认出被挡住的是谁。
    const lineOf = (run: { start: number; end: number }) => {
      const people = sorted.slice(run.start, run.end + 1).flatMap((frame) =>
        frame.persons.filter((person) => person.targetDancerId !== undefined));
      return { x: median(people.map((person) => person.footPoint.x)), height: median(people.map((person) => person.bbox.y2 - person.bbox.y1)) };
    };
    const merged: Array<{ start: number; end: number }> = [];
    for (const run of runs) {
      const last = merged[merged.length - 1];
      if (last && sorted[run.start].timestamp - sorted[last.end].timestamp <= MERGE_GAP_SECONDS + 1e-9) {
        const a = lineOf(last);
        const b = lineOf(run);
        if (Math.abs(a.x - b.x) <= ONE_DANCER_DISTANCE * Math.max(a.height, b.height)) {
          last.end = run.end;
          continue;
        }
      }
      merged.push({ ...run });
    }
    for (const run of merged) {
      for (let index = run.start; index <= run.end; index += 1) {
        const entry = out.get(sorted[index].timestamp)!;
        entry.hold = nextHold;
        entry.stack = true;
      }
      nextHold += 1;
    }
  }

  // 原地跳动的队形：位置差超过了「站定」门槛，但谁在谁的左边、谁在谁的前面一直没变，彼此的间距也没怎么变。
  // 这样的连续帧另成一段；紧挨着某个站定段、和它排法相同的，并进那个站定段（只延长时间，不参与算站位）。
  const coreFrames = new Map<number, NativePoseFrameDetection[]>();
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.stack || entry.hold === null || !isCore(entry.hold)) continue;
    coreFrames.set(entry.hold, [...(coreFrames.get(entry.hold) ?? []), frame]);
  }
  type ArrangementGroup = { id: number; frames: NativePoseFrameDetection[]; core: boolean };
  let group = null as ArrangementGroup | null;
  let pending: NativePoseFrameDetection[] = [];
  const loosePeople = expectedPeople === undefined ? LOOSE_MIN_PEOPLE
    : Math.max(LOOSE_MIN_PEOPLE, expectedPeople - maxHeldDancersFor(expectedPeople));
  const adopt = (frame: NativePoseFrameDetection, id: number) => {
    const entry = out.get(frame.timestamp)!;
    entry.hold = id;
    entry.loose = true;
  };
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.stack) {
      group = null;
      pending = [];
      continue;
    }
    if (entry.hold !== null && !entry.loose && coreFrames.has(entry.hold)) {
      const id = entry.hold;
      if (!group || group.id !== id) {
        const members: NativePoseFrameDetection[] = coreFrames.get(id) ?? [];
        const before: ArrangementGroup | null = group;
        if (before && !before.core && pending.length <= maxGapFrames &&
            before.frames.every((item) => members.every((member) => sameArrangement(item, member, tall)))) {
          [...before.frames, ...pending].forEach((item) => adopt(item, id));
          group = { id, frames: [...before.frames, ...members], core: true };
        } else {
          group = { id, frames: [...members], core: true };
        }
      }
      pending = [];
      continue;
    }
    if (labelledCount(frame) < loosePeople) {
      // 看不清几个人的帧（本来也进不了队形）不参与判断，也不打断；隔得太久就不再接。
      pending.push(frame);
      continue;
    }
    const current: ArrangementGroup | null = group;
    if (current && pending.length <= maxGapFrames && current.frames.every((member) => sameArrangement(frame, member, tall))) {
      [...pending, frame].forEach((item) => adopt(item, current.id));
      current.frames.push(frame);
    } else {
      // 接不上时另起一段。前一段还不够成队形的话，它末尾那几帧只要和这一帧排法相同，就一起带过来：
      // 免得开头一帧还没站好的画面把后面站好的一整段拆散。
      const tooShort = current && !current.core && pending.length <= maxGapFrames &&
        current.frames[current.frames.length - 1].timestamp - current.frames[0].timestamp + 1e-9 < MERGE_MIN_SECONDS;
      const carried: NativePoseFrameDetection[] = [];
      if (current && tooShort) {
        for (let index = current.frames.length - 1; index >= 0 && sameArrangement(frame, current.frames[index], tall); index -= 1) {
          carried.unshift(current.frames[index]);
        }
      }
      group = { id: nextHold, frames: [...carried, frame], core: false };
      [...carried, ...(carried.length > 0 ? pending : []), frame].forEach((item) => adopt(item, nextHold));
      nextHold += 1;
    }
    pending = [];
  }
  collapseDrift(sorted, out, smoothed, tall);
  return out;
}

/** 相邻两个站定段之间最多隔多久（秒）还算「一路慢慢挪过去」；超过就是站定、走位、再站定。 */
const DRIFT_GAP_SECONDS = 0.5;

/**
 * 整组人保持同一个队形慢慢平移（studio-10 第 155–164 秒一排人边跳边往后退），会被切成好几个一模一样的队形。
 * Winter（2026-11-18）：只保留起点和终点。做法：相邻站定段之间几乎没有空档、去掉整组平移后每个人的相对站位没变，
 * 而且每一步整组只挪了一小段（不超过 0.6 个人高），就算同一次漂移；一串漂移里有三段以上时，中间的段改成过渡，只留第一段和最后一段（两端也要是同一个队形）。
 */
function collapseDrift(
  sorted: NativePoseFrameDetection[], out: Map<number, FrameMotion>,
  smoothed: Map<NativePoseFrameDetection, Map<number, NativePosePoint>>, tall: ReferenceHeights,
): void {
  type Hold = { id: number; first: number; last: number; cx: number; cy: number; height: number; place: Map<number, { x: number; y: number }> };
  const byId = new Map<number, NativePoseFrameDetection[]>();
  for (const frame of sorted) {
    const entry = out.get(frame.timestamp)!;
    if (entry.hold === null || entry.stack) continue;
    byId.set(entry.hold, [...(byId.get(entry.hold) ?? []), frame]);
  }
  const holds: Hold[] = [];
  for (const [id, frames] of byId) {
    const first = frames[0].timestamp;
    const last = frames[frames.length - 1].timestamp;
    if (last - first + 1e-9 < MERGE_MIN_SECONDS) continue;
    // 每个人脚点（像素）取中位数，减去整组的平均位置，再除以这一段的人高：整组往后退时人和间距一起变小，除以人高后可比。
    const samples = new Map<number, NativePosePoint[]>();
    const heights: number[] = [];
    for (const frame of frames) {
      for (const person of frame.persons) {
        const dancer = person.targetDancerId;
        if (dancer === undefined) continue;
        heights.push(tall.get(frame)?.get(dancer) ?? person.bbox.y2 - person.bbox.y1);
        samples.set(dancer, [...(samples.get(dancer) ?? []), smoothed.get(frame)?.get(dancer) ?? person.footPoint]);
      }
    }
    const height = median(heights);
    if (samples.size < LOOSE_MIN_PEOPLE || !(height > 0)) continue;
    const raw = new Map([...samples].map(([dancer, list]) => [dancer, { x: median(list.map((p) => p.x)), y: median(list.map((p) => p.y)) }]));
    const cx = [...raw.values()].reduce((sum, p) => sum + p.x, 0) / raw.size;
    const cy = [...raw.values()].reduce((sum, p) => sum + p.y, 0) / raw.size;
    holds.push({ id, first, last, cx, cy, height, place: new Map([...raw].map(([dancer, p]) => [dancer, { x: (p.x - cx) / height, y: (p.y - cy) / height }])) });
  }
  holds.sort((a, b) => a.first - b.first);
  const sameShape = (a: Hold, b: Hold) => {
    const gaps = [...a.place].flatMap(([id, p]) => {
      const q = b.place.get(id);
      return q ? [Math.hypot(p.x - q.x, DEPTH_WEIGHT * (p.y - q.y))] : [];
    });
    return gaps.length >= LOOSE_MIN_PEOPLE && gaps.length === a.place.size && gaps.length === b.place.size &&
      gaps.reduce((sum, value) => sum + value, 0) / gaps.length <= SAME_FORMATION_DISTANCE && Math.max(...gaps) <= ONE_DANCER_DISTANCE;
  };
  // 每一步本身要小：整组挪动不超过「一个人换到新位置」的门槛，只是一步步累积起来才变成了另一个位置。
  // 一步就挪了一大段的，是「站定、走位、再站定」，中间那段要留着。
  const smallStep = (a: Hold, b: Hold) => {
    const height = (a.height + b.height) / 2;
    return Math.hypot((b.cx - a.cx) / height, DEPTH_WEIGHT * (b.cy - a.cy) / height) <= ONE_DANCER_DISTANCE;
  };
  let start = 0;
  while (start < holds.length) {
    let end = start;
    while (end + 1 < holds.length && holds[end + 1].first - holds[end].last <= DRIFT_GAP_SECONDS + 1e-9 && smallStep(holds[end], holds[end + 1]) &&
      sameShape(holds[end], holds[end + 1]) && sameShape(holds[start], holds[end + 1])) end += 1;
    if (end - start >= 2) {
      const middle = new Set(holds.slice(start + 1, end).map((item) => item.id));
      for (const entry of out.values()) {
        if (entry.hold !== null && middle.has(entry.hold)) {
          entry.hold = null;
          entry.loose = false;
        }
      }
    }
    start = end + 1;
  }
}

/** 一帧的动静：所属站定段、稳不稳；loose = 靠「排法没变」并进来的帧；stack = 一路纵队的帧。 */
export interface FrameMotion {
  hold: number | null;
  calmness: number;
  loose?: boolean;
  stack?: boolean;
}

/** 至少要有这么多个编号相同的人，才比较两帧的排法。 */
const LOOSE_MIN_PEOPLE = 3;

/** 两个人左右相差超过这么多（按人高）才算「谁在谁左边」是确定的；前后同理。 */
const ORDER_MARGIN = 0.15;

const DEPTH_MARGIN = 0.06;

/** 去掉整组平移之后，每个人左右位置变化的平均值上限（按人高）。 */
const LOOSE_SPREAD = 0.25;

/** 同上，单独一个人的上限。 */
const LOOSE_ONE_DANCER_SPREAD = 0.6;

/** 一路纵队：至少几个人才判；所有人框并起来不超过多少个人高宽；前后多少秒内要见过整组人。 */
const STACK_MIN_PEOPLE = 4;

const STACK_WIDTH = 0.75;

const STACK_CONTEXT_SECONDS = 3;

/** 两帧的排法是否相同：没有哪两个人明确地换了左右或换了前后，彼此间距也没有明显变化。 */
function sameArrangement(a: NativePoseFrameDetection, b: NativePoseFrameDetection, tall?: ReferenceHeights): boolean {
  const pairs = a.persons.flatMap((person) => {
    const other = person.targetDancerId === undefined ? undefined
      : b.persons.find((item) => item.targetDancerId === person.targetDancerId);
    return other ? [{ a: person, b: other }] : [];
  });
  if (pairs.length < LOOSE_MIN_PEOPLE) return false;
  const heightOf = (frame: NativePoseFrameDetection, person: NativePosePerson) =>
    tall?.get(frame)?.get(person.targetDancerId!) ?? person.bbox.y2 - person.bbox.y1;
  const heightA = median(pairs.map((pair) => heightOf(a, pair.a)));
  const heightB = median(pairs.map((pair) => heightOf(b, pair.b)));
  if (!(heightA > 0) || !(heightB > 0)) return false;
  for (let i = 0; i < pairs.length; i += 1) {
    for (let j = i + 1; j < pairs.length; j += 1) {
      const sideA = (pairs[i].a.footPoint.x - pairs[j].a.footPoint.x) / heightA;
      const sideB = (pairs[i].b.footPoint.x - pairs[j].b.footPoint.x) / heightB;
      if (Math.abs(sideA) > ORDER_MARGIN && Math.abs(sideB) > ORDER_MARGIN && sideA * sideB < 0) return false;
      const depthA = (pairs[i].a.bbox.y2 - pairs[j].a.bbox.y2) / heightA;
      const depthB = (pairs[i].b.bbox.y2 - pairs[j].b.bbox.y2) / heightB;
      if (Math.abs(depthA) > DEPTH_MARGIN && Math.abs(depthB) > DEPTH_MARGIN && depthA * depthB < 0) return false;
    }
  }
  const shifts = pairs.map((pair) => pair.a.footPoint.x / heightA - pair.b.footPoint.x / heightB);
  const mean = shifts.reduce((sum, value) => sum + value, 0) / shifts.length;
  const spread = shifts.map((value) => Math.abs(value - mean));
  // 平均值之外，每个人也各自看：一个人离开整组走远了，平均摊下来可能还在范围内。
  return spread.reduce((sum, value) => sum + value, 0) / spread.length <= LOOSE_SPREAD &&
    Math.max(...spread) <= LOOSE_ONE_DANCER_SPREAD;
}

/** 这一帧是不是一路纵队：有人没被看见，看得见的人框（含没编号的）全挤在一个身位宽里。 */
function isStackedFrame(frame: NativePoseFrameDetection, expectedPeople: number): boolean {
  const persons = frame.persons.filter((person) => person.targetDancerId !== undefined);
  if (persons.length === 0 || persons.length >= expectedPeople) return false;
  const boxes = [
    ...persons.map((person) => person.bbox),
    ...(frame.detectionCandidates ?? []).flatMap((candidate) =>
      candidate.bbox && candidate.confidence >= IDENTITY_MIN_DETECTION_SCORE ? [candidate.bbox] : []),
  ];
  const height = median(persons.map((person) => person.bbox.y2 - person.bbox.y1));
  if (!(height > 0)) return false;
  const width = Math.max(...boxes.map((box) => box.x2)) - Math.min(...boxes.map((box) => box.x1));
  return width <= STACK_WIDTH * height;
}

/** 两个站定段之间最多隔几秒的抽样帧还可以并成一段（每秒 1 帧时是 2 帧，每秒 10 帧时是 20 帧）。 */
const MERGE_GAP_SECONDS = 2;

const MERGE_MIN_SECONDS = 1.5;
