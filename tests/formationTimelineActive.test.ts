import assert from "node:assert/strict";
import test from "node:test";

import {
  MIN_DANCER_MOVE_SECONDS, buildFormationTimeline, dancerMoveWindow,
  easeInOut, easedSpanProgress, legendTrackKinds, neighbourBlock, phaseTotals, snapTimeToBlock, stageAtTime,
  timelineSegments,
} from "../src/cv/formationTimeline";
import { routesFrom } from "../src/cv/nextStep";
import { describeEditHere, describeMoment, describePlayheadAway } from "../src/text/stageMomentText";
import {
  MIN_PAUSE_SECONDS, samplePath, transitionActiveSpans, transitionKey,
  type TrajectoryMap, type TrajectoryPath, type TrajectoryPoint,
} from "../src/cv/realTrajectories";
import { ROUTE_COLOR_PALETTE, routeColorFor, routeColorKey, routeColorPicker } from "../src/utils/dancerAppearance";
import type { Formation } from "../src/types/formation";

/**
 * 2026-12-14 主人拍板「走位线只画真正走动的那几秒、另给一个看整段的开关」：
 * 两个队形之间只在全组走动区间里换位，之前「未换位」（pre）、之后「已到位」（arrived）。「看整段的开关」（「完整路线」）只多画线，见文末。
 * 轨迹在这里手搭（不经过 buildTrajectories），全组走动区间用 realTrajectories.transitionActiveSpans 现算，
 * 后端调参数时这些测试不跟着变。
 */

type XY = [number, number];
const formation = (id: string, time: number, positions: XY[]): Formation => ({
  formationId: id, name: `队形 ${id}`, videoTime: time, isAIGenerated: true, isManuallyEdited: false,
  dancers: positions.map(([x, y], index) => ({ id: index + 1, name: String(index + 1), x, y })),
});

// 1 号 4–6 秒沿弧线从左走到右；2 号原地不动；3 号模板站位挪了 10 格但没有走动段；4 号 7.0–7.3 秒只走了 0.3 秒。
const A = formation("A", 1, [[20, 50], [50, 80], [30, 20], [60, 60]]);
const B = formation("B", 11, [[80, 50], [50, 80], [40, 20], [70, 60]]);
const C = formation("C", 20, [[50, 50], [50, 80], [40, 20], [70, 60]]);
const holds = [
  { linkedFormationId: "A", startTime: 0, endTime: 2 },
  { linkedFormationId: "B", startTime: 10, endTime: 12 },
  { linkedFormationId: "C", startTime: 18, endTime: 22 },
];
const timeline = buildFormationTimeline([A, B, C], holds);

const arc = (t: number): { x: number; y: number } => {
  const k = Math.max(0, Math.min(1, (t - 4) / 2));
  return { x: 20 + 60 * k, y: 50 + 20 * Math.sin(Math.PI * k) };
};
function sampled(t0: number, t1: number, at: (t: number) => { x: number; y: number }): TrajectoryPoint[] {
  const points: TrajectoryPoint[] = [];
  for (let i = 0; t0 + i * 0.1 <= t1 + 1e-9; i += 1) {
    const t = Math.round((t0 + i * 0.1) * 1000) / 1000;
    points.push({ t, ...at(t), kind: "seen" });
  }
  return points;
}
const stay = (x: number, y: number) => () => ({ x, y });
const lerp = (from: XY, to: XY) => (t: number) => {
  const k = Math.max(0, Math.min(1, (t - 2) / 8));
  return { x: from[0] + (to[0] - from[0]) * k, y: from[1] + (to[1] - from[1]) * k };
};

const walker: TrajectoryPath = {
  points: sampled(2, 10, arc), start: { x: 20, y: 50 }, end: { x: 80, y: 50 },
  moves: [{ start: 4, end: 6 }], leaveAt: 4, arriveAt: 6, activePoints: sampled(4, 6, arc),
};
const stander: TrajectoryPath = { points: sampled(2, 10, stay(50, 80)), start: { x: 50, y: 80 }, end: { x: 50, y: 80 } };
const drifter: TrajectoryPath = { points: sampled(2, 10, lerp([30, 20], [40, 20])), start: { x: 30, y: 20 }, end: { x: 40, y: 20 } };
const sprinter: TrajectoryPath = {
  points: sampled(2, 10, (t) => (t < 7 ? { x: 60, y: 60 } : t > 7.3 ? { x: 70, y: 60 } : { x: 60 + (t - 7) / 0.3 * 10, y: 60 })),
  start: { x: 60, y: 60 }, end: { x: 70, y: 60 },
  moves: [{ start: 7, end: 7.3 }], leaveAt: 7, arriveAt: 7.3,
  // 只有首尾两点的直线 activePoints（后端返工 1 说过有这种情况）。
  activePoints: [{ t: 7, x: 60, y: 60, kind: "filled" }, { t: 7.3, x: 70, y: 60, kind: "filled" }],
};
const pathsAB = new Map<number, TrajectoryPath>([[1, walker], [2, stander], [3, drifter], [4, sprinter]]);
const trajectories: TrajectoryMap = new Map([[transitionKey("A", "B"), pathsAB]]);
const spans = transitionActiveSpans(pathsAB, 2, 10);
const W = { start: spans[0].start, end: spans[spans.length - 1].end };
const near = (p: { x: number; y: number }, x: number, y: number, tol = 1e-6) => Math.hypot(p.x - x, p.y - y) <= tol;
const dancer = (moment: ReturnType<typeof stageAtTime>, id: number) => moment.dancers.find((d) => d.id === id)!;

