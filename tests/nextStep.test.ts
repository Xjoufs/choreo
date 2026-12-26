import assert from "node:assert/strict";
import test from "node:test";

import { buildFormationTimeline, stageAtTime } from "../src/cv/formationTimeline";
import { nextStepFor } from "../src/cv/nextStep";
import { transitionKey, type TrajectoryMap, type TrajectoryPath, type TrajectoryPoint } from "../src/cv/realTrajectories";
import { nextStepText } from "../src/text/nextStepText";
import type { Formation } from "../src/types/formation";
import { formatTenths } from "../src/utils/formatTime";

/** 盲审第七轮 1.3：只看一个人跟着练，站定的几秒里不知道下一步去哪、几点走。 */
type Spot = [id: number, x: number, y: number];
const formation = (id: string, startTime: number, endTime: number, spots: Spot[], unknown = 0): Formation => ({
  formationId: id, name: `队形 ${id}`, videoTime: startTime, startTime, endTime, isAIGenerated: true, isManuallyEdited: true,
  dancers: [
    ...spots.map(([dancer, x, y]) => ({ id: dancer, name: String(dancer), x, y })),
    ...Array.from({ length: unknown }, (_, index) => ({ id: 90 + index, name: "?", x: 50, y: 50, unidentified: true })),
  ],
});
// 1 号每次都走；2 号先不动、第二次才走；3 号一直不动；4 号第一次换位下场；5 号第二次换位上场。
const timeline = buildFormationTimeline([
  formation("a", 0, 5, [[1, 20, 50], [2, 40, 50], [3, 60, 50], [4, 80, 50]]),
  formation("b", 7, 12, [[1, 20, 80], [2, 41, 50], [3, 60, 50]]),
  formation("c", 14, 19, [[1, 70, 80], [2, 40, 20], [3, 60, 50], [5, 90, 90]]),
], undefined);
const at = (time: number, id: number, trajectories?: TrajectoryMap) =>
  nextStepFor(timeline, stageAtTime(timeline, time, trajectories), time, id, trajectories);
const said = (time: number, id: number) => { const step = at(time, id); return step && nextStepText(step, `${id} 号`); };

test("while standing still: where this dancer goes next and when, the very move that is drawn once it starts", () => {
  const step = at(2, 1);
  assert.equal(step?.kind, "move");
  assert.ok(step?.kind === "move");
  assert.equal(step.at, 5);
  assert.deepEqual(step.move, stageAtTime(timeline, 6).moves.find((move) => move.id === 1));
  assert.equal(said(2, 1), "0:05.0 走");
  assert.equal(at(6, 1), null, "already walking: the path itself is drawn");
  assert.equal(said(8, 1), "0:12.0 走");
});

test("a dancer who stays put next time is told so, with the time of the move after that, also while the others walk", () => {
  assert.equal(said(2, 2), "先不动，0:12.0 走", "a shift of one unit is not a move");
  assert.equal(said(6, 2), "先不动，0:12.0 走");
  assert.equal(said(8, 2), "0:12.0 走");
  assert.equal(said(2, 3), "后面都不动了");
});

test("leaving, entering and the last formation", () => {
  assert.equal(said(2, 4), "0:05.0 下场");
  assert.equal(said(8, 4), null, "gone");
  assert.equal(said(8, 5), "5 号 0:12.0 上场");
  assert.equal(said(2, 5), null, "not before the formation just ahead of it");
  assert.equal(said(15, 1), "最后一个队形");
  assert.equal(said(25, 1), null, "after the end there is nothing to announce");
});

test("with someone not recognised in the next formation, a missing number is not called an exit", () => {
  const unsure = buildFormationTimeline([formation("a", 0, 5, [[1, 20, 50], [2, 40, 50]]), formation("b", 7, 12, [[1, 20, 80]], 1)], undefined);
  assert.equal(nextStepFor(unsure, stageAtTime(unsure, 2), 2, 2), null);
});

