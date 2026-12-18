import assert from "node:assert/strict";
import test from "node:test";

import { buildFormationTimeline, stageAtTime, timelineSegments, phaseTotals } from "../src/cv/formationTimeline";
import { mirrorTimeline } from "../src/cv/mirrorView";
import {
  buildTrajectories, mirrorTrajectories, samplePath, transitionKey, type TrajectoryPath,
} from "../src/cv/realTrajectories";
import type { Formation, FormationDancer } from "../src/types/formation";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection, NativePosePerson } from "../src/types/nativePose";

/**
 * 合成场景：画面 1000×1000、不校准、不估地面（ground: null）→ 舞台坐标 = 像素 ÷ 10。人高 200 像素。
 * 队形 A 站定 0–2 秒，过渡 2–8 秒，队形 B 站定 8–10 秒。
 */
const FPS = 10;
const H = 200;

interface Actor { id: number; at: (t: number) => { x: number; y: number } | null }

function person(id: number, x: number, y: number): NativePosePerson {
  return {
    targetDancerId: id, trackId: `dancer-${id}`, trackingState: "tracked", identityConfidence: 1, confidence: 0.9,
    keypoints: [], footPoint: { x, y }, bbox: { x1: x - 40, y1: y - H, x2: x + 40, y2: y }, needsReview: false,
  };
}

function framesOf(actors: Actor[], duration = 10): NativePoseFrameDetection[] {
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= duration * FPS; k += 1) {
    const t = Math.round(k * 10) / 100;
    const persons = actors.flatMap((actor) => {
      const p = actor.at(t);
      return p ? [person(actor.id, p.x * 10, p.y * 10)] : [];
    });
    frames.push({ timestamp: t, imageSize: { width: 1000, height: 1000 }, persons, needsReview: false });
  }
  return frames;
}

const dancer = (id: number, x: number, y: number): FormationDancer => ({ id, name: String(id), x, y });

function scene(actors: Actor[], ends: { a: FormationDancer[]; b: FormationDancer[]; rawA?: FormationDancer[]; rawB?: FormationDancer[] }) {
  const frames = framesOf(actors);
  const formations: Formation[] = [
    { formationId: "A", name: "队形 1", videoTime: 1, dancers: ends.a, ...(ends.rawA ? { rawDancers: ends.rawA } : {}), isAIGenerated: true, isManuallyEdited: false },
    { formationId: "B", name: "队形 2", videoTime: 9, dancers: ends.b, ...(ends.rawB ? { rawDancers: ends.rawB } : {}), isAIGenerated: true, isManuallyEdited: false },
  ];
  const run: Pick<AutoFormationAnalysisRun, "frames" | "segments" | "sampleFps"> = {
    frames, sampleFps: FPS,
    segments: [
      { linkedFormationId: "A", startTime: 0, endTime: 2 },
      { linkedFormationId: "B", startTime: 8, endTime: 10 },
    ] as AutoFormationAnalysisRun["segments"],
  };
  const trajectories = buildTrajectories(run, formations, null, { ground: null });
  return { frames, formations, run, trajectories, path: (id: number) => trajectories.get(transitionKey("A", "B"))?.get(id) };
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * Math.max(0, Math.min(1, k));
/** 2–8 秒从 (20, 50) 走到 (80, 50)。 */
const straight = (t: number) => ({ x: lerp(20, 80, (t - 2) / 6), y: 50 });
const maxStep = (path: TrajectoryPath) => Math.max(...path.points.slice(1).map((p, i) => Math.hypot(p.x - path.points[i].x, p.y - path.points[i].y)));

test("直线：整段 2–8 秒都有轨迹，点都是看到的，端点正好是两个队形的站位", () => {
  const { path } = scene([{ id: 1, at: straight }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] });
  const p = path(1)!;
  assert.equal(p.fallback, undefined);
  assert.equal(p.points[0].t, 2);
  assert.equal(p.points[p.points.length - 1].t, 8);
  assert.deepEqual([p.points[0].x, p.points[0].y], [20, 50]);
  assert.deepEqual([p.points[p.points.length - 1].x, p.points[p.points.length - 1].y], [80, 50]);
  assert.ok(p.points.every((point) => point.kind === "seen"));
  const mid = samplePath(p, 5);
  assert.ok(Math.abs(mid.x - 50) < 1 && Math.abs(mid.y - 50) < 1, `mid ${mid.x},${mid.y}`);
});

test("绕行弧线：中间的弯保留（中点偏离真值 ≤ 3 格），不被拉直", () => {
  const arc = (t: number) => {
    const k = Math.max(0, Math.min(1, (t - 2) / 6));
    return { x: 20 + 60 * k, y: 50 + 25 * Math.sin(Math.PI * k) };
  };
  const { path } = scene([{ id: 1, at: arc }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] });
  const mid = samplePath(path(1)!, 5);
  assert.ok(Math.abs(mid.y - 75) <= 3 && Math.abs(mid.x - 50) <= 3, `mid ${mid.x},${mid.y}`);
});