test("走动时段：这组数据里有两段走动，中间夹着原地停顿（前提检查）", () => {
  assert.equal(spans.length, 2, JSON.stringify(spans));
  assert.ok(W.start > 2 && W.start <= 4 && W.end >= 7.3 && W.end < 10, JSON.stringify(W));
});

test("默认模式：走动区间之前是「未换位」，区间里是「换位中」，之后是「已到位」，block 跟着走", () => {
  const pre = stageAtTime(timeline, W.start - 0.5, trajectories);
  assert.equal(pre.phase, "pre");
  assert.equal(pre.block?.formationId, "A");
  assert.equal(pre.next?.formationId, "B");
  assert.deepEqual(pre.moves, [], "pre 阶段不画线");
  assert.deepEqual(pre.dancers.map((d) => [d.x, d.y]), A.dancers.map((d) => [d.x, d.y]), "停在上一个队形");
  assert.equal(describeMoment(pre), "队形 A（未换位）");

  const moving = stageAtTime(timeline, 5, trajectories);
  assert.equal(moving.phase, "move");
  assert.equal(moving.block?.formationId, "A");
  assert.equal(moving.next?.formationId, "B");
  assert.equal(describeMoment(moving), "换位中：队形 A → 队形 B");
  // 盲审第十轮 3.9：换位途中去改队形，写明改的是走到的那一个。
  assert.deepEqual(describeEditHere(moving), { text: "改「队形 B」", label: "改队形 2 · 队形 B" });
  assert.deepEqual(describeEditHere(pre), { text: "改这个队形", label: "改这个队形" });

  const arrived = stageAtTime(timeline, W.end + 0.5, trajectories);
  assert.equal(arrived.phase, "arrived");
  assert.equal(arrived.block?.formationId, "B", "已到位时 block 是后一个队形");
  assert.equal(arrived.next, null);
  assert.deepEqual(arrived.moves, [], "arrived 阶段不画线");
  assert.deepEqual(arrived.dancers.map((d) => [d.x, d.y]), B.dancers.map((d) => [d.x, d.y]));
  assert.equal(describeMoment(arrived), "队形 B（已到位）");
  // 站定段照旧。
  assert.equal(stageAtTime(timeline, 11, trajectories).phase, "hold");
});

test("每人按自己的走动区间沿 activePoints 走：之前停在起点、之后停在终点，区间里按时间插值；画线画自己的整段", () => {
  // W 开始、1 号还没出发。
  const early = stageAtTime(timeline, Math.min(3.95, (W.start + 4) / 2), trajectories);
  assert.equal(early.phase, "move");
  assert.ok(near(dancer(early, 1), 20, 50), JSON.stringify(dancer(early, 1)));
  // 1 号走动中：位置就是 activePoints 在这一刻的点（弧线最高处）。
  const mid = stageAtTime(timeline, 5, trajectories);
  const expected = samplePath({ points: walker.activePoints!, start: walker.start, end: walker.end }, 5);
  // 接到站位时中间点按 0.01 取整。
  assert.ok(near(dancer(mid, 1), expected.x, expected.y, 0.02), JSON.stringify(dancer(mid, 1)));
  assert.ok(Math.abs(dancer(mid, 1).y - 70) < 0.5, "在弧线上，不是直线");
  const line = mid.moves.find((move) => move.id === 1)!;
  assert.equal(line.path!.length, walker.activePoints!.length, "画的是他自己那段路线，从头到尾");
  assert.deepEqual([line.path![0].t, line.path![line.path!.length - 1].t], [4, 6]);
  // 两次走动之间的停顿：还在换位中，1 号已到终点，4 号还在起点。
  const pause = stageAtTime(timeline, (spans[0].end + spans[1].start) / 2, trajectories);
  assert.equal(pause.phase, "move");
  assert.ok(near(dancer(pause, 1), 80, 50));
  // 原地不动的 2 号不画线。
  assert.equal(mid.moves.some((move) => move.id === 2), false);
  // 同一时刻再算一次，画线用的是同一份（缓存，播放中不重算）。
  assert.equal(stageAtTime(timeline, 5.1, trajectories).moves.find((move) => move.id === 1)!.path, line.path);
});

