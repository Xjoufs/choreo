import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_MOVE_SECONDS, MIN_HOLD_SECONDS, MOVE_EPSILON, assignLabelLanes, buildFormationTimeline, easeInOut, linkedDisplayTime,
  moveStartTime, overviewColumns, phaseTotals, snapTimeToBlock, spreadDancers, stageAtTime, stageBadges, stageTweenMs, timelineDuration,
  timelineSegments, trackPointerX,
} from "../src/cv/formationTimeline";
import { dancerAtPoint } from "../src/cv/viewOptions";
import type { Formation } from "../src/types/formation";

test("横排编号在密集队形中保持横序、前后和点击目标，换输入顺序或镜像也一样", () => {
  const order = [5, 2, 8, 9, 1, 6, 4, 3, 7, 10, 0];
  for (const count of [3, 5, 8, 10, 11]) for (const side of [180, 240, 320, 408]) for (const spread of [true, false]) {
    const px = side * .89 / 100;
    const radius = spread ? Math.min(side * .04, Math.max(9, side * .03)) : side * .04;
    const input = order.filter(i => i < count).map(i => ({
      id: i + 1, x: 20 + i * (side < 200 ? 5.6 : 5), y: count === 10 ? 50 : 43 + Math.cos(i),
    }));
    const before = structuredClone(input);
    const layout = (points: typeof input) => {
      const badges = stageBadges(points, px, radius, spread);
      return points.map((p, i) => ({ ...p, radius, ...badges?.[i] }));
    };
    const badges = layout(input);
    const mirrored = layout(input.map(p => ({ ...p, x: 100 - p.x })));
    const reverse = layout([...input].reverse()).reverse();
    assert.deepEqual(input, before);
    for (const [i, badge] of badges.entries()) {
      const anchor = input[i];
      assert.equal(badge.y, anchor.y);
      assert.ok(badge.radius >= 6 && badge.radius <= radius);
      assert.ok(Math.abs(badge.x - anchor.x) * px < badge.radius);
      assert.ok(Math.abs(badge.x + mirrored[i].x - 100) < 1e-7);
      assert.deepEqual(badge, reverse[i]);
      for (const p of [badge, anchor]) {
        assert.equal(dancerAtPoint(badges, p.x, p.y, px * 100, badge.radius / px), badge.id);
      }
      for (const other of badges) if (other.id > badge.id) {
        assert.ok((other.x - badge.x) * px >= 1.5 * badge.radius - 1e-6);
      }
    }
  }
});

test("三人交错时散开编号不翻转左右和前后，镜像、顺序和点击都跟随原实测点", () => {
  for (const group of [[[44,44],[43,52],[48,40]],[[43,48],[47,50],[40,47]],[[41,42],[40,41],[48,45]]]) {
    const points=group.map(([x,y],i)=>({id:i+1,x,y}));
    const original=structuredClone(points);
    const px=2, radius=10;
    const layout=(a: typeof points)=>{
      const b=stageBadges(a,px,radius,true)!;
      return b.map((p,i)=>({...p,id:a[i].id}));
    };
    const badges=layout(points);
    const mirror=layout(points.map(d=>({...d,x:100-d.x})));
    const reverse=layout(points.slice().reverse()).reverse();
    for (const [i,p] of badges.entries()) {
      const a=points[i];
      for (const [j,q] of badges.entries()) if (i!==j) {
        assert.ok((p.x-q.x)*(a.x-points[j].x)>0,"不能把左侧的人推到右边");
        assert.ok((p.y-q.y)*(a.y-points[j].y)>0,"不能把后排的人推到前面");
        assert.ok(Math.hypot(p.x-q.x,p.y-q.y)*px>=1.8*p.radius);
      }
      assert.equal(p.radius,radius);
      assert.ok(Math.hypot(a.x-p.x,a.y-p.y)*px<p.radius);
      assert.ok(Math.hypot(reverse[i].x-p.x,reverse[i].y-p.y)<1e-7);
      assert.ok(Math.hypot(mirror[i].x+p.x-100,mirror[i].y-p.y)<1e-7);
      for (const v of [a,p]) assert.equal(dancerAtPoint(badges,v.x,v.y,100*px,radius/px),p.id);
    }
    assert.deepEqual(points,original);
    assert.equal(stageBadges(points,px,radius,false),null);
  }
});