test("two formations back to back: he jumps there on the stage, so it is still announced", () => {
  const touching = buildFormationTimeline([formation("a", 0, 5, [[1, 20, 50]]), formation("b", 5, 9, [[1, 80, 50]])], undefined);
  const step = nextStepFor(touching, stageAtTime(touching, 2), 2, 1);
  assert.ok(step?.kind === "move");
  assert.deepEqual([step.at, step.move.to], [touching[0].end, { x: 80, y: 50 }]);
});

test("with real paths each dancer is given the moment he himself starts, and keeps it until then", () => {
  const point = (t: number, x: number, y: number): TrajectoryPoint => ({ t, x, y, kind: "seen" });
  const walk = (points: TrajectoryPoint[]): TrajectoryPath => ({ points, activePoints: points, start: points[0], end: points[points.length - 1],
    moves: [{ start: points[0].t, end: points[points.length - 1].t }], leaveAt: points[0].t, arriveAt: points[points.length - 1].t });
  // 2 号在 5.2 秒先走，1 号到 5.9 秒才走。
  const own = buildFormationTimeline([formation("a", 0, 5, [[1, 20, 50], [2, 40, 50]]), formation("b", 8, 12, [[1, 20, 80], [2, 40, 20]])], undefined);
  const trajectories: TrajectoryMap = new Map([[transitionKey("a", "b"), new Map([
    [1, walk([point(5.9, 20, 50), point(6.5, 20, 65), point(7.4, 20, 80)])],
    [2, walk([point(5.2, 40, 50), point(6, 40, 35), point(7, 40, 20)])],
  ])]]);
  const ask = (time: number, id: number) => nextStepFor(own, stageAtTime(own, time, trajectories), time, id, trajectories);
  const first = ask(2, 1);
  assert.ok(first?.kind === "move");
  assert.equal(first.at, 5.9);
  assert.equal(first.move.path?.length, 3);
  const second = ask(2, 2);
  assert.ok(second?.kind === "move" && second.at === 5.2);
  assert.equal(stageAtTime(own, 5.5, trajectories).phase, "move");
  const waiting = ask(5.5, 1);
  assert.ok(waiting?.kind === "move" && waiting.at === 5.9, "others are walking, he is not yet");
  assert.equal(ask(6, 1), null);
});

// 盲审第十轮 3.4：六个人前后差几百毫秒起步，牌子上全写着「0:12 走」，照着教会一起出发。
test("people who start a few tenths apart are given different times; someone whose own start was not seen gets only 'about'", () => {
  const point = (t: number, x: number, y: number): TrajectoryPoint => ({ t, x, y, kind: "seen" });
  const walk = (points: TrajectoryPoint[]): TrajectoryPath => ({ points, activePoints: points, start: points[0], end: points[points.length - 1],
    moves: [{ start: points[0].t, end: points[points.length - 1].t }], leaveAt: points[0].t, arriveAt: points[points.length - 1].t });
  const spots: Spot[] = [[1, 20, 50], [2, 40, 50], [3, 60, 50], [4, 80, 50]];
  const there: Spot[] = [[1, 20, 80], [2, 40, 20], [3, 60, 80], [5, 90, 90]];
  const recognised = (id: string, start: number, end: number, list: Spot[]): Formation => ({ ...formation(id, start, end, list), startTime: undefined, endTime: undefined, isManuallyEdited: false });
  // 识别出来的两个队形：1 号 5.2 秒起步，2 号 5.4 秒；3 号没量到走动；4 号下场，5 号上场。
  const own = buildFormationTimeline([recognised("a", 0, 5, spots), recognised("b", 8, 12, there)],
    [{ linkedFormationId: "a", startTime: 0, endTime: 5 }, { linkedFormationId: "b", startTime: 8, endTime: 12 }]);
  const trajectories: TrajectoryMap = new Map([[transitionKey("a", "b"), new Map([
    [1, walk([point(5.2, 20, 50), point(6.5, 20, 65), point(7.4, 20, 80)])],
    [2, walk([point(5.4, 40, 50), point(6, 40, 35), point(7, 40, 20)])],
  ])]]);
  const says = (id: number) => { const step = nextStepFor(own, stageAtTime(own, 2, trajectories), 2, id, trajectories); return step && nextStepText(step, `${id} 号`); };
  assert.deepEqual([1, 2, 3, 4, 5].map(says), ["0:05.2 走", "0:05.4 走", "约 0:05 走", "约 0:05 下场", "5 号 约 0:05 上场"]);
  // 按直线走位看（没有量到的走位）时大家就是一起动身，写的就是舞台上动身的那一刻，不说「约」。
  const plain = nextStepFor(own, stageAtTime(own, 2), 2, 3);
  assert.ok(plain && !/约/.test(nextStepText(plain, "3 号")), plain ? nextStepText(plain, "3 号") : "nothing");
});