test("走动区间不足 1 秒的人以中点为中心扩到 1 秒，扩完落在一段走动时段里（不扩进「原地」）", () => {
  assert.equal(MIN_DANCER_MOVE_SECONDS, 1);
  assert.deepEqual(dancerMoveWindow({ start: 5, end: 5.4 }, { start: 0, end: 10 }), { start: 4.7, end: 5.7 });
  assert.deepEqual(dancerMoveWindow({ start: 0.1, end: 0.3 }, { start: 0, end: 10 }), { start: 0, end: 1 }, "贴着开头就往后扩");
  assert.deepEqual(dancerMoveWindow({ start: 9.8, end: 10 }, { start: 0, end: 10 }), { start: 9, end: 10 }, "贴着结尾就往前扩");
  assert.deepEqual(dancerMoveWindow({ start: 5, end: 5.2 }, { start: 4.9, end: 5.5 }), { start: 4.9, end: 5.5 }, "所在时段更短：就是整段");
  assert.deepEqual(dancerMoveWindow({ start: 2, end: 4 }, { start: 0, end: 10 }), { start: 2, end: 4 }, "够长的不动");
  // 4 号：0.3 秒冲 10 格，扩到 1 秒。审查第 2 轮 A4：全组走动时段把这一秒包进去（realTrajectories.transitionActiveSpans），
  // 所以按全组走动区间扩，扩完也一定落在一段走动时段里（收尾 F3：原来另按 spansAround 夹一层，和这一条重复，已删）。
  const mine = dancerMoveWindow({ start: 7, end: 7.3 }, W);
  assert.ok(Math.abs(mine.end - mine.start - 1) < 1e-9, JSON.stringify(mine));
  assert.ok(spans.some((span) => span.start <= mine.start + 1e-9 && span.end >= mine.end - 1e-9), `${JSON.stringify(mine)} in ${JSON.stringify(spans)}`);
  assert.ok(near(dancer(stageAtTime(timeline, mine.start, trajectories), 4), 60, 60));
  const half = stageAtTime(timeline, (mine.start + mine.end) / 2, trajectories);
  assert.ok(near(dancer(half, 4), 65, 60, 1e-6), JSON.stringify(dancer(half, 4)));
  // 前面那段「原地」（两段走动之间的停顿）里 4 号一动不动。
  for (let t = spans[0].end + 0.01; t < spans[1].start; t += 0.05) assert.ok(near(dancer(stageAtTime(timeline, t, trajectories), 4), 60, 60, 1e-9), `pause t=${t}`);
  // 任意 0.4 秒内不会冲过 25 格（扩之前是 0.3 秒 10 格；这里查扩之后的速度）：1 秒走 10 格，0.4 秒最多 4 格。
  let fastest = 0;
  for (let t = W.start; t + 0.4 <= W.end; t += 0.05) {
    const a = dancer(stageAtTime(timeline, t, trajectories), 4);
    const b = dancer(stageAtTime(timeline, t + 0.4, trajectories), 4);
    fastest = Math.max(fastest, Math.hypot(b.x - a.x, b.y - a.y));
  }
  assert.ok(fastest <= 10 * 0.4 + 1e-6, `fastest ${fastest}`);
});