test("极窄横排编号仍能看清双位数，整排挤不下时不把大屏编号突然缩成小点", () => {
  const d = Array.from({ length: 11 }, (_, i) => ({ x: 25 + 5 * i, y: 50 }));
  const px = 180 * .89 / 100;
  const p = stageBadges(d, px, 7.2, false);
  assert.ok(p);
  for (const [i, q] of p.entries()) {
    assert.ok(q.radius >= 5.5);
    assert.ok(Math.abs(q.x - d[i].x) * px < q.radius);
    if (i) assert.ok((q.x - p[i - 1].x) * px >= 1.5 * q.radius);
  }
  const crossing = [15, 18, 50, 70, 72].map(x => ({ x, y: 50 }));
  assert.equal(stageBadges(crossing, 4, 18, false), null);
});

test("横排编号不挪动宽松和多排的路线，不把多人同点硬排开，边界不越界", () => {
  for (const points of [
    [{ x: 5, y: 15 }, { x: 40, y: 15 }, { x: 90, y: 15 }],
    [{ x: 50, y: 20 }, { x: 53, y: 20 }, { x: 56, y: 80 }],
    Array.from({ length: 4 }, () => ({ x: 50, y: 50 })),
  ]) assert.equal(stageBadges(points, 2, 9, false), null);
  for (const x of [[0, 5, 10, 70], [30, 90, 95, 100]]) {
    const points = x.map(v => ({ x: v, y: 50 }));
    const badges = stageBadges(points, 2, 9, true)!;
    assert.ok(badges.every(p => p.x >= 0 && p.x <= 100));
    const alone = x[0] === 0 ? 3 : 0;
    assert.ok(Math.abs(badges[alone].x - x[alone]) < 1e-7);
  }
});

const formation = (id: string, time: number, positions: Array<[number, number]>, extra: Partial<Formation> = {}): Formation => ({
  formationId: id, name: `队形 ${id}`, videoTime: time, isAIGenerated: true, isManuallyEdited: false,
  dancers: positions.map(([x, y], index) => ({ id: index + 1, name: String(index + 1), x, y })), ...extra,
});

const A = formation("a", 12, [[20, 50], [80, 50]]);
const B = formation("b", 25, [[80, 30], [80, 50]]);
const C = formation("c", 40, [[50, 20], [50, 80]], { needsReview: true });
const holds = [
  { linkedFormationId: "a", startTime: 10, endTime: 15 },
  { linkedFormationId: "b", startTime: 20, endTime: 30 },
  { linkedFormationId: "c", startTime: 38, endTime: 44 },
];

test("the timeline carries each formation's hold span, in time order, numbered from one", () => {
  const timeline = buildFormationTimeline([C, A, B], holds);
  assert.deepEqual(timeline.map((block) => [block.index, block.formationId, block.start, block.end, block.time, block.needsReview]),
    [[1, "a", 10, 15, 12, false], [2, "b", 20, 30, 25, false], [3, "c", 38, 44, 40, true]]);
  assert.equal(timelineDuration(timeline, 60), 60);
  assert.equal(timelineDuration(timeline), 44);
  assert.equal(timelineDuration([]), 0);
});