// 第十轮复查 2.1：视频作品打开「直线走位」，六个人又全写「0:12.2 走」，会当成各人真的起步的时刻。
test("in a piece recognised from a video, a start nobody measured is 'about', also when moves are shown as straight lines", () => {
  const recognised = (id: string, start: number, end: number, list: Spot[]): Formation => ({ ...formation(id, start, end, list), startTime: undefined, endTime: undefined, isManuallyEdited: false });
  const hold = (id: string, startTime: number, endTime: number) => ({ linkedFormationId: id, startTime, endTime });
  const here: Spot[] = [[1, 20, 50], [2, 40, 50], [4, 80, 50]], there: Spot[] = [[1, 20, 80], [2, 40, 50], [5, 90, 90]], after: Spot[] = [[1, 20, 80], [2, 40, 20], [5, 90, 90]];
  const says = (blocks: ReturnType<typeof buildFormationTimeline>, time: number, fromVideo: boolean) => [1, 2, 4, 5].map((id) => {
    const step = nextStepFor(blocks, stageAtTime(blocks, time), time, id, undefined, fromVideo);
    return step && nextStepText(step, `${id} 号`);
  });
  const holds = [hold("a", 0, 5.2), hold("b", 8, 12.4), hold("c", 15, 19)];
  const seen = buildFormationTimeline([recognised("a", 0, 5, here), recognised("b", 8, 12, there), recognised("c", 15, 19, after)], holds);
  assert.deepEqual(says(seen, 2, true), ["约 0:05 走", "先不动，约 0:12 走", "约 0:05 下场", "5 号 约 0:05 上场"]);
  assert.deepEqual(says(seen, 2, false), ["0:05.2 走", "先不动，0:12.4 走", "0:05.2 下场", "5 号 0:05.2 上场"], "arranged by hand: everybody really does set off together");
  // 上一个队形的结束是人定的：那一刻就是大家走的时刻，照写。改过识别出来的队形、自己加的队形都一样。
  const ended = buildFormationTimeline([formation("a", 0, 4.3, here), recognised("b", 8, 12, there)], holds);
  assert.deepEqual(says(ended, 2, true), ["0:04.3 走", "后面都不动了", "0:04.3 下场", "5 号 0:04.3 上场"]);
  const added = buildFormationTimeline([formation("mine", 0, 4.3, here), recognised("b", 8, 12, there)], holds);
  assert.equal(says(added, 2, true)[0], "0:04.3 走");
});

test("the time is written to a tenth, also on the whole second, and rounds over the minute", () => {
  assert.deepEqual([12.4, 12.55, 5, 59.96, 0].map(formatTenths), ["0:12.4", "0:12.6", "0:05.0", "1:00.0", "0:00.0"]);
});