test("没有 activePoints 的人：站位不同就只在走动的几段里直线挪过去，每段各自缓入缓出，停顿时不动（停的位置按几段的总时长分）；相同就不动", () => {
  // 审查第 1 轮建议 1：原来在整个全组走动区间里慢慢滑，穿过时间条上的「原地」也在动。
  // 审查第 2 轮 A5：原来缓动套在累计进度上，每段走动结束时从最快的速度一下子停住、下一段一下子以最快的速度起步。
  const at = (t: number) => dancer(stageAtTime(timeline, t, trajectories), 3);
  const total = spans.reduce((sum, span) => sum + span.end - span.start, 0);
  // 第一段走完时的位置和以前一样：easeInOut(第一段时长 ÷ 总时长)。
  const share = easeInOut((spans[0].end - spans[0].start) / total);
  assert.ok(near(at(W.start), 30, 20));
  const inFirst = (spans[0].start + spans[0].end) / 2;
  assert.ok(near(at(inFirst), 30 + 10 * share * easeInOut(0.5), 20, 1e-6), JSON.stringify(at(inFirst)));
  // 两段走动之间的停顿：停在第一段走完的地方，一动不动。
  const done = 30 + 10 * share;
  for (const k of [0.1, 0.5, 0.9]) {
    const t = spans[0].end + k * (spans[1].start - spans[0].end);
    assert.ok(near(at(t), done, 20, 1e-6), `pause t=${t}: ${JSON.stringify(at(t))}`);
  }
  const inSecond = (spans[1].start + spans[1].end) / 2;
  assert.ok(near(at(inSecond), 30 + 10 * (share + (1 - share) * easeInOut(0.5)), 20, 1e-6), JSON.stringify(at(inSecond)));
  assert.ok(near(at(W.end), 40, 20, 1e-6));
  // 每段首尾都慢下来：第一段结尾前、第二段开头后 0.02 秒只挪不到 0.01 格（原来接近最快速度，约 0.08 格）。
  assert.ok(Math.abs(at(spans[0].end).x - at(spans[0].end - 0.02).x) < 0.01, `end of first ${at(spans[0].end - 0.02).x}`);
  assert.ok(Math.abs(at(spans[1].start + 0.02).x - at(spans[1].start).x) < 0.01, `start of second ${at(spans[1].start + 0.02).x}`);
  const middle = (spans[0].end + spans[1].start) / 2;
  assert.equal(stageAtTime(timeline, middle, trajectories).phase, "move", "停顿时仍是换位中：人还在两个队形之间");
  const straight = stageAtTime(timeline, middle, trajectories).moves.find((move) => move.id === 3)!;
  assert.equal(straight.path, undefined, "画直线");
  assert.ok(near(dancer(stageAtTime(timeline, middle, trajectories), 2), 50, 80), "原地的人不动");
});

test("审查 2-A5 / 收尾 F2 easedSpanProgress：每段各自缓入缓出、停顿时停的位置和以前一样；段与段之间的停顿一律不动（短停顿在时段里就并掉了）", () => {
  // 两段 1 秒、中间停 1 秒：段首段尾速度都是 0；停顿时停在 easeInOut(1/2)（以前也停在这里）。
  const far = [{ start: 0, end: 1 }, { start: 2, end: 3 }];
  assert.equal(easedSpanProgress(far, 0), 0);
  assert.ok(Math.abs(easedSpanProgress(far, 1.5) - easeInOut(0.5)) < 1e-12);
  assert.ok(Math.abs(easedSpanProgress(far, 0.5) - easeInOut(0.5) * easeInOut(0.5)) < 1e-12);
  assert.ok(easedSpanProgress(far, 1) - easedSpanProgress(far, 0.99) < 1e-3, "第一段结尾减速到 0");
  assert.ok(easedSpanProgress(far, 2.01) - easedSpanProgress(far, 2) < 1e-3, "第二段开头从 0 起步");
  assert.equal(easedSpanProgress(far, 3), 1);
  // 收尾 F2：缓动不再自己把 0.15 秒的停顿和前后两段合成一段（第 2 轮 A5 那样做，时间条却标着「原地」）——给它的时段里停顿就是停顿。
  // 不到 0.3 秒的停顿由 transitionActiveSpans 并掉，缓动和时间条用同一套时段（见下一条）。
  const near2 = [{ start: 0, end: 1 }, { start: 1.15, end: 2.15 }];
  for (const t of [1, 1.05, 1.1, 1.15]) assert.ok(Math.abs(easedSpanProgress(near2, t) - easeInOut(0.5)) < 1e-12, `t=${t}`);
  // 三段：真停时的位置和以前一样（按三段总时长的累计进度缓动）。
  const three = [{ start: 0, end: 1 }, { start: 1.5, end: 2.3 }, { start: 3, end: 4 }];
  assert.ok(Math.abs(easedSpanProgress(three, 2.6) - easeInOut(1.8 / 2.8)) < 1e-12);
  assert.equal(easedSpanProgress([], 1), 1);
});