test("a formation without a hold, or moved outside its hold, still stands for a while; overlaps are split", () => {
  // 手工队形（没有分段信息）：从自己的时刻站到下一个队形前，最后留出走位时间（间隔的一半，最多 MAX_MOVE_SECONDS）。
  const manual = buildFormationTimeline([A, B], undefined);
  assert.deepEqual(manual.map((block) => [block.start, block.end, block.estimated]),
    [[12, 25 - MAX_MOVE_SECONDS, true], [25, 25 + MIN_HOLD_SECONDS, true]]);
  const close = buildFormationTimeline([A, { ...B, videoTime: 13 }], undefined);
  assert.deepEqual([close[0].start, close[0].end, close[1].start], [12, 12.5, 13], "short gap: half stands, half moves");
  // 推算的结束落在十分之一秒上，和别处写的时间一样（盲审第八轮复查：0:54.9 加的队形，时间框里结束是 0:57.45）。
  const tenths = buildFormationTimeline([{ ...A, videoTime: 54.9 }, { ...B, videoTime: 60 }], undefined);
  assert.deepEqual([tenths[0].end, tenths[1].start], [57.4, 60]);
  assert.equal(buildFormationTimeline([{ ...A, videoTime: 47.6 }], undefined, 48.03)[0].end, 48, "not past the end of the video");
  // 离得太近、取整会塌成一个点时照原样。
  assert.equal(buildFormationTimeline([A, { ...B, videoTime: 12.1 }], undefined)[0].end.toFixed(3), "12.050");
  // 手工队形后面跟着识别出来的站定段：走位在那一段开始前结束。
  const mixed = buildFormationTimeline([A, B], [holds[1]]);
  assert.deepEqual([mixed[0].start, mixed[0].end, mixed[1].start, mixed[1].estimated], [12, 17, 20, false]);

  // 用户把队形时间改到原站定段之外：不塌成一个点，保留最短站定时长。
  const moved = { ...B, videoTime: 33 };
  const timeline = buildFormationTimeline([A, moved], holds);
  assert.deepEqual([timeline[1].start, timeline[1].end, timeline[1].estimated], [33, 33 + MIN_HOLD_SECONDS, true]);
  assert.deepEqual([timeline[0].start, timeline[0].end, timeline[0].estimated], [10, 15, false]);
  const squeezed = buildFormationTimeline([A, { ...B, videoTime: 37.5 }, C], holds);
  assert.deepEqual([squeezed[1].start, squeezed[1].end, squeezed[2].start], [37.5, 38, 38], "never runs into the next hold");

  const overlapping = buildFormationTimeline([A, B], [
    { linkedFormationId: "a", startTime: 10, endTime: 22 }, { linkedFormationId: "b", startTime: 18, endTime: 30 }]);
  assert.deepEqual([overlapping[0].end, overlapping[1].start], [18.5, 18.5]);
});

test("the stage holds a formation, waits in an unrecognised gap, and only walks just before the next hold", () => {
  const timeline = buildFormationTimeline([A, B, C], holds);
  const at = (t: number) => stageAtTime(timeline, t);

  const before = at(0);
  assert.deepEqual([before.phase, before.block, before.next?.formationId], ["before", null, "a"],
    "before the first formation is its own state, not a hold");
  assert.equal(before.dancers, A.dancers);
  assert.equal(at(Number.NaN).phase, "before");
  assert.equal(at(13).phase, "hold");
  assert.equal(at(13).dancers, A.dancers);
  assert.equal(at(15).phase, "hold");

  // A 到 B 的空档是 15–20 秒：前 2 秒停在 A，最后 MAX_MOVE_SECONDS 秒才走位。
  const waiting = at(16);
  assert.deepEqual([waiting.phase, waiting.block?.formationId, waiting.next?.formationId, waiting.moves.length], ["gap", "a", "b", 0]);
  assert.equal(waiting.dancers, A.dancers, "nobody drifts while waiting");
  assert.equal(moveStartTime(timeline[0], timeline[1]), 17);
  assert.equal(moveStartTime(timeline[1], timeline[2]), 35);

  const middle = at(18.5);
  assert.equal(middle.phase, "move");
  assert.deepEqual([middle.block?.formationId, middle.next?.formationId, middle.progress], ["a", "b", 0.5]);
  assert.deepEqual(middle.dancers.map((dancer) => [dancer.x, dancer.y]), [[50, 40], [80, 50]]);
  assert.deepEqual(middle.moves, [{ id: 1, from: { x: 20, y: 50 }, to: { x: 80, y: 30 } }],
    "only the dancer who actually travels gets a path");

  const early = at(17.3);
  assert.ok(early.dancers[0].x > 20 && early.dancers[0].x < 20 + 60 * 0.1, "eased: slow out of the first formation");
  assert.equal(at(20).block?.formationId, "b");
  assert.equal(at(20).phase, "hold");
  assert.equal(at(34).phase, "gap");
  assert.equal(at(36).phase, "move");
  const after = at(100);
  assert.deepEqual([after.phase, after.block?.formationId, after.next], ["after", "c", null],
    "after the last formation is its own state");
  assert.equal(after.dancers, C.dancers);

  // 没有空档可等时（间隔不超过上限）整段都是走位，和以前一样。
  const tight = buildFormationTimeline([A, B], [holds[0], { linkedFormationId: "b", startTime: 17, endTime: 30 }]);
  assert.equal(stageAtTime(tight, 15.1).phase, "move");
});