// 派活单 C（E3）改了这条：原来「4 秒整段退回直线」编码的是「洞 > 3 秒就退直线」。现在长洞照样补上（见 formationQualityOrderC
// 的 E3 用例），只有看到的帧 < 35% 才退直线。下面这个 3–7.1 秒的洞只剩 34% 的帧看得到，所以仍退直线，断言的理由改成「看到的帧太少」。
test("遮挡洞：0.5 秒平滑补、1.5 秒直线补（都标 filled）；4 秒的洞看到的帧只剩 34%（< 35%）整段退回直线", () => {
  const holed = (from: number, to: number) => (t: number) => (t > from && t < to ? null : straight(t));
  const short = scene([{ id: 1, at: holed(4, 4.5) }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] }).path(1)!;
  assert.equal(short.fallback, undefined);
  const shortFilled = short.points.filter((p) => p.kind === "filled");
  assert.ok(shortFilled.length >= 3 && shortFilled.every((p) => p.t > 4 && p.t < 4.5));
  assert.ok(shortFilled.every((p) => Math.abs(p.y - 50) < 1 && Math.abs(p.x - straight(p.t).x) < 1.5));

  const middle = scene([{ id: 1, at: holed(4, 5.5) }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] }).path(1)!;
  assert.equal(middle.fallback, undefined);
  assert.ok(middle.points.filter((p) => p.kind === "filled").length >= 13);

  const long = scene([{ id: 1, at: holed(3, 7.1) }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] }).path(1)!;
  assert.equal(long.fallback, "linear");
});

test("1–2 帧尖刺（编号一闪串到别人身上）被去掉，按短洞补，不画闪电", () => {
  const spiky = (t: number) => {
    if (Math.abs(t - 4) < 0.01 || Math.abs(t - 6) < 0.01 || Math.abs(t - 6.1) < 0.01) return { x: 90, y: 10 };
    return straight(t);
  };
  const p = scene([{ id: 1, at: spiky }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] }).path(1)!;
  assert.equal(p.fallback, undefined);
  for (const point of p.points) assert.ok(Math.abs(point.y - 50) < 2, `spike left at t=${point.t}: ${point.y}`);
  assert.ok(p.points.some((point) => Math.abs(point.t - 4) < 0.01 && point.kind === "filled"));
});

test("中段 1.5 秒串号：飞线切掉，这段标 suspect，不横穿舞台", () => {
  const swapped = (t: number) => (t >= 4.5 && t < 6 ? { x: 80, y: 20 } : straight(t));
  const p = scene([{ id: 1, at: swapped }, { id: 2, at: () => ({ x: 80, y: 20 }) }], {
    a: [dancer(1, 20, 50), dancer(2, 80, 20)], b: [dancer(1, 80, 50), dancer(2, 80, 20)],
  }).path(1)!;
  assert.equal(p.fallback, undefined);
  const suspect = p.points.filter((point) => point.kind === "suspect");
  assert.ok(suspect.length >= 10, `suspect ${suspect.length}`);
  for (const point of p.points) assert.ok(Math.abs(point.y - 50) < 3, `flight line at t=${point.t}: ${point.y}`);
});

test("端点与标准队形差 12 格：偏差沿整段线性分摊，端点零跳变，中间形状保留", () => {
  const { path, formations, run, trajectories } = scene([{ id: 1, at: straight }], {
    a: [dancer(1, 32, 50)], b: [dancer(1, 80, 62)], rawA: [dancer(1, 20, 50)], rawB: [dancer(1, 80, 50)],
  });
  const p = path(1)!;
  assert.deepEqual([p.points[0].x, p.points[0].y], [32, 50]);
  assert.deepEqual([p.points[p.points.length - 1].x, p.points[p.points.length - 1].y], [80, 62]);
  assert.ok(maxStep(p) < 2.5, `max step ${maxStep(p)}`);
  // 时间线上：走位开始和结束那一刻正好在队形站位上（零跳变）。
  const timeline = buildFormationTimeline(formations, run.segments);
  const atStart = stageAtTime(timeline, 2.001, trajectories).dancers[0];
  const atEnd = stageAtTime(timeline, 7.999, trajectories).dancers[0];
  assert.ok(Math.hypot(atStart.x - 32, atStart.y - 50) < 0.1 && Math.hypot(atEnd.x - 80, atEnd.y - 62) < 0.1);
  // 切到原始站位：按原始站位分摊，几乎不动轨迹。
  const raw = buildTrajectories(run, formations, null, { ground: null, useRaw: true }).get(transitionKey("A", "B"))!.get(1)!;
  assert.deepEqual([raw.points[0].x, raw.points[0].y], [20, 50]);
  assert.ok(Math.abs(samplePath(raw, 5).x - 50) < 1);
});