test("收尾 F2：两人的走动前后只隔 0.2 秒——时间条上是一段换位、没有极短的「原地」；画直线的人在这段里一路走，「原地」里谁都不动", () => {
  assert.equal(MIN_PAUSE_SECONDS, 0.3);
  // 1 号 3.0–4.0 走、4 号 4.6–5.6 走（各留 0.2 秒后中间只隔 0.2 秒）；3 号没有 activePoints，站位挪 10 格。
  const at01 = (a: number, b: number, t: number) => Math.max(0, Math.min(1, (t - a) / (b - a)));
  const route = (x0: number, y0: number, x1: number, y1: number, a: number, b: number): TrajectoryPath => ({
    points: sampled(2, 10, (t) => ({ x: x0 + (x1 - x0) * at01(a, b, t), y: y0 + (y1 - y0) * at01(a, b, t) })),
    start: { x: x0, y: y0 }, end: { x: x1, y: y1 }, moves: [{ start: a, end: b }], leaveAt: a, arriveAt: b,
    activePoints: sampled(a, b, (t) => ({ x: x0 + (x1 - x0) * at01(a, b, t), y: y0 + (y1 - y0) * at01(a, b, t) })),
  });
  const paths = new Map<number, TrajectoryPath>([[1, route(20, 50, 80, 50, 3, 4)], [2, stander], [3, drifter], [4, route(60, 60, 70, 60, 4.6, 5.6)]]);
  const close: TrajectoryMap = new Map([[transitionKey("A", "B"), paths]]);
  assert.deepEqual(transitionActiveSpans(paths, 2, 10), [{ start: 2.8, end: 5.8 }], "0.2 秒的缝并掉");
  const inTransition = timelineSegments(timeline, 30, close).filter((s) => s.start >= 2 - 1e-9 && s.end <= 10 + 1e-9);
  assert.deepEqual(inTransition.map((s) => [s.kind, s.start, s.end]), [["still", 2, 2.8], ["move", 2.8, 5.8], ["still", 5.8, 10]]);
  // 「原地」里谁都不动（原来 4.2–4.4 那 0.2 秒标着原地，3 号却在挪）。
  for (const segment of inTransition.filter((s) => s.kind === "still")) {
    const head = stageAtTime(timeline, segment.start + 1e-4, close);
    for (let t = segment.start + 0.01; t < segment.end - 1e-4; t += 0.01) {
      for (const d of stageAtTime(timeline, t, close).dancers) {
        const h = head.dancers.find((x) => x.id === d.id)!;
        assert.ok(Math.hypot(d.x - h.x, d.y - h.y) < 1e-9, `${d.id} 号在原地 ${segment.start}–${segment.end} 里 t=${t.toFixed(2)} 挪了`);
      }
    }
  }
  // 3 号在 4.2–4.4 里照常往前走（是换位，不是原地）。
  const three = (t: number) => dancer(stageAtTime(timeline, t, close), 3).x;
  assert.ok(three(4.4) - three(4.2) > 0.1, `${three(4.2)} → ${three(4.4)}`);
});

test("全组都没有走动段：和没有轨迹时完全一样（空档 + 最后 3 秒直线）", () => {
  const still: TrajectoryMap = new Map([[transitionKey("A", "B"), new Map<number, TrajectoryPath>([[2, stander], [3, drifter]])]]);
  for (const t of [3, 6, 8, 9.5]) assert.deepEqual(stageAtTime(timeline, t, still), stageAtTime(timeline, t), `t=${t}`);
  assert.deepEqual(timelineSegments(timeline, 30, still), timelineSegments(timeline, 30));
  assert.equal(stageAtTime(timeline, 3, still).phase, "gap");
});

// 盲审第十轮 3.10、3.11：以前「完整路线」另有一个时钟，整段都算换位：同一刻开和关，人站在两个地方，虚线变成实线；站定时又一条线也没有。
// 现在它只把下一段的线提前画出来，画的就是一会儿真换位时的那几条，时刻、位置、看准还是估的都不由它定。
test("完整路线：给的是到下一个队形、要走的人各自那条线，和真换位时画的一模一样；最后一个队形没有下一段", () => {
  const ahead = routesFrom(timeline, "A", trajectories)!;
  assert.equal(ahead.formationId, "A");
  assert.deepEqual(ahead.moves, stageAtTime(timeline, 5, trajectories).moves);
  assert.deepEqual(ahead.moves.map((move) => move.id), [1, 3, 4], "原地不动的 2 号没有线");
  assert.deepEqual(ahead.moves.map((move) => move.path?.[0].kind), ["seen", undefined, "filled"], "看准的、没有路线的、估的各是各的");
  // 没有轨迹的过渡：直线，也和真换位时一样。
  assert.deepEqual(routesFrom(timeline, "B", trajectories)!.moves, stageAtTime(timeline, 17, trajectories).moves);
  assert.equal(routesFrom(timeline, "C", trajectories), null);
  assert.equal(routesFrom(timeline, "不在里面的", trajectories), null);
});

test("完整路线：两个队形首尾相接、中间没有换位的时间，照样画出谁去哪", () => {
  const touching = buildFormationTimeline([ownRange(A, 0, 6), ownRange({ ...B, videoTime: 8 }, 6, 12)], undefined);
  const moves = routesFrom(touching, "A")!.moves;
  assert.deepEqual(moves.map((move) => [move.id, move.from.x, move.to.x]), [[1, 20, 80], [3, 30, 40], [4, 60, 70]]);
});