test("a dancer who barely shifts gets no path: the threshold is about one dot radius", () => {
  const near = formation("n", 25, [[20 + MOVE_EPSILON - 0.5, 50], [80, 50 + MOVE_EPSILON + 0.5]]);
  const timeline = buildFormationTimeline([A, near], [holds[0], { linkedFormationId: "n", startTime: 20, endTime: 30 }]);
  assert.deepEqual(stageAtTime(timeline, 18.5).moves.map((move) => move.id), [2]);
  assert.ok(MOVE_EPSILON >= 3 && MOVE_EPSILON <= 5);
});

test("segments name every stretch of the show and add up to its length", () => {
  const timeline = buildFormationTimeline([A, B, C], holds);
  const segments = timelineSegments(timeline, 60);
  assert.deepEqual(segments.map((segment) => [segment.kind, segment.start, segment.end]), [
    ["before", 0, 10], ["hold", 10, 15], ["gap", 15, 17], ["move", 17, 20], ["hold", 20, 30],
    ["gap", 30, 35], ["move", 35, 38], ["hold", 38, 44], ["after", 44, 60]]);
  assert.deepEqual(phaseTotals(timeline, 60), { hold: 21, move: 6, gap: 7, still: 0, before: 10, after: 16 });
  assert.deepEqual(timelineSegments([], 60), []);
  assert.ok(segments.every((segment) => segment.kind !== "move" || segment.end - segment.start <= MAX_MOVE_SECONDS));
});

test("a dancer who only exists in the next formation appears in place; an empty timeline is empty", () => {
  const three = formation("d", 50, [[10, 10], [20, 20], [90, 90]]);
  const timeline = buildFormationTimeline([A, three], [
    { linkedFormationId: "a", startTime: 10, endTime: 15 }, { linkedFormationId: "d", startTime: 45, endTime: 55 }]);
  const moment = stageAtTime(timeline, 43.5);
  assert.deepEqual([moment.dancers[2].x, moment.dancers[2].y], [90, 90]);
  assert.deepEqual(moment.moves.map((move) => move.id), [1, 2]);
  assert.deepEqual(stageAtTime([], 5), { phase: "empty", dancers: [], block: null, next: null, progress: 0, moves: [] });
  assert.equal(easeInOut(0), 0);
  assert.equal(easeInOut(0.5), 0.5);
  assert.equal(easeInOut(2), 1);
});

import { neighbourBlock, trackTimeAt } from "../src/cv/formationTimeline";
import { describeMoment } from "../src/text/stageMomentText";

test("caption, previous / next and the time bar follow the moment on stage", () => {
  const timeline = buildFormationTimeline([A, B, C], holds);
  const holding = stageAtTime(timeline, 22);
  const waiting = stageAtTime(timeline, 34);
  const moving = stageAtTime(timeline, 36);
  const before = stageAtTime(timeline, 3);
  const after = stageAtTime(timeline, 50);
  assert.equal(describeMoment(holding), "队形 b　0:20–0:30");
  assert.equal(describeMoment(moving), "换位中：队形 b → 队形 c");
  assert.equal(describeMoment(waiting), "空档：队形 b 之后，这段没有识别到站定的队形");
  assert.equal(describeMoment(before), "还没到第一个队形（0:10 开始）");
  assert.equal(describeMoment(after), "最后一个队形之后（队形 c 到 0:44 结束）");
  assert.equal(describeMoment(stageAtTime([], 0)), "还没有队形");
  assert.equal(describeMoment(stageAtTime(buildFormationTimeline([A], undefined), 12.5)), "队形 a　0:12–0:13");

  assert.equal(neighbourBlock(timeline, holding, 1)?.formationId, "c");
  assert.equal(neighbourBlock(timeline, holding, -1)?.formationId, "a");
  assert.equal(neighbourBlock(timeline, moving, 1)?.formationId, "c", "mid-move, next is where they are going");
  assert.equal(neighbourBlock(timeline, moving, -1)?.formationId, "b", "and previous is where they came from");
  assert.equal(neighbourBlock(timeline, waiting, 1)?.formationId, "c", "waiting in a gap behaves like moving");
  assert.equal(neighbourBlock(timeline, waiting, -1)?.formationId, "b");
  assert.equal(neighbourBlock(timeline, before, 1)?.formationId, "a", "before the show, next is the first formation");
  assert.equal(neighbourBlock(timeline, before, -1)?.formationId, "a");
  assert.equal(neighbourBlock(timeline, after, -1)?.formationId, "c", "after the show, previous goes back to the last one");
  assert.equal(neighbourBlock(timeline, after, 1)?.formationId, "c");
  assert.equal(neighbourBlock(timeline, stageAtTime(timeline, 40), 1)?.formationId, "c", "stays on the last one");
  assert.equal(neighbourBlock([], stageAtTime([], 0), 1), null);

  assert.equal(trackTimeAt(150, 300, 60), 30);
  assert.equal(trackTimeAt(-20, 300, 60), 0);
  assert.equal(trackTimeAt(900, 300, 60), 60);
  assert.equal(trackTimeAt(10, 0, 60), null);
  assert.equal(trackTimeAt(10, 300, 0), null);
});