test("时间线（「完整路线」）：有轨迹时两个队形之间整段都是换位（没有空档），人按轨迹走；没有轨迹时和原来完全一样", () => {
  const arc = (t: number) => {
    const k = Math.max(0, Math.min(1, (t - 2) / 6));
    return { x: 20 + 60 * k, y: 50 + 25 * Math.sin(Math.PI * k) };
  };
  const { formations, run, trajectories } = scene([{ id: 1, at: arc }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] });
  const timeline = buildFormationTimeline(formations, run.segments);
  const plain = timelineSegments(timeline, 10);
  assert.deepEqual(plain.map((s) => s.kind), ["hold", "gap", "move", "hold"]);
  // 默认只画真正走动的那几秒（见 formationTimelineActive.test.ts）；这里测「完整路线」开关打开时的老做法。
  const full = { fullPaths: true };
  const real = timelineSegments(timeline, 10, trajectories, full);
  assert.deepEqual(real.map((s) => [s.kind, s.start, s.end]), [["hold", 0, 2], ["move", 2, 8], ["hold", 8, 10]]);
  assert.equal(phaseTotals(timeline, 10, trajectories, full).gap, 0);
  assert.equal(phaseTotals(timeline, 10, trajectories).gap, 0, "默认模式也没有空档（走动以外是原地）");
  const moment = stageAtTime(timeline, 5, trajectories, full);
  assert.equal(moment.phase, "move");
  assert.ok(Math.abs(moment.dancers[0].y - 75) < 3, `on the arc: ${moment.dancers[0].y}`);
  assert.ok(moment.moves[0].path && moment.moves[0].path.length > 10, "moves carry the path to draw");
  // 没有轨迹：与原来完全相同。
  assert.deepEqual(stageAtTime(timeline, 5, undefined), stageAtTime(timeline, 5));
  assert.equal(stageAtTime(timeline, 3).phase, "gap");
  // 某人退回直线：他按原来的「最后 3 秒直线换位」走。
  const fallback = new Map([[transitionKey("A", "B"), new Map([[1, { ...trajectories.get(transitionKey("A", "B"))!.get(1)!, fallback: "linear" as const }]])]]);
  assert.deepEqual(stageAtTime(timeline, 3, fallback).dancers[0], stageAtTime(timeline, 3).dancers[0]);
  assert.deepEqual(timelineSegments(timeline, 10, fallback), plain);
});

test("镜像：轨迹 x 翻转，和翻过来的时间线一致", () => {
  const arc = (t: number) => {
    const k = Math.max(0, Math.min(1, (t - 2) / 6));
    return { x: 20 + 60 * k, y: 50 + 25 * Math.sin(Math.PI * k) };
  };
  const { formations, run, trajectories } = scene([{ id: 1, at: arc }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] });
  const timeline = buildFormationTimeline(formations, run.segments);
  const plain = stageAtTime(timeline, 4, trajectories).dancers[0];
  const flipped = stageAtTime(mirrorTimeline(timeline, true), 4, mirrorTrajectories(trajectories, true)).dancers[0];
  assert.ok(Math.abs(flipped.x - (100 - plain.x)) < 1e-6 && Math.abs(flipped.y - plain.y) < 1e-6);
  assert.equal(mirrorTrajectories(trajectories, false), trajectories);
});

test("没有逐帧数据 / 只有一个队形 / 没有站定段：没有轨迹", () => {
  const formations: Formation[] = [
    { formationId: "A", name: "a", videoTime: 1, dancers: [dancer(1, 20, 50)], isAIGenerated: false, isManuallyEdited: false },
    { formationId: "B", name: "b", videoTime: 9, dancers: [dancer(1, 80, 50)], isAIGenerated: false, isManuallyEdited: false },
  ];
  assert.equal(buildTrajectories({ frames: [], segments: [], sampleFps: 10 }, formations, null).size, 0);
});

test("性能：15 人 × 2000 帧全曲 < 150 ms（本机实测，测试里放宽到 600 ms 防抖动）", () => {
  const people = 15;
  const duration = 200;
  const actors: Actor[] = Array.from({ length: people }, (_, i) => ({
    id: i + 1,
    at: (t: number) => ({ x: 10 + 5 * i + 8 * Math.sin(t / 3 + i), y: 30 + 30 * Math.abs(Math.sin(t / 7 + i)) }),
  }));
  const frames = framesOf(actors, duration);
  const formations: Formation[] = [];
  const segments: Array<{ linkedFormationId: string; startTime: number; endTime: number }> = [];
  for (let k = 0; k < 20; k += 1) {
    const start = k * 10;
    const id = `F${k}`;
    formations.push({ formationId: id, name: id, videoTime: start + 1, isAIGenerated: true, isManuallyEdited: false,
      dancers: actors.map((actor) => ({ id: actor.id, name: String(actor.id), ...actor.at(start + 1)! })) });
    segments.push({ linkedFormationId: id, startTime: start, endTime: start + 2 });
  }
  const run = { frames, sampleFps: FPS, segments: segments as AutoFormationAnalysisRun["segments"] };
  buildTrajectories(run, formations, null, { ground: null });
  const started = performance.now();
  const out = buildTrajectories(run, formations, null, { ground: null });
  const elapsed = performance.now() - started;
  console.log(`realTrajectories: 15 人 × ${frames.length} 帧、19 段过渡：${elapsed.toFixed(1)} ms`);
  assert.equal(out.size, 19);
  assert.ok(elapsed < 600, `${elapsed.toFixed(1)} ms`);
});