// 第十轮复查 2.2：下一个队形别人都不挪、只有 5 号上场时，牌子写「下一个队形没人动」，图上也没有他。
test("完整路线：下一个队形才上场的人，给出他站到哪；人和站位都不变才算没人动", () => {
  const [stand, more] = [[[20, 50], [50, 80]], [[20, 50], [50, 80], [80, 30]]] as XY[][];
  const to = (next: XY[], change: (item: Formation) => Formation = (item) => item, from: XY[] = stand) =>
    routesFrom(buildFormationTimeline([formation("A", 1, from), change(formation("B", 11, next))], holds), "A")!;
  assert.deepEqual(to(more), { formationId: "A", moves: [], enters: [{ id: 3, to: { x: 80, y: 30 } }] });
  assert.deepEqual(to(stand), { formationId: "A", moves: [], still: true });
  assert.deepEqual(to(stand, undefined, more), { formationId: "A", moves: [] }, "有人下场：不是没人动");
  // 有没认出来的人时，多出来的编号可能就是他：不说谁上场，也不说没人动。
  const unknown = (item: Formation): Formation => ({ ...item, dancers: item.dancers.map((dancer) => (dancer.id === 2 ? { ...dancer, unidentified: true } : dancer)) });
  assert.deepEqual(to(stand, unknown), { formationId: "A", moves: [] });
  const unsure = routesFrom(buildFormationTimeline([unknown(formation("A", 1, stand)), formation("B", 11, more)], holds), "A")!;
  assert.deepEqual(unsure, { formationId: "A", moves: [] });
});

test("时间条：默认只把走动时段画成换位，其余是「原地」；已到位那段归后一个队形", () => {
  const segments = timelineSegments(timeline, 30, trajectories).filter((s) => s.end <= 10 + 1e-9);
  assert.deepEqual(segments.map((s) => [s.kind, s.start, s.end]), [
    ["hold", 0, 2],
    ["still", 2, spans[0].start], ["move", spans[0].start, spans[0].end],
    ["still", spans[0].end, spans[1].start], ["move", spans[1].start, spans[1].end],
    ["still", spans[1].end, 10],
  ]);
  assert.equal(segments[1].block?.formationId, "A");
  assert.equal(segments[1].next?.formationId, "B");
  assert.equal(segments[5].block?.formationId, "B", "已到位：后一个队形");
  assert.equal(segments[5].next, null);
  // B → C 没有轨迹：照旧空档 + 最后 3 秒。
  assert.deepEqual(timelineSegments(timeline, 30, trajectories).filter((s) => s.start >= 12 && s.end <= 18).map((s) => s.kind), ["gap", "move"]);
  const totals = phaseTotals(timeline, 30, trajectories);
  assert.ok(Math.abs(totals.still + totals.move + totals.gap - (8 + 6)) < 1e-9);
  assert.equal(totals.gap, 3);
});

test("上一个 / 下一个、复核页提醒：未换位按出发的队形算，已到位按后一个队形算", () => {
  const pre = stageAtTime(timeline, W.start - 0.5, trajectories);
  assert.equal(neighbourBlock(timeline, pre, 1)?.formationId, "B");
  assert.equal(neighbourBlock(timeline, pre, -1)?.formationId, "A");
  const arrived = stageAtTime(timeline, W.end + 0.5, trajectories);
  assert.equal(neighbourBlock(timeline, arrived, 1)?.formationId, "C");
  assert.equal(neighbourBlock(timeline, arrived, -1)?.formationId, "A");
  assert.equal(describePlayheadAway(pre), "视频此刻还没开始换位，下面仍是队形 1");
  assert.equal(describePlayheadAway(arrived), "视频此刻已经换到队形 2，还没站定");
});

test("点时间条：点在换位线上就停在那里，不吸到旁边的队形块", () => {
  const segments = timelineSegments(timeline, 30, trajectories);
  const onMove = spans[0].start + 0.05;
  // 不给时段时（旧行为）离队形块 tolerance 以内会吸过去。
  assert.equal(snapTimeToBlock(timeline, onMove, 5), timeline[0].time);
  assert.equal(snapTimeToBlock(timeline, onMove, 5, segments), onMove);
  // 还没开始走的原地照旧吸附。
  assert.equal(snapTimeToBlock(timeline, 2.2, 5, segments), timeline[0].time);
  // 两段走动之间的原地（过渡内部）：也停在那里（审查第 1 轮建议 1）。
  const pause = (spans[0].end + spans[1].start) / 2;
  assert.equal(snapTimeToBlock(timeline, pause, 6, segments), pause);
  assert.notEqual(snapTimeToBlock(timeline, pause, 6), pause, "不给时段时（旧行为）吸到队形块");
  // 已经到位的原地（最后一段走动之后、下一个队形站定之前）照旧吸到后一个队形（审查第 2 轮 A8）。
  const arrived = (spans[spans.length - 1].end + 10) / 2;
  assert.equal(segments.find((s) => arrived >= s.start && arrived <= s.end)?.kind, "still", "前提：这一刻在已到位的原地上");
  assert.equal(snapTimeToBlock(timeline, arrived, 5, segments), timeline[1].time);
});