test("the time bar reads the pointer on web too and snaps a tap to the nearest formation", () => {
  assert.equal(trackTimeAt(trackPointerX({ locationX: 150 }, undefined), 300, 60), 30);
  assert.equal(trackTimeAt(trackPointerX({ clientX: 250 }, 100), 300, 60), 30, "web: no locationX, use clientX minus the left edge");
  assert.equal(trackTimeAt(trackPointerX({ clientX: 250, locationX: 3 }, 100), 300, 60), 30, "clientX wins when the bar can be measured");
  assert.equal(trackTimeAt(trackPointerX({}, undefined), 300, 60), null);
  assert.equal(trackTimeAt(trackPointerX({ clientX: 250 }, undefined), 300, 60), null);

  const timeline = buildFormationTimeline([A, B, C], holds);
  assert.equal(snapTimeToBlock(timeline, 22, 2), 22, "inside a block: stay where the finger is");
  assert.equal(snapTimeToBlock(timeline, 16, 2), 12, "just past block 1: land on it");
  assert.equal(snapTimeToBlock(timeline, 36.5, 2), 40, "just before block 3: land on it");
  assert.equal(snapTimeToBlock(timeline, 33.5, 2), 33.5, "far from any block: no snap");
  assert.equal(snapTimeToBlock([], 5, 2), 5);
});

test("overview: numbers go into lanes above narrow blocks, crowded dots are spread, columns fit the screen", () => {
  assert.deepEqual(assignLabelLanes([10, 15, 20, 100], 12, 2), [0, 1, -1, 0]);
  assert.deepEqual(assignLabelLanes([10, 15, 20, 100], 12, 3), [0, 1, 2, 0]);
  assert.deepEqual(assignLabelLanes([], 12, 2), []);

  const apart = [{ id: 1, name: "1", x: 20, y: 20 }, { id: 2, name: "2", x: 80, y: 80 }];
  assert.deepEqual(spreadDancers(apart, 12), apart, "dancers that do not touch stay put");
  const stacked = spreadDancers([{ id: 1, name: "1", x: 50, y: 50 }, { id: 2, name: "2", x: 50, y: 50 }, { id: 3, name: "3", x: 97, y: 52 }], 12);
  const distance = (a: { x: number; y: number }, b: { x: number; y: number }) => Math.hypot(a.x - b.x, a.y - b.y);
  assert.ok(distance(stacked[0], stacked[1]) >= 11.5, `stacked dancers are pulled apart (${distance(stacked[0], stacked[1])})`);
  assert.ok(stacked.every((dancer) => dancer.x >= 0 && dancer.x <= 100 && dancer.y >= 0 && dancer.y <= 100));
  assert.deepEqual(stacked.map((dancer) => dancer.id), [1, 2, 3]);

  assert.equal(overviewColumns(9, 343, 560), 3);
  assert.equal(overviewColumns(28, 343, 560), 3, "a phone keeps cards at least 96 wide and scrolls instead of shrinking to 6 columns");
  assert.equal(overviewColumns(200, 343, 560), 3, "too many to fit: as dense as the minimum card width allows, the list scrolls");
  assert.equal(overviewColumns(200, 900, 560), 6, "a wide iPad can still use up to 6 columns");
  assert.equal(overviewColumns(12, 802, 860), 4);
  assert.equal(overviewColumns(12, 802, 860, 4), 5, "notes written out over several lines make taller cards, so it takes another column to show them all at once");
  assert.equal(overviewColumns(0, 343, 560), 3);
  assert.equal(overviewColumns(12, 0, 0), 3);
});