test("a walk shorter than a second is announced at the moment he really starts on the stage", () => {
  const point = (t: number, x: number): TrajectoryPoint => ({ t, x, y: 50, kind: "seen" });
  const points = [point(7.6, 20), point(7.8, 40)];
  // 只看到 0.2 秒的走动，舞台上放慢到 1 秒走完，又不能晚于 8 秒到位：7 秒就得动身。
  const short = buildFormationTimeline([formation("a", 0, 5, [[1, 20, 50]]), formation("b", 8, 12, [[1, 40, 50]])], undefined);
  const trajectories: TrajectoryMap = new Map([[transitionKey("a", "b"), new Map([[1, { points, activePoints: points, start: points[0], end: points[1],
    moves: [{ start: 7.6, end: 7.8 }], leaveAt: 7.6, arriveAt: 7.8 } as TrajectoryPath]])]]);
  const step = nextStepFor(short, stageAtTime(short, 2, trajectories), 2, 1, trajectories);
  assert.ok(step?.kind === "move");
  assert.ok(Math.abs(step.at - 7) < 1e-9, String(step.at));
  const x = (time: number) => stageAtTime(short, time, trajectories).dancers[0].x;
  assert.equal(x(step.at - 0.01), 20);
  assert.ok(x(step.at + 0.05) > 20);
});

// 人改过起止以后，量到的走位换算到新的时间里走（盲审第七轮 2.2）。预告的那一刻要跟着换算，不能还报量到的时刻。
test("whatever was done to the times, the announced moment is the one at which he starts to move on the stage", () => {
  const measured = (id: string, time: number, spots: Spot[]): Formation => ({ ...formation(id, time, time, spots), startTime: undefined, endTime: undefined, isManuallyEdited: false });
  const from: Spot[] = [[1, 20, 50], [2, 60, 60], [3, 30, 20]];
  const to: Spot[] = [[1, 80, 50], [2, 70, 60], [3, 40, 20]];
  const holds = [{ linkedFormationId: "a", startTime: 0, endTime: 2 }, { linkedFormationId: "b", startTime: 10, endTime: 12 }];
  // 1 号 4–6 秒走；2 号 7.0–7.3 秒只走了 0.3 秒；3 号挪了位置但没有量到走动。
  const walk = (x0: number, x1: number, y: number, start: number, end: number): TrajectoryPath => {
    const x = (t: number) => x0 + (x1 - x0) * Math.max(0, Math.min(1, (t - start) / (end - start)));
    const sampled = (a: number, b: number): TrajectoryPoint[] => Array.from({ length: Math.round((b - a) * 10) + 1 }, (_, index) => {
      const t = Math.round((a + index / 10) * 1000) / 1000;
      return { t, x: x(t), y, kind: "seen" };
    });
    return { points: sampled(2, 10), activePoints: sampled(start, end), start: { x: x0, y }, end: { x: x1, y }, moves: [{ start, end }], leaveAt: start, arriveAt: end };
  };
  const trajectories: TrajectoryMap = new Map([[transitionKey("a", "b"), new Map([[1, walk(20, 80, 50, 4, 6)], [2, walk(60, 70, 60, 7, 7.3)]])]]);
  const own = (item: Formation, startTime: number, endTime: number): Formation => ({ ...item, startTime, endTime });
  const [a, b] = [measured("a", 1, from), measured("b", 11, to)];
  const cases: Array<[string, Formation[]]> = [
    ["as measured", [a, b]], ["ends earlier", [own(a, 0, 1.2), b]], ["ends later", [own(a, 0, 5), b]], ["the next one starts earlier", [a, own({ ...b, videoTime: 8 }, 6.5, 12)]],
  ];
  for (const [name, formations] of cases) for (const id of [1, 2, 3]) {
    const blocks = buildFormationTimeline(formations, holds);
    const time = blocks[0].start;
    const step = nextStepFor(blocks, stageAtTime(blocks, time, trajectories), time, id, trajectories);
    assert.ok(step?.kind === "move", `${name} ${id}`);
    const spot = (t: number) => stageAtTime(blocks, t, trajectories).dancers.find((dancer) => dancer.id === id)!;
    const home = from.find((item) => item[0] === id)!;
    const label = `${name} ${id} at ${step.at.toFixed(2)}`;
    assert.ok(Math.abs(spot(step.at - 0.02).x - home[1]) < 0.05, `${label}: still there just before, ${spot(step.at - 0.02).x}`);
    assert.ok(Math.abs(spot(step.at + 0.4).x - home[1]) > 0.05, `${label}: on his way just after, ${spot(step.at + 0.4).x}`);
  }
});