test("审查 2-A6 图例：「原地」「空档」按时间条同一套时段列", () => {
  // A → B 有轨迹（原地 + 换位），B → C 没有轨迹（空档 + 最后 3 秒）。
  assert.deepEqual(legendTrackKinds(timeline, { realPaths: true, trajectories }), { still: true, gap: true });
  // 每段过渡都有轨迹时没有空档，也不列。
  const ab = buildFormationTimeline([A, B], holds.slice(0, 2));
  assert.deepEqual(legendTrackKinds(ab, { realPaths: true, trajectories }), { still: true, gap: false });
  // 不用真实轨迹（直线走位、手工项目）：照旧列空档、不列原地。
  assert.deepEqual(legendTrackKinds(timeline, { realPaths: false, trajectories }), { still: false, gap: true });
});

test("走位颜色：设了颜色用设的；没设的按编号从 8 色里循环取，跳过这支舞里手动选用的颜色", () => {
  assert.deepEqual([...ROUTE_COLOR_PALETTE], ["#4C8DFF", "#22C3D6", "#FF6FB1", "#F2C94C", "#A77BFF", "#4CD07D", "#FF9F43", "#FF6B6B"]);
  const plain = routeColorPicker([{}, {}]);
  assert.equal(plain({ id: 1 }), "#4C8DFF");
  assert.equal(plain({ id: 2 }), "#22C3D6");
  assert.equal(plain({ id: 8 }), "#FF6B6B");
  assert.equal(plain({ id: 9 }), "#4C8DFF", "第 9 个人从头循环");
  // 5 号手动选了青色（大小写不同算同一个 hex）：5 号用自己的；其余没设颜色的人不再分到青色。
  const all = [{ id: 1 }, { id: 2 }, { id: 5, color: "#22c3d6" }];
  assert.equal(routeColorFor({ id: 5, color: "#22c3d6" }, all), "#22C3D6");
  assert.equal(routeColorFor({ id: 1 }, all), "#4C8DFF");
  assert.equal(routeColorFor({ id: 2 }, all), "#FF6FB1", "跳过青色");
  assert.equal(routeColorFor({ id: 8 }, all), "#4C8DFF", "7 色循环");
  // 8 色都被手动用掉：不再跳过，照常按编号取。
  const taken = ROUTE_COLOR_PALETTE.map((color, index) => ({ id: index + 1, color }));
  assert.equal(routeColorFor({ id: 10 }, taken), "#22C3D6");
  // 无效颜色不算手动选用。
  assert.equal(routeColorFor({ id: 2 }, [{ color: "blue" }]), "#22C3D6");
  // 缓存键（审查第 1 轮建议 6）：只看手动选用的颜色，去重、大小写和顺序无关；台上换了一批没设颜色的人不变。
  assert.equal(routeColorKey([{ color: "#22c3d6" }, {}, { color: "#FF6FB1" }, { color: "#22C3D6" }, { color: "blue" }]), "#22C3D6,#FF6FB1");
  assert.equal(routeColorKey([{ color: "#ff6fb1" }, { color: "#22c3d6" }]), "#22C3D6,#FF6FB1");
  assert.equal(routeColorKey([{}, {}]), routeColorKey([{}]));
});

// 盲审第七轮 2.1 / 2.11：删掉一个队形，量到的走位还是先走到被删的位置站几秒，再走去下一个；开「直线走位」又站到最后 3 秒才走，
// 中间标成「没有识别到站定的队形」。删掉就是不要这一次：从上一个队形直接走到下一个，空出来的时间都用来走。
test("前后两个队形之间有一个被删掉了：不按量到的路线走，从上一个队形的结束一直走到下一个的开始", () => {
  const deleted = buildFormationTimeline([A, B, C], holds, null, [{ start: 4.5, end: 6 }]);
  assert.deepEqual(deleted.map((block) => block.afterDeleted === true), [false, true, false], "只有跨过被删那一段的过渡受影响");
  const segments = timelineSegments(deleted, 24, trajectories).filter((item) => item.start >= 2 && item.end <= 10);
  assert.deepEqual(segments.map((item) => [item.kind, item.start, item.end]), [["move", 2, 10]]);
  const middle = stageAtTime(deleted, 6, trajectories);
  assert.equal(middle.phase, "move");
  assert.ok(near(dancer(middle, 1), 50, 50), `走直线，不走弧线 ${JSON.stringify(dancer(middle, 1))}`);
  assert.equal(middle.moves.find((move) => move.id === 1)?.path, undefined, "也不画量到的路线");
  assert.equal(routesFrom(deleted, "A", trajectories)!.moves.find((move) => move.id === 1)?.path, undefined, "「完整路线」也不画");
  assert.deepEqual(legendTrackKinds(deleted.slice(0, 2), { realPaths: true, trajectories }), { still: false, gap: false });
  // 不看真实轨迹（直线走位）时一样，不再有「没有识别到站定的队形」。
  assert.match(describeMoment(stageAtTime(deleted, 3)), /^换位中：/);
  // 被删的那一段已经有别的队形顶上、不在空档里了：照旧按量到的走。
  assert.equal(buildFormationTimeline([A, B, C], holds, null, [{ start: 10.5, end: 11.5 }])[1].afterDeleted, undefined);
});