test("stage tween follows the clock between ticks and takes a short glide on a jump", () => {
  assert.equal(stageTweenMs(10, 10.1, 100), 100);
  assert.equal(stageTweenMs(10, 10.2, 100), 100, "double speed: still one tick long");
  assert.equal(stageTweenMs(10, 10.1, 5), 60);
  assert.equal(stageTweenMs(10, 10.1, 5000), 400);
  assert.equal(stageTweenMs(10, 40, 100), 240);
  assert.equal(stageTweenMs(10, 9, 100), 240);
});

test("a linked jump shows its target until the video catches up, then follows the video again", () => {
  const pending = { target: 25, at: 1000 };
  assert.equal(linkedDisplayTime(0, pending, 1100), 25, "the video still reports the old time");
  assert.equal(linkedDisplayTime(24.8, pending, 1100), 24.8, "caught up");
  assert.equal(linkedDisplayTime(3, pending, 4000), 3, "never stuck: after a while the video's time wins");
  assert.equal(linkedDisplayTime(7, null, 1100), 7);
});

// ---- 2026-11-14：复核页的队形图跟着视频走 ----
import { blockAtTime } from "../src/cv/formationTimeline";

test("the formation to look at is the latest one that has started; before the first it is the first", () => {
  const formation = (id: string, videoTime: number) => ({ formationId: id, name: id, videoTime, dancers: [], isAIGenerated: true, isManuallyEdited: false });
  const timeline = buildFormationTimeline([formation("a", 5), formation("b", 15), formation("c", 30)], [
    { linkedFormationId: "a", startTime: 3, endTime: 8 }, { linkedFormationId: "b", startTime: 13, endTime: 16 },
    { linkedFormationId: "c", startTime: 29, endTime: 33 },
  ]);
  const at = (time: number) => blockAtTime(timeline, time)?.formationId;
  assert.deepEqual([0, 5, 10, 13, 20, 29, 99].map(at), ["a", "a", "a", "b", "b", "c", "c"]);
  assert.equal(blockAtTime([], 5), null);
  assert.equal(blockAtTime(timeline, Number.NaN), null);
});

// 2026-11-25 自动走查：复核页一进来选的是队形 1，标题却立刻跳成「2/13 · 队形 2」。
// 队形 1 的时刻正好是它站定段的最后一刻，下一个队形紧接着开始；「提前 0.25 秒算下一个」把它抢走了。
test("a moment that still belongs to a formation's own hold is not handed to the next formation early", () => {
  const formation = (id: string, videoTime: number) => ({ formationId: id, name: id, videoTime, dancers: [], isAIGenerated: true, isManuallyEdited: false });
  const backToBack = buildFormationTimeline([formation("a", 15), formation("b", 21)], [
    { linkedFormationId: "a", startTime: 0, endTime: 15 }, { linkedFormationId: "b", startTime: 15, endTime: 24 },
  ]);
  assert.equal(blockAtTime(backToBack, 15)?.formationId, "a", "selecting formation a puts the video on its own time; it must stay a");
  assert.equal(blockAtTime(backToBack, 14.9)?.formationId, "a");
  assert.equal(blockAtTime(backToBack, 15.1)?.formationId, "b", "once playback has moved past a's hold it is b");
  // 两个手动队形只隔最小间隔 0.5 秒：各自的时刻都要落在自己身上。
  const close = buildFormationTimeline([formation("a", 10), formation("b", 10.5)], undefined);
  assert.equal(blockAtTime(close, 10)?.formationId, "a");
  assert.equal(blockAtTime(close, 10.5)?.formationId, "b");
});