// 盲审第七轮 2.2：把三角形的结束从 0:40.4 提前到 0:37，人照样站到 0:40 才走，标题写「队形 6（未换位）」；
// 推迟结束时，人先一下跳到路线的半路上，再赶去下一个。改了结束，就是让大家从那一刻开始走。
function ownRange(formation: Formation, startTime: number, endTime: number): Formation { return { ...formation, startTime, endTime }; }
const between = (blocks: typeof timeline) => timelineSegments(blocks, 24, trajectories)
  .filter((item) => item.start >= blocks[0].end - 1e-9 && item.end <= blocks[1].start + 1e-9).map((item) => ({ ...item, start: +item.start.toFixed(3), end: +item.end.toFixed(3) }));
const spot = (moment: ReturnType<typeof stageAtTime>, id: number) => [dancer(moment, id).x, dancer(moment, id).y] as const;

test("提前结束一个队形：大家从那一刻开始走，路线不变，走到原来到位的时刻", () => {
  const early = buildFormationTimeline([{ ...ownRange(A, 0, 1.2) }, B, C], holds);
  assert.equal(early[0].endMoved, true);
  const parts = between(early);
  assert.deepEqual(parts.map((part) => part.kind), ["move", "still", "move", "still"], "没有「未换位」那一段了");
  assert.equal(parts[0].start, 1.2);
  assert.ok(Math.abs(parts[2].end - W.end) < 1e-3, "到位的时刻还是量到的那一刻");
  // 走到一半时在同一条弧线上，不是直线。
  const top = 1.2 + (5 - W.start) / (W.end - W.start) * (W.end - 1.2);
  assert.ok(near(dancer(stageAtTime(early, top, trajectories), 1), 50, 70, 0.6), JSON.stringify(spot(stageAtTime(early, top, trajectories), 1)));
  // 「完整路线」提前画的还是同一条弧线。
  assert.deepEqual(routesFrom(early, "A", trajectories)!.moves, stageAtTime(early, top, trajectories).moves);
});

test("推迟结束一个队形：从新的结束时刻由原位出发，不会先跳到半路上；放得下就保住原来的走位用时", () => {
  const length = W.end - W.start;
  const late = buildFormationTimeline([ownRange(A, 0, 5), B, C], holds);
  const parts = between(late);
  assert.equal(parts[0].kind, "move");
  assert.equal(parts[0].start, 5);
  const arrive = parts.filter((part) => part.kind === "move").pop()!.end;
  assert.ok(Math.abs(arrive - Math.min(10, 5 + length)) < 1e-3, `${arrive}`);
  assert.ok(near(dancer(stageAtTime(late, 5.01, trajectories), 1), 20, 50, 1), "刚结束时还在原位");
  let last = stageAtTime(late, 5, trajectories);
  for (let t = 5.1; t < 10; t += 0.1) {
    const now = stageAtTime(late, t, trajectories);
    const step = Math.hypot(dancer(now, 1).x - dancer(last, 1).x, dancer(now, 1).y - dancer(last, 1).y);
    assert.ok(step < 12, `${t.toFixed(1)}：一步 ${step.toFixed(1)}`);
    last = now;
  }
});

test("把下一个队形的开始改早：大家在那一刻到位；只差显示上看不出的一点时照旧按量到的走", () => {
  const sooner = buildFormationTimeline([A, ownRange({ ...B, videoTime: 8 }, 6.5, 12), C], holds);
  assert.equal(sooner[1].startMoved, true);
  const parts = between(sooner);
  assert.deepEqual([parts[parts.length - 1].kind, parts[parts.length - 1].end], ["move", 6.5]);
  assert.ok(near(dancer(stageAtTime(sooner, 6.49, trajectories), 1), 80, 50, 1));
  const same = buildFormationTimeline([ownRange(A, 0, 2.04), ownRange(B, 9.96, 12), C], holds);
  assert.deepEqual([same[0].endMoved, same[1].startMoved], [undefined, undefined]);
  assert.deepEqual(between(same).map((part) => part.kind), between(timeline).map((part) => part.kind));
});