// 2026-11-24 盲审：复核页把时间条拖到空档或换位途中，下面仍是上一个队形的标题和站位，
// 视频里却是另一批站位，页面上没有任何「此刻没有队形」的说法。
import { describePlayheadAway } from "../src/text/stageMomentText";
test("the review page says so when the video is not on a formation, and stays quiet when it is", () => {
  const timeline = buildFormationTimeline([A, B, C], holds);
  assert.equal(describePlayheadAway(stageAtTime(timeline, 12)), null, "standing in a formation: nothing to add");
  assert.match(describePlayheadAway(stageAtTime(timeline, 2)) ?? "", /还没到第一个队形.*0:10/);
  assert.match(describePlayheadAway(stageAtTime(timeline, 16)) ?? "", /没有站定的队形.*队形 1/);
  // 审查 C-13：能「存此刻」时提示按钮，短到一行；不能存时不提。
  assert.equal(describePlayheadAway(stageAtTime(timeline, 16), true), "此刻没有站定的队形，可点「存此刻」记下");
  assert.doesNotMatch(describePlayheadAway(stageAtTime(timeline, 16)) ?? "", /存此刻/);
  assert.match(describePlayheadAway(stageAtTime(timeline, 19.5)) ?? "", /正在换位.*队形 1.*队形 2/);
  assert.match(describePlayheadAway(stageAtTime(timeline, 50)) ?? "", /最后一个队形.*之后/);
  assert.equal(describePlayheadAway(stageAtTime([], 5)), null);
});

// 2026-12-25 盲审第五轮 4.4：检查页停在 0:28（队形 5 开始前 0.2 秒），标题和队形图已经是「队形 5」，
// 提示却写「视频此刻正在换位（队形 4 → 队形 5），下面仍是队形 4」。页面跟视频用的是 blockAtTime（提前 0.25 秒算下一个），
// 提示用的是 stageAtTime（到开始那一刻才算），两条规矩差的这 0.25 秒里各说各的。
test("the review note names the formation that is really shown below, never another one", () => {
  const timeline = buildFormationTimeline([A, B, C], holds);
  const second = timeline[1];
  const early = second.start - 0.2;
  assert.equal(stageAtTime(timeline, early).phase, "move");
  assert.equal(blockAtTime(timeline, early)?.index, 2, "the page already shows the formation being arrived at");
  assert.equal(describePlayheadAway(stageAtTime(timeline, early), false, 2), null,
    "title, stage and save-this-moment all say formation 2: no note claiming formation 1 is below");
  assert.match(describePlayheadAway(stageAtTime(timeline, second.start - 1), false, 1) ?? "", /正在换位.*下面仍是队形 1/);
  // 整条时间线扫一遍：页面按 blockAtTime 显示谁，提示里「下面仍是队形 N」的 N 就是谁。
  for (let time = 0; time <= 60; time += 0.05) {
    const shown = blockAtTime(timeline, time)!.index;
    for (const canSnapshot of [false, true]) {
      const below = /下面仍是队形 (\d+)/.exec(describePlayheadAway(stageAtTime(timeline, time), canSnapshot, shown) ?? "");
      if (below) assert.equal(Number(below[1]), shown, `at ${time.toFixed(2)}s`);
    }
  }
  // 页面显示的不是视频出发的那个队形（比如从别处回来）：照实写下面是谁。
  assert.match(describePlayheadAway(stageAtTime(timeline, second.start - 1), false, 3) ?? "", /下面仍是队形 3/);
});

// 主人 2026-12-01 截图：停在「新队形 0:31」上（播放器报 31.099999999674），却显示"正在换位，下面仍是队形 5"。
test("a playhead a hair before a formation's own time counts as that formation, not a move into it", () => {
  const formations = [
    { formationId: "a", name: "队形 5", videoTime: 24.3, dancers: [{ id: 1, name: "1", x: 20, y: 50 }], isAIGenerated: true, isManuallyEdited: false },
    { formationId: "b", name: "新队形 0:31", videoTime: 31.1, dancers: [{ id: 1, name: "1", x: 60, y: 50 }], isAIGenerated: true, isManuallyEdited: true },
  ] as Formation[];
  const timeline = buildFormationTimeline(formations, [{ linkedFormationId: "a", startTime: 22.9, endTime: 25.8 }] as never);
  const moment = stageAtTime(timeline, 31.099999999674036);
  assert.equal(moment.phase, "hold");
  assert.equal(moment.block?.formationId, "b");
  assert.equal(describePlayheadAway(moment), null);
});
