/**
 * 派活单 C 单元测试（走位线，src/cv/realTrajectories.ts）：
 * - E1：走位线脚点——两踝都可信且 y 差 < 0.05 框高时 x 取两踝中点、y 取较低的那只；
 * - E2：每个队形一个「实测 → 显示」变换（平移 + 横纵各自缩放），过渡中按时间插值作用在实测路线上，个人残差再线性摊开；
 *   摊开前残差 > 16 格退直线；拟合时站定段没看到的人用原始站位，一个人对不上时去掉他再拟合一次；
 *   两端很久看不到人时用站定段实测站位顶上；
 * - E3：被挡超过 3 秒不再整段退直线，只有看到的帧 < 35% 才退；
 * - E4：leaveAt / arriveAt、transitionActiveWindow。
 * 返工 1：C-R1 缩放夹在 0.67–1.5；C-R2 残差按实测格数比 16；C-R4 默认模式另给 activePoints（1 秒中位数 + 轻平滑，接到显示站位上）。
 * 返工 2：C-R5 每人的走动段（1 秒净速 > 0.5 人高 / 秒，间隔 < 0.5 秒连起来，净位移 < 0.4 人高的丢掉）；
 *   C-R6 activePoints 只在走动段里动（停顿是平的）；C-R7 transitionActiveSpans（并集、合并 < 0.5 秒的间隔、前后各留 0.2 秒）。
 * 每条都实测过「撤掉修正，测试会失败」（撤法和结果见 .workflow/formation-quality/31-backend-result-c.md「测试」）。
 */
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";

import { MOVE_EPSILON, buildFormationTimeline, stageAtTime } from "../src/cv/formationTimeline";
import { MAX_UNITS_PER_BODY } from "../src/cv/groundPlane";
import {
  ACTIVE_PADDING_SECONDS,
  FIT_SCALE_RANGE,
  MAX_ENDPOINT_SHIFT,
  MAX_RESIDUAL_SHIFT,
  MIN_PAUSE_SECONDS,
  NO_ROUTE_MAX_SPEED,
  SHORT_TRANSITION_MIN_SHOWN_SHIFT,
  SHORT_TRANSITION_MOVE_BODY,
  SHORT_TRANSITION_PROGRESS_EDGE,
  SHORT_TRANSITION_SECONDS,
  SHORT_TRANSITION_STAND_NEAR_BODY,
  SHORT_TRANSITION_STAND_NEAR_SHARE,
  SHORT_TRANSITION_STAND_SECONDS,
  SHORT_TRANSITION_STAND_SPREAD_BODY,
  anchoredPath,
  applyTransform,
  buildTrajectories,
  fitStageTransform,
  measuredResidual,
  measuredTrajectory,
  mirrorTrajectories,
  activeRoute,
  moveSegments,
  transitionActiveSpans,
  routeGroundPointOf,
  samplePath,
  transitionActiveWindow,
  transitionKey,
  type TrajectoryPath,
  type TrajectoryPoint,
} from "../src/cv/realTrajectories";
import { formationsForView } from "../src/cv/viewOptions";
import type { Formation, FormationDancer } from "../src/types/formation";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection, NativePosePerson } from "../src/types/nativePose";
import { replayRunOf } from "../tools/replay/replayDance";
import { skipMissing } from "./fixtures/realFixtures";

/* ─── 合成场景：画面 1000×1000、不校准、不估地面（ground: null）→ 舞台坐标 = 像素 ÷ 10；人高 200 像素 ─── */

const FPS = 10;
const H = 200;

type Feet = { left: { x: number; y: number }; right: { x: number; y: number } };
interface Actor { id: number; at: (t: number) => { x: number; y: number; feet?: Feet } | null }

function person(id: number, x: number, y: number, feet?: Feet): NativePosePerson {
  return {
    targetDancerId: id, trackId: `dancer-${id}`, trackingState: "tracked", identityConfidence: 1, confidence: 0.9,
    keypoints: feet ? [
      { name: "left_ankle", x: feet.left.x, y: feet.left.y, score: 0.9 },
      { name: "right_ankle", x: feet.right.x, y: feet.right.y, score: 0.9 },
    ] : [],
    footPoint: { x, y }, bbox: { x1: x - 40, y1: y - H, x2: x + 40, y2: y }, needsReview: false,
  };
}

function framesOf(actors: Actor[], duration = 10): NativePoseFrameDetection[] {
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= duration * FPS; k += 1) {
    const t = Math.round(k * 10) / 100;
    const persons = actors.flatMap((actor) => {
      const p = actor.at(t);
      return p ? [person(actor.id, p.x * 10, p.y * 10, p.feet)] : [];
    });
    frames.push({ timestamp: t, imageSize: { width: 1000, height: 1000 }, persons, needsReview: false });
  }
  return frames;
}

const dancer = (id: number, x: number, y: number): FormationDancer => ({ id, name: String(id), x, y });

/** 队形 A 站定 0–2 秒，过渡 2–8 秒，队形 B 站定 8–10 秒。 */
function scene(actors: Actor[], ends: { a: FormationDancer[]; b: FormationDancer[]; rawA?: FormationDancer[]; rawB?: FormationDancer[] }, useRaw = false) {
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
  const trajectories = buildTrajectories(run, formations, null, { ground: null, useRaw });
  const paths = trajectories.get(transitionKey("A", "B"))!;
  return { frames, formations, run, trajectories, paths, path: (id: number) => paths.get(id)! };
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * Math.max(0, Math.min(1, k));
const near = (p: { x: number; y: number }, x: number, y: number, tol: number) => Math.hypot(p.x - x, p.y - y) <= tol;

/* ─── E1 ─────────────────────────────────────────────────── */

test("E1 routeGroundPointOf：两踝同高取中点（y 取较低的），不同高 / 只有一只 / 没有踝点照旧", () => {
  const level = person(1, 500, 700, { left: { x: 440, y: 698 }, right: { x: 560, y: 700 } });
  assert.deepEqual(routeGroundPointOf(level), { x: 500, y: 700 });
  // y 差 12 像素 ≥ 0.05 × 200 = 10：照旧取较低（y 大）的那只。
  const step = person(1, 500, 700, { left: { x: 440, y: 688 }, right: { x: 560, y: 700 } });
  assert.deepEqual(routeGroundPointOf(step), { x: 560, y: 700 });
  const one = person(1, 500, 700);
  one.keypoints = [{ name: "left_ankle", x: 450, y: 690, score: 0.9 }, { name: "right_ankle", x: 550, y: 690, score: 0.1 }];
  assert.deepEqual(routeGroundPointOf(one), { x: 450, y: 690 });
  assert.deepEqual(routeGroundPointOf(person(1, 500, 700)), { x: 500, y: 700 });
});

test("E1 两脚同高、支撑脚每 0.5 秒换边（左右踝相距 120 像素）：走位线不再被切成串号，原地不动", () => {
  // 原地站在 (50, 50)；两踝 y 只差 2 像素，哪只更低每 5 帧换一次。旧脚点（更低的那只）会在 44 / 56 之间来回跳。
  const flip = (t: number): Feet => {
    const leftLower = Math.floor(Math.round(t * 10) / 5) % 2 === 0;
    return { left: { x: 440, y: leftLower ? 500 : 498 }, right: { x: 560, y: leftLower ? 498 : 500 } };
  };
  const { path } = scene([{ id: 1, at: (t) => ({ x: 50, y: 50, feet: flip(t) }) }], { a: [dancer(1, 50, 50)], b: [dancer(1, 50, 50)] });
  const p = path(1);
  assert.equal(p.fallback, undefined);
  assert.equal(p.points.filter((q) => q.kind === "suspect").length, 0, "no suspect span");
  for (const q of p.points) assert.ok(near(q, 50, 50, 1), `t=${q.t}: ${q.x},${q.y}`);
  // 原地不动的人没有走动区间。
  assert.equal(p.leaveAt, undefined);
  assert.equal(p.arriveAt, undefined);
});

/* ─── E2（返工 1：缩放夹在 0.67–1.5，残差按实测格数） ─────────── */

test("E2 fitStageTransform：恢复范围内的缩放和平移；模板尺度（2.4 / 3.5 倍）夹到 1.5；一个方向几乎没散开时只平移", () => {
  const T = { sx: 1.4, bx: -20, sy: 1.2, by: -8 };
  const measured = [{ x: 40, y: 40 }, { x: 50, y: 34 }, { x: 60, y: 40 }, { x: 45, y: 30 }, { x: 55, y: 32 }];
  const pairs = measured.map((m) => ({ measured: m, shown: applyTransform(T, m) }));
  const fit = fitStageTransform(pairs);
  assert.ok(Math.abs(fit.sx - 1.4) < 1e-9 && Math.abs(fit.sy - 1.2) < 1e-9 && Math.abs(fit.bx + 20) < 1e-6 && Math.abs(fit.by + 8) < 1e-6);
  // 模板尺度：缩放夹到上限 1.5，平移照常按最小二乘（两边均值对齐）。
  const big = measured.map((m) => ({ measured: m, shown: applyTransform({ sx: 2.4, bx: -70, sy: 3.5, by: -80 }, m) }));
  const clamped = fitStageTransform(big);
  assert.equal(clamped.sx, FIT_SCALE_RANGE[1]);
  assert.equal(clamped.sy, FIT_SCALE_RANGE[1]);
  const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length;
  assert.ok(Math.abs(1.5 * mean(measured.map((m) => m.y)) + clamped.by - mean(big.map((p) => p.shown.y))) < 1e-6);
  // 显示站位挤在一起（0.3 倍）：夹到下限 0.67。
  const small = fitStageTransform(measured.map((m) => ({ measured: m, shown: applyTransform({ sx: 0.3, bx: 35, sy: 0.3, by: 40 }, m) })));
  assert.equal(small.sx, FIT_SCALE_RANGE[0]);
  // 一列：左右只散开 0.5 格（标准差 < FIT_MIN_SPREAD），显示站位 x 都是 50 → 左右只平移、不缩放。
  const column = [{ x: 49.5, y: 40 }, { x: 50.5, y: 36 }, { x: 50, y: 32 }].map((m, i) => ({ measured: m, shown: { x: 50, y: 50 - 4 * i } }));
  const colFit = fitStageTransform(column);
  assert.equal(colFit.sx, 1);
  assert.ok(Math.abs(colFit.bx) < 1e-9);
});

test("E2 measuredResidual：残差按实测格数量（横、纵各自除回缩放）", () => {
  const T = { sx: 1.5, bx: 0, sy: 0.75, by: 0 };
  // 变换后 (15, 7.5)，显示 (18, 9)：显示上差 (3, 1.5)，换回实测是 (2, 2)。
  assert.ok(Math.abs(measuredResidual(T, { x: 18, y: 9 }, { x: 10, y: 10 }) - Math.hypot(2, 2)) < 1e-9);
});

test("E2 一个人对不上：去掉他再拟合，其余人仍精确；缩放夹住后一列两头本来就对不上时，不去掉对得上的人把变换拖歪", () => {
  const T = { sx: 1.4, bx: -20, sy: 1.2, by: -8 };
  const measured = [{ x: 40, y: 40 }, { x: 50, y: 34 }, { x: 60, y: 40 }, { x: 45, y: 30 }, { x: 55, y: 32 }];
  const pairs = measured.map((m) => ({ measured: m, shown: applyTransform(T, m) }));
  // 第 5 个人的槽位前后排反了（显示站位多出 +30 格）：去掉他再拟合，其余 4 人仍精确对上。
  const bad = pairs.map((p, i) => (i === 4 ? { ...p, shown: { x: p.shown.x, y: p.shown.y + 30 } } : p));
  const trimmed = fitStageTransform(bad);
  for (const p of bad.slice(0, 4)) {
    const q = applyTransform(trimmed, p.measured);
    assert.ok(near(q, p.shown.x, p.shown.y, 0.5), `others stay exact: ${q.x},${q.y} vs ${p.shown.x},${p.shown.y}`);
  }
  // ITZY 卡 3 一列的实测前后（3、1、4、5、2 号）和一列模板槽位（2 号排错到第二）：
  // 「去掉最差的那个」会去掉对得上的 5 号，前后缩放被拖到 0.9；现在只在确实变好时才去掉，前后缩放仍顶在 1.5。
  const col = [[37.5, 82], [34.3, 50], [29.8, 34], [28, 18], [23.5, 66]].map(([m, d], i) => ({ measured: { x: 50 + i * 0.1, y: m }, shown: { x: 50, y: d } }));
  assert.ok(fitStageTransform(col).sy >= 1.4, `sy ${fitStageTransform(col).sy}`);
});

/** 两人前后对换：实测差 12 格（1 号 44→32、2 号 32→44，4.5–5.5 秒走），显示站位是模板（排距 22 格、横向 24 格）。 */
function swapScene(useRaw = false) {
  const walk = (from: number, to: number) => (t: number) => lerp(from, to, t - 4.5);
  return scene([
    { id: 1, at: (t) => ({ x: 45, y: walk(44, 32)(t) }) },
    { id: 2, at: (t) => ({ x: 55, y: walk(32, 44)(t) }) },
  ], {
    a: [dancer(1, 38, 61), dancer(2, 62, 39)], b: [dancer(1, 38, 39), dancer(2, 62, 61)],
    rawA: [dancer(1, 45, 44), dancer(2, 55, 32)], rawB: [dancer(1, 45, 32), dancer(2, 55, 44)],
  }, useRaw);
}

test("E2 模板站位和实测尺度不同：缩放夹到 1.5，没走时仍贴着站位（残差只剩 2 格），走的那 1 秒按实测时机走", () => {
  const { path } = swapScene();
  const p1 = path(1);
  const p2 = path(2);
  assert.equal(p1.fallback, undefined);
  assert.deepEqual([p1.points[0].x, p1.points[0].y], [38, 61]);
  assert.deepEqual([p1.points[p1.points.length - 1].x, p1.points[p1.points.length - 1].y], [38, 39]);
  // 不用变换（只把端点偏差 17 / 7 格线性摊开）时，3 秒已漂 1.7 格、7 秒还差 1.7 格。
  for (const t of [2.5, 3, 3.5]) assert.ok(near(samplePath(p1, t), 38, 61, 1), `t=${t} ${JSON.stringify(samplePath(p1, t))}`);
  for (const t of [6.5, 7, 7.5]) assert.ok(near(samplePath(p1, t), 38, 39, 1), `t=${t} ${JSON.stringify(samplePath(p1, t))}`);
  assert.ok(near(samplePath(p1, 5), 38, 50, 1.5), `mid ${JSON.stringify(samplePath(p1, 5))}`);
  assert.ok(near(samplePath(p2, 5), 62, 50, 1.5), `mid ${JSON.stringify(samplePath(p2, 5))}`);
});

test("E2 残差门槛按实测格数：缩放 1.5 时显示上差 20 格（实测 13.3 格）照常摊开，缩放 1 时差 20 格退直线；时间线再摊一次仍是 35 格", () => {
  const still: TrajectoryPath = {
    points: Array.from({ length: 61 }, (_, i) => ({ t: 2 + i / 10, x: 50, y: 50, kind: "seen" as const })),
    start: { x: 50, y: 50 }, end: { x: 50, y: 50 },
  };
  const identity = { from: { sx: 1, bx: 0, sy: 1, by: 0 }, to: { sx: 1, bx: 0, sy: 1, by: 0 } };
  const wide = { from: { sx: 1.5, bx: -25, sy: 1.5, by: -25 }, to: { sx: 1.5, bx: -25, sy: 1.5, by: -25 } };
  const ten = anchoredPath(still, { x: 50, y: 60 }, { x: 50, y: 50 }, identity);
  assert.equal(ten.fallback, undefined);
  assert.ok(Math.abs(samplePath(ten, 5).y - 55) < 0.01, "10 格残差沿整段线性摊开");
  assert.ok(MAX_RESIDUAL_SHIFT === 16 && MAX_ENDPOINT_SHIFT === 35);
  assert.equal(anchoredPath(still, { x: 50, y: 70 }, { x: 50, y: 50 }, identity).fallback, "linear");
  assert.equal(anchoredPath(still, { x: 50, y: 70 }, { x: 50, y: 50 }, wide).fallback, undefined);
  assert.equal(anchoredPath(still, { x: 50, y: 76 }, { x: 50, y: 50 }, wide).fallback, "linear");
  // 时间线（原始站位、手动改过）按差值再摊一次：不带变换，门槛仍是 35 格。
  assert.equal(anchoredPath(still, { x: 50, y: 70 }, { x: 50, y: 50 }).fallback, undefined);
  assert.equal(anchoredPath(still, { x: 50, y: 90 }, { x: 50, y: 50 }).fallback, "linear");
});

test("E2 一列里后面的人站定时被挡：拟合用他们的原始站位，变换不至于只剩平移、后面的人不被误判退直线", () => {
  // 4 人一列，实测前后 40 / 29 / 18 / 7（隔开 11 格，人框只挡一半，过渡里看得到），显示站位 82 / 65.5 / 49 / 32.5（1.5 倍）。
  // 站定 0–2 秒、8–10 秒只看得到 1 号，其余 3–8 秒才露面、原地不动。只用 1 号拟合就只能平移：4 号差 16.5 格退直线。
  const ys = [40, 29, 18, 7];
  const actors: Actor[] = ys.map((y, i) => ({ id: i + 1, at: (t: number) => (i === 0 || (t >= 3 && t < 8) ? { x: 50, y } : null) }));
  const shown = ys.map((_, i) => dancer(i + 1, 50, 82 - 16.5 * i));
  const raw = ys.map((y, i) => dancer(i + 1, 50, y));
  const { paths } = scene(actors, { a: shown, b: shown, rawA: raw, rawB: raw });
  for (const id of [1, 2, 3, 4]) {
    const p = paths.get(id)!;
    assert.equal(p.fallback, undefined, `#${id} not linear`);
    for (const q of p.points) assert.ok(near(q, 50, 82 - 16.5 * (id - 1), 1), `#${id} t=${q.t}: ${q.x},${q.y}`);
  }
});

test("E2 过渡开头很久看不到人：顶上的是站定段实测站位（和走位线同一套坐标），不是原始站位", () => {
  // 1 号一直站在 (20, 50)，过渡开头 2–3.5 秒被挡（2.0 秒那一帧也没看到）。原始站位记成 (30, 50)（例如髋中点 / 推断偏了 10 格）。
  const { path } = scene([{ id: 1, at: (t) => (t >= 2 && t < 3.5 ? null : { x: 20, y: 50 }) }], {
    a: [dancer(1, 20, 50)], b: [dancer(1, 20, 50)], rawA: [dancer(1, 30, 50)], rawB: [dancer(1, 20, 50)],
  });
  const p = path(1);
  assert.equal(p.fallback, undefined);
  for (const q of p.points) assert.ok(near(q, 20, 50, 1), `t=${q.t}: ${q.x},${q.y}`);
});

test("E2 原始站位视图、镜像照常配合：时间线按差值再摊一次端点对得上（activePoints 也跟着摊）；useRaw 时路线就是实测", () => {
  const { formations, run, trajectories } = swapScene();
  // 「原始站位」视图：时间线的端点换成原始站位，轨迹仍是按标准站位算的那份，按差值再摊一次。
  const rawView = formations.map((f) => ({ ...f, dancers: f.rawDancers! }));
  const timeline = buildFormationTimeline(rawView, run.segments);
  const atStart = stageAtTime(timeline, 2.001, trajectories).dancers.find((d) => d.id === 1)!;
  const atEnd = stageAtTime(timeline, 7.999, trajectories).dancers.find((d) => d.id === 1)!;
  assert.ok(near(atStart, 45, 44, 0.1) && near(atEnd, 45, 32, 0.1), `${JSON.stringify(atStart)} ${JSON.stringify(atEnd)}`);
  const plain = trajectories.get(transitionKey("A", "B"))!.get(1)!;
  const moved = anchoredPath(plain, { x: 45, y: 44 }, { x: 45, y: 32 });
  assert.deepEqual([moved.activePoints![0].x, moved.activePoints![0].y], [45, 44]);
  const lastActive = moved.activePoints![moved.activePoints!.length - 1];
  assert.deepEqual([lastActive.x, lastActive.y], [45, 32]);
  assert.equal(moved.leaveAt, plain.leaveAt);
  assert.equal(moved.arriveAt, plain.arriveAt);
  assert.ok(plain.moves && plain.moves.length === 1);
  assert.deepEqual(moved.moves, plain.moves);
  // 按原始站位直接算（useRaw）：路线就是实测（45, 44 → 32）。
  const raw = swapScene(true).path(1);
  assert.ok(near(samplePath(raw, 3), 45, 44, 0.3) && near(samplePath(raw, 5), 45, 38, 0.5) && near(samplePath(raw, 7), 45, 32, 0.3));
  // 镜像：x 翻转（activePoints 也翻），走动区间不变。
  const flipped = mirrorTrajectories(trajectories, true).get(transitionKey("A", "B"))!.get(1)!;
  assert.equal(flipped.points[10].x, 100 - plain.points[10].x);
  assert.equal(flipped.activePoints![3].x, 100 - plain.activePoints![3].x);
  assert.equal(flipped.leaveAt, plain.leaveAt);
  assert.equal(flipped.arriveAt, plain.arriveAt);
});

// 审查第 1 轮必须改 1：同步播放页开「原始站位」时，轨迹和时间线用同一套端点（formationsForView 之后的队形）。
// 原先轨迹固定按标准队形算，切原始站位后：完整路线下端点差被线性摊进等待区（站在原地的人漂），差超过 35 格真走位退直线。
test("审查 1-必须改 1：原始站位视图下轨迹按原始站位算——默认 / 完整路线下站在原地的人都不漂，真走位不退直线", () => {
  const { formations, run, trajectories: templateBuilt } = swapScene();
  const rawView = formationsForView(formations, true);
  const timeline = buildFormationTimeline(rawView, run.segments);
  const trajectories = buildTrajectories(run, rawView, null, { ground: null });
  const key = transitionKey("A", "B");
  assert.equal(trajectories.get(key)!.get(1)!.fallback, undefined);
  const at = (t: number, fullPaths: boolean, map = trajectories) => stageAtTime(timeline, t, map, { fullPaths }).dancers.find((d) => d.id === 1)!;
  for (const fullPaths of [false, true]) {
    // 1 号 2–4.5 秒站在 (45, 44)，5.5–8 秒站在 (45, 32)；4.5–5.5 秒走。
    for (const t of [2.5, 3.5, 4.4]) assert.ok(near(at(t, fullPaths), 45, 44, 0.5), `full=${fullPaths} t=${t} ${JSON.stringify(at(t, fullPaths))}`);
    for (const t of [5.6, 6.5, 7.5]) assert.ok(near(at(t, fullPaths), 45, 32, 0.5), `full=${fullPaths} t=${t} ${JSON.stringify(at(t, fullPaths))}`);
    assert.ok(near(at(5, fullPaths), 45, 38, 1.5), `full=${fullPaths} mid ${JSON.stringify(at(5, fullPaths))}`);
  }
  // 旧做法（按标准队形算的轨迹配原始站位的时间线）：完整路线下 4.4 秒站在原地的 1 号漂出 3 格（审查原文 y ≈ 47.2）。
  assert.ok(Math.abs(at(4.4, true, templateBuilt).y - 44) > 2, `old drift ${JSON.stringify(at(4.4, true, templateBuilt))}`);

  // 标准队形和原始站位差 50 格（> 35）：按标准队形算的轨迹在原始站位视图下只能退直线；按原始站位算的保留真实走位。
  const far = scene([
    { id: 1, at: (t) => ({ x: lerp(30, 70, t - 4.5), y: 30 }) },
    { id: 2, at: () => ({ x: 50, y: 20 }) },
  ], {
    a: [dancer(1, 30, 80), dancer(2, 50, 70)], b: [dancer(1, 70, 80), dancer(2, 50, 70)],
    rawA: [dancer(1, 30, 30), dancer(2, 50, 20)], rawB: [dancer(1, 70, 30), dancer(2, 50, 20)],
  });
  assert.equal(far.path(1).fallback, undefined, "template view keeps the real path");
  assert.equal(anchoredPath(far.path(1), { x: 30, y: 30 }, { x: 70, y: 30 }).fallback, "linear", "old: re-anchoring 50 units falls back");
  const farRaw = formationsForView(far.formations, true);
  const farPath = buildTrajectories(far.run, farRaw, null, { ground: null }).get(key)!.get(1)!;
  assert.equal(farPath.fallback, undefined, "new: built on the raw positions, the real path stays");
  for (const t of [3, 4]) assert.ok(near(samplePath(farPath, t), 30, 30, 0.5), `t=${t} ${JSON.stringify(samplePath(farPath, t))}`);
  assert.ok(near(samplePath(farPath, 5), 50, 30, 1.5), `mid ${JSON.stringify(samplePath(farPath, 5))}`);
});

/* ─── E3 ─────────────────────────────────────────────────── */

test("E3 被挡 3.5 秒（看到的帧仍 ≥ 35%）：不再整段退直线，看得见的部分原样保留，被挡的部分平滑补上、标 filled", () => {
  const straight = (t: number) => ({ x: lerp(20, 80, (t - 2) / 6), y: 50 });
  const holed = (t: number) => (t > 3.6 && t < 7.1 ? null : straight(t));
  const { path } = scene([{ id: 1, at: holed }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] });
  const p = path(1);
  assert.equal(p.fallback, undefined);
  const filled = p.points.filter((q) => q.kind === "filled");
  assert.ok(filled.length >= 30 && filled.every((q) => q.t > 3.6 && q.t < 7.1), `filled ${filled.length}`);
  for (const q of p.points.filter((q) => q.kind === "seen")) assert.ok(near(q, straight(q.t).x, 50, 1.5), `seen kept at t=${q.t}`);
  for (const q of filled) assert.ok(Math.abs(q.y - 50) < 1 && q.x > 30 && q.x < 72, `smooth fill t=${q.t}: ${q.x}`);
  const steps = p.points.slice(1).map((q, i) => Math.hypot(q.x - p.points[i].x, q.y - p.points[i].y));
  assert.ok(Math.max(...steps) < 3, `no jump ${Math.max(...steps)}`);
});

test("E3 看到的帧 < 35%：仍整段退直线", () => {
  const straight = (t: number) => ({ x: lerp(20, 80, (t - 2) / 6), y: 50 });
  const { path } = scene([{ id: 1, at: (t) => (t > 3 && t < 7.1 ? null : straight(t)) }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] });
  assert.equal(path(1).fallback, "linear");
  assert.equal(path(1).leaveAt, undefined);
});

/* ─── E4：走动段（返工 2 C-R5）、全组走动时段（C-R7）、activePoints（C-R4 / C-R6） ─────────── */

const pt = (t: number, x: number, y: number): TrajectoryPoint => ({ t, x, y, kind: "seen" });
const series = (fx: (t: number) => number, fy: (t: number) => number = () => 0, t0 = 2, t1 = 8) =>
  Array.from({ length: Math.round((t1 - t0) * 10) + 1 }, (_, i) => { const t = Math.round((t0 + i / 10) * 100) / 100; return pt(t, fx(t), fy(t)); });
const near01 = (a: number, b: number) => Math.abs(a - b) <= 0.15;

test("C-R5 moveSegments：1 秒走 1 人高算一段（1 秒净速 > 0.5 人高 / 秒）；走得太慢（0.4 人高 / 秒）不算", () => {
  const moves = moveSegments(series((t) => lerp(0, 16, t - 4)), MAX_UNITS_PER_BODY);
  assert.equal(moves.length, 1, JSON.stringify(moves));
  assert.ok(near01(moves[0].start, 4.1) && near01(moves[0].end, 4.9), JSON.stringify(moves));
  // 2.5 秒挪 1 人高（0.4 人高 / 秒，原地慢慢漂）：不算走动。
  assert.deepEqual(moveSegments(series((t) => lerp(0, 16, (t - 4) / 2.5)), MAX_UNITS_PER_BODY), []);
});

test("C-R5 moveSegments：走—原地跳 2 秒—再走，是两段；走出去又回来（中间停住）也是两段，不因净位移为零漏掉", () => {
  // 3–4 秒走 16 格，4–6 秒原地跳（脚点 ±3 格乱晃），6–7 秒再走 16 格。
  const jitter = (t: number) => (Math.round(t * 10) % 3 === 0 ? 3 : Math.round(t * 10) % 3 === 1 ? -3 : 0);
  const two = moveSegments(series((t) => (t < 3 ? 0 : t < 4 ? 16 * (t - 3) : t < 6 ? 16 + jitter(t) : t < 7 ? 16 + 16 * (t - 6) : 32)), MAX_UNITS_PER_BODY);
  assert.equal(two.length, 2, JSON.stringify(two));
  assert.ok(two[0].end < 4.3 && two[1].start > 5.7, JSON.stringify(two));
  // 出去 1 人高（3–3.8 秒），外面待到 5.5 秒，再回来（5.5–6.3 秒）：首尾净位移为零，但两段各自都算。
  const out = (t: number) => (t < 3 ? 0 : t < 3.8 ? 20 * (t - 3) : t < 5.5 ? 16 : t < 6.3 ? 16 - 20 * (t - 5.5) : 0);
  assert.equal(moveSegments(series(out), MAX_UNITS_PER_BODY).length, 2);
});

test("C-R5 moveSegments：间隔 < 0.5 秒的走动帧连成一段；净位移 < 0.4 人高的段丢掉（原地晃一下）", () => {
  // 1.5 人高 / 秒走 16 格，停 0.68 秒，再走 16 格：中间有几帧 1 秒净速不够（不算在走），但走动帧之间的间隔不到 0.5 秒，连成一段。
  const w = 16 / 24;
  const joined = moveSegments(series((t) => (t < 3 ? 0 : t < 3 + w ? 24 * (t - 3) : t < 3.68 + w ? 16 : t < 3.68 + 2 * w ? 16 + 24 * (t - 3.68 - w) : 32)), MAX_UNITS_PER_BODY);
  assert.equal(joined.length, 1, JSON.stringify(joined));
  // 往前冲 0.5 秒 20 格又马上冲回来：中间几帧 1 秒净速过了，但这一段首尾净位移不到 0.4 人高，算原地晃。
  const lunge = (t: number) => (t < 4 ? 0 : t < 4.5 ? 40 * (t - 4) : t < 5 ? 20 - 40 * (t - 4.5) : 0);
  assert.deepEqual(moveSegments(series(lunge), MAX_UNITS_PER_BODY), []);
  // 4–5 秒真走 16 格，5.5–5.6 秒脚点闪到 20 格外两帧：1 秒中位数压掉这一下，走动段不被拖长到 5 秒以后。
  const glitch = (t: number) => (t < 4 ? 0 : t < 5 ? 16 * (t - 4) : 16) + (t >= 5.45 && t <= 5.65 ? 20 : 0);
  const withGlitch = moveSegments(series(glitch), MAX_UNITS_PER_BODY);
  assert.ok(withGlitch.length === 1 && withGlitch[0].end <= 5, JSON.stringify(withGlitch));
  // 一直站着、脚点抖 ±2 格；3 帧闪到 20 格外：都不算。
  assert.deepEqual(moveSegments(series((t) => (Math.round(t * 10) % 2 ? 2 : -2)), MAX_UNITS_PER_BODY), []);
  assert.deepEqual(moveSegments(series((t) => (t >= 4.95 && t <= 5.25 ? 20 : 0)), MAX_UNITS_PER_BODY), []);
});

test("C-R7 transitionActiveSpans：全组走动段的并集，间隔 < 0.5 秒合并，每段前后各留 0.2 秒、夹在过渡里；退直线的不算；transitionActiveWindow = 第一段开始到最后一段结束", () => {
  const base = { points: [pt(10, 0, 0), pt(20, 0, 0)], start: { x: 0, y: 0 }, end: { x: 0, y: 0 } };
  const paths = new Map<number, TrajectoryPath>([
    [1, { ...base, moves: [{ start: 11, end: 12 }, { start: 15, end: 16 }], leaveAt: 11, arriveAt: 16 }],
    [2, { ...base, moves: [{ start: 12.45, end: 13 }], leaveAt: 12.45, arriveAt: 13 }],
    [3, { ...base, moves: [{ start: 17, end: 19.9 }], leaveAt: 17, arriveAt: 19.9 }],
    [4, { ...base, fallback: "linear", moves: [{ start: 13.5, end: 14.5 }], leaveAt: 13.5, arriveAt: 14.5 }],
  ]);
  const pad = ACTIVE_PADDING_SECONDS;
  assert.equal(pad, 0.2);
  // 2 号自己只走 0.55 秒（12.45–13）：时间线让他用 1 秒走完（12.225–13.225），审查第 2 轮 A4 起这一秒也包进走动时段，第一段结尾是 13.225 不是 13.2。
  assert.deepEqual(transitionActiveSpans(paths, 10, 20), [{ start: 11 - pad, end: 13.225 }, { start: 15 - pad, end: 16 + pad }, { start: 17 - pad, end: 20 }]);
  assert.deepEqual(transitionActiveWindow(paths, 10, 20), { start: 11 - pad, end: 20 });
  // 没有任何人有走动段：空数组 / null。只有 leaveAt / arriveAt 的旧路线按一段算。
  assert.deepEqual(transitionActiveSpans(new Map([[1, base], [4, paths.get(4)!]]), 10, 20), []);
  assert.equal(transitionActiveWindow(new Map([[1, base]]), 10, 20), null);
  assert.deepEqual(transitionActiveSpans(new Map([[1, { ...base, leaveAt: 12, arriveAt: 14 }]]), 10, 20), [{ start: 12 - pad, end: 14 + pad }]);
});

test("审查 2-A4：自己的走动不足 1 秒的人，扩成的那一秒包进全组走动时段（以中点为中心，碰到过渡一头就往另一头挪）；够 1 秒的照旧只留 0.2 秒", () => {
  const base = { points: [pt(10, 0, 0), pt(20, 0, 0)], start: { x: 0, y: 0 }, end: { x: 0, y: 0 } };
  const one = (moves: Array<{ start: number; end: number }>) => new Map<number, TrajectoryPath>([[1, { ...base, moves }]]);
  // 只留 0.2 秒是 [14.8, 15.5]，时间线却让他在 [14.65, 15.65] 里走：扩出去的 0.15 秒原来落在「原地」上。
  assert.deepEqual(transitionActiveSpans(one([{ start: 15, end: 15.3 }]), 10, 20), [{ start: 14.65, end: 15.65 }]);
  assert.deepEqual(transitionActiveSpans(one([{ start: 10.1, end: 10.3 }]), 10, 20), [{ start: 10, end: 11 }], "贴着开头往后扩");
  assert.deepEqual(transitionActiveSpans(one([{ start: 19.7, end: 19.9 }]), 10, 20), [{ start: 19, end: 20 }], "贴着结尾往前扩");
  // 走动区间按第一段开始到最后一段结束算：两段合起来够 1 秒的不扩。
  assert.deepEqual(transitionActiveSpans(one([{ start: 12, end: 12.2 }, { start: 13, end: 13.2 }]), 10, 20),
    [{ start: 11.8, end: 12.4 }, { start: 12.8, end: 13.4 }]);
  assert.deepEqual(transitionActiveSpans(one([{ start: 12, end: 14 }]), 10, 20), [{ start: 11.8, end: 14.2 }]);
});

test("C-R6 activePoints 只在走动段里动：两次走动中间原地跳 2 秒，这 2 秒是平的、不画晃动；下一段从停住的地方接上不跳；首末点是站位", () => {
  // 3–4 秒从 (20,50) 走到 (40,50)，4–6 秒原地跳（±3 格乱晃，还慢慢漂了 6 格），6–7 秒走到 (60,50)。
  const jitter = (t: number) => (Math.round(t * 10) % 3 === 0 ? 3 : Math.round(t * 10) % 3 === 1 ? -3 : 0);
  const x = (t: number) => (t < 3 ? 20 : t < 4 ? 20 + 20 * (t - 3) : t < 6 ? 40 + 3 * (t - 4) : t < 7 ? 46 + 14 * (t - 6) : 60);
  const y = (t: number) => (t >= 4 && t < 6 ? 50 + jitter(t) : 50);
  const { path, paths } = scene([{ id: 1, at: (t) => ({ x: x(t), y: y(t) }) }], { a: [dancer(1, 20, 50)], b: [dancer(1, 60, 50)] });
  const p = path(1);
  assert.equal(p.moves!.length, 2, JSON.stringify(p.moves));
  const active = p.activePoints!;
  assert.deepEqual([active[0].x, active[0].y], [20, 50]);
  assert.deepEqual([active[active.length - 1].x, active[active.length - 1].y], [60, 50]);
  const pause = active.filter((q) => q.t > p.moves![0].end + 1e-6 && q.t < p.moves![1].start - 1e-6);
  assert.ok(pause.length >= 10, `pause ${pause.length}`);
  for (const q of pause) assert.ok(q.x === pause[0].x && q.y === pause[0].y, `flat pause t=${q.t}: ${q.x},${q.y} vs ${pause[0].x},${pause[0].y}`);
  const steps = active.slice(1).map((q, i) => Math.hypot(q.x - active[i].x, q.y - active[i].y));
  assert.ok(Math.max(...steps) < 4, `no jump ${Math.max(...steps)}`);
  assert.deepEqual(transitionActiveSpans(paths, 2, 8).length, 2);
  // 站位和实测差几格（残差 (0, ±5)）：残差只在走动段里摊，停顿时不漂；时间线按差值再摊一次时也一样。
  const flat = (pts: TrajectoryPoint[]) => {
    const inPause = pts.filter((q) => q.t > p.moves![0].end + 1e-6 && q.t < p.moves![1].start - 1e-6);
    return Math.max(...inPause.map((q) => Math.hypot(q.x - inPause[0].x, q.y - inPause[0].y)));
  };
  const identity = { from: { sx: 1, bx: 0, sy: 1, by: 0 }, to: { sx: 1, bx: 0, sy: 1, by: 0 } };
  const measured = { points: p.points, start: p.start, end: p.end };
  const shifted = activeRoute(measured, p.moves!, { x: 20, y: 55 }, { x: 60, y: 45 }, identity)!;
  assert.ok(flat(shifted) < 1e-6, `pause drifts ${flat(shifted)}`);
  const reanchored = anchoredPath(p, { x: 20, y: 55 }, { x: 60, y: 45 }).activePoints!;
  assert.ok(flat(reanchored) < 1e-6, `pause drifts after re-anchor ${flat(reanchored)}`);
});

test("C-R4 activePoints：只覆盖 [leaveAt, arriveAt]、首点 = 起点站位、末点 = 终点站位，1 秒中位数压掉走动中的一下晃动；points 仍是完整路线", () => {
  // 2–4 秒站在 (20, 50)，4–6 秒走到 (60, 50)，6–8 秒站着；走到一半 4.8–5.1 秒脚点往前闪 4 格（4 帧，3 帧中位数 + 5 帧平滑去不掉）。
  const wobble = (t: number) => (t >= 4.75 && t <= 5.15 ? 4 : 0);
  const { path, paths } = scene([{ id: 1, at: (t) => ({ x: lerp(20, 60, (t - 4) / 2), y: 50 + wobble(t) }) }], {
    a: [dancer(1, 20, 50)], b: [dancer(1, 60, 50)],
  });
  const p = path(1);
  assert.equal(p.points[0].t, 2);
  assert.equal(p.points[p.points.length - 1].t, 8);
  const active = p.activePoints!;
  assert.ok(active.length > 10, `active ${active.length}`);
  assert.equal(active[0].t, p.leaveAt);
  assert.equal(active[active.length - 1].t, p.arriveAt);
  // 4–6 秒走 40 格（1.25 人高 / 秒）：1 秒净速窗口前后各 0.5 秒，检出的走动段约 3.9–6.1。
  assert.ok(p.leaveAt! >= 3.8 && p.leaveAt! <= 4.2 && p.arriveAt! >= 5.8 && p.arriveAt! <= 6.2, `${p.leaveAt}–${p.arriveAt}`);
  assert.deepEqual([active[0].x, active[0].y], [20, 50]);
  assert.deepEqual([active[active.length - 1].x, active[active.length - 1].y], [60, 50]);
  const wobbleOf = (pts: TrajectoryPoint[]) => Math.max(...pts.map((q) => Math.abs(q.y - 50)));
  // 完整路线（3 帧中位数 + 5 帧平滑）留着这一下；activePoints 再做 1 秒中位数 + 轻平滑，压到一半以下。
  assert.ok(wobbleOf(p.points) > 2, `full route keeps the bump ${wobbleOf(p.points)}`);
  assert.ok(wobbleOf(active) < 0.5 * wobbleOf(p.points), `active bump ${wobbleOf(active)} vs full ${wobbleOf(p.points)}`);
  const window = transitionActiveWindow(paths, 2, 8)!;
  assert.ok(Math.abs(window.start - (p.leaveAt! - ACTIVE_PADDING_SECONDS)) < 1e-6 && Math.abs(window.end - (p.arriveAt! + ACTIVE_PADDING_SECONDS)) < 1e-6);
});

/** 过渡只有 t0–t1（站定 0–t0、t1–t1+2）：短过渡用。 */
function shortScene(actors: Actor[], t0: number, t1: number, a: FormationDancer[], b: FormationDancer[]) {
  const frames = framesOf(actors, t1 + 2);
  const formations: Formation[] = [
    { formationId: "A", name: "队形 1", videoTime: t0 / 2, dancers: a, isAIGenerated: true, isManuallyEdited: false },
    { formationId: "B", name: "队形 2", videoTime: t1 + 1, dancers: b, isAIGenerated: true, isManuallyEdited: false },
  ];
  const run: Pick<AutoFormationAnalysisRun, "frames" | "segments" | "sampleFps"> = {
    frames, sampleFps: FPS,
    segments: [
      { linkedFormationId: "A", startTime: 0, endTime: t0 },
      { linkedFormationId: "B", startTime: t1, endTime: t1 + 2 },
    ] as AutoFormationAnalysisRun["segments"],
  };
  const paths = buildTrajectories(run, formations, null, { ground: null }).get(transitionKey("A", "B"))!;
  return { formations, run, paths, path: (id: number) => paths.get(id)! };
}

test("审查 1-S8：短过渡（< 3 秒）算不出走动段、起止实测位移 ≥ 0.5 人高、显示站位也动了：算他一段走动，时间线按它换位", () => {
  assert.equal(SHORT_TRANSITION_SECONDS, 3);
  assert.equal(SHORT_TRANSITION_MOVE_BODY, 0.5);
  // 2.0–3.2 秒（1.2 秒）1 号匀速走 15 格（< 1 人高 / 秒 × 1 秒窗口算不出来）；2 号只挪 4 格（< 8 格）；3 号原地。
  const walk = (from: number, to: number) => (t: number) => ({ x: lerp(from, to, (t - 2) / 1.2), y: 50 });
  const { path, paths, formations, run } = shortScene([
    { id: 1, at: walk(20, 35) }, { id: 2, at: walk(60, 64) }, { id: 3, at: () => ({ x: 80, y: 30 }) },
  ], 2, 3.2, [dancer(1, 20, 50), dancer(2, 60, 50), dancer(3, 80, 30)], [dancer(1, 35, 50), dancer(2, 64, 50), dancer(3, 80, 30)]);
  const p1 = path(1);
  assert.equal(moveSegments(p1.points, MAX_UNITS_PER_BODY).length, 0, "前提：1 秒净速算不出走动段");
  assert.equal(p1.moves?.length, 1, JSON.stringify(p1.moves));
  assert.ok(p1.moves![0].start >= 2 && p1.moves![0].end <= 3.2 && p1.moves![0].end > p1.moves![0].start, JSON.stringify(p1.moves));
  assert.equal(p1.leaveAt, p1.moves![0].start);
  assert.equal(p1.arriveAt, p1.moves![0].end);
  const active = p1.activePoints!;
  assert.deepEqual([active[0].t, active[active.length - 1].t], [p1.leaveAt, p1.arriveAt]);
  assert.deepEqual([active[0].x, active[0].y, active[active.length - 1].x, active[active.length - 1].y], [20, 50, 35, 50], "首末点是站位");
  assert.ok(near(samplePath(p1, 2.6), 27.5, 50, 1), JSON.stringify(samplePath(p1, 2.6)));
  assert.equal(path(2).moves, undefined, "只挪 4 格（< 0.5 人高）不算");
  assert.equal(path(3).moves, undefined);
  // 时间线：这段过渡有走动时段（不再退回「最后 3 秒直线」），1 号按实测走。
  assert.ok(transitionActiveSpans(paths, 2, 3.2).length > 0);
  const timeline = buildFormationTimeline(formations, run.segments);
  const mid = stageAtTime(timeline, 2.6, new Map([[transitionKey("A", "B"), paths]]));
  assert.equal(mid.phase, "move");
  assert.ok(near(mid.dancers.find((d) => d.id === 1)!, 27.5, 50, 1.5), JSON.stringify(mid.dancers.find((d) => d.id === 1)));

  // 长过渡同样按实际位移截出走动段。
  const slow = scene([{ id: 1, at: (t) => ({ x: lerp(20, 28, (t - 2) / 6), y: 50 }) }], { a: [dancer(1, 20, 50)], b: [dancer(1, 28, 50)] });
  assert.equal(slow.path(1).moves?.length, 1);
});

test("审查 2-A1（D0）：S8 还要两个队形里这个人的显示站位动了（> 4 格）、且实测首尾位移方向和显示位移一致", () => {
  assert.equal(SHORT_TRANSITION_MIN_SHOWN_SHIFT, 4);
  assert.equal(SHORT_TRANSITION_MIN_SHOWN_SHIFT, MOVE_EPSILON, "和时间线画线的门槛同值");
  const short = (actors: Actor[], a: FormationDancer[], b: FormationDancer[]) => {
    const s = shortScene(actors, 2, 3.2, a, b);
    const timeline = buildFormationTimeline(s.formations, s.run.segments);
    return { ...s, timeline, trajectories: new Map([[transitionKey("A", "B"), s.paths]]) };
  };
  // 实测路线（还没接到站位）的首尾差：画面 1000×1000、不校准 → 舞台坐标 = 像素 ÷ 10。
  const firstLast = (s: { run: { frames: NativePoseFrameDetection[] } }, id: number) => {
    const m = measuredTrajectory(s.run.frames, id, 2, 3.2, 0.1, (x, y) => ({ x: x / 10, y: y / 10 }), { width: 1000, height: 1000 }, { x: 0, y: 0 }, { x: 0, y: 0 },
      MAX_UNITS_PER_BODY);
    return Math.hypot(m.end.x - m.start.x, m.end.y - m.start.y);
  };
  // ① 前后队形站位相同、原地站着，过渡首帧和末帧脚点各往两边偏 5 格（实测首尾差 10 格 ≥ 0.5 人高）：不算走动。
  const glitch = short([{ id: 1, at: (t) => ({ x: Math.abs(t - 2) < 1e-6 ? 45 : Math.abs(t - 3.2) < 1e-6 ? 55 : 50, y: 50 }) }],
    [dancer(1, 50, 50)], [dancer(1, 50, 50)]);
  assert.ok(firstLast(glitch, 1) >= 8, `前提：实测首尾差 ${firstLast(glitch, 1)} 格`);
  assert.equal(glitch.path(1).moves, undefined, "前后站位一样的人不算 S8");
  assert.equal(glitch.path(1).activePoints, undefined);
  assert.deepEqual(transitionActiveSpans(glitch.paths, 2, 3.2), [], "整段过渡不再被标成换位中");
  assert.deepEqual(stageAtTime(glitch.timeline, 2.6, glitch.trajectories).moves, [], "不画线");
  // ② 两人站着相距 8.5 格（> 0.5 人高），过渡最后一帧编号对调：两人实测首尾都差 8.5 格，但显示站位都没动。
  const swap = short([
    { id: 1, at: (t) => ({ x: Math.abs(t - 3.2) < 1e-6 ? 54.25 : 45.75, y: 50 }) },
    { id: 2, at: (t) => ({ x: Math.abs(t - 3.2) < 1e-6 ? 45.75 : 54.25, y: 50 }) },
  ], [dancer(1, 45.75, 50), dancer(2, 54.25, 50)], [dancer(1, 45.75, 50), dancer(2, 54.25, 50)]);
  for (const id of [1, 2]) {
    assert.ok(firstLast(swap, id) >= 8, `前提：${id} 号实测首尾差 ${firstLast(swap, id)} 格`);
    assert.equal(swap.path(id).moves, undefined, `${id} 号不算 S8`);
  }
  assert.deepEqual(stageAtTime(swap.timeline, 3.1, swap.trajectories).moves, [], "圆点不往外漂、不画线");
  // ③ 显示站位往右挪 6 格，实测却往左走了 9 格（方向相反）：不算。
  const opposite = short([{ id: 1, at: (t) => ({ x: lerp(50, 41, (t - 2) / 1.2), y: 50 }) }], [dancer(1, 50, 50)], [dancer(1, 56, 50)]);
  assert.ok(firstLast(opposite, 1) >= 8);
  assert.equal(opposite.path(1).moves, undefined, "实测和显示方向相反不算");
  // ④ 显示站位只往右挪 3 格（不到一个圆点半径，Ditto 未命名编舞(3) T10 4 号那种显示位移 4.0 的），实测同方向走了 9 格：不算。
  const small = short([{ id: 1, at: (t) => ({ x: lerp(50, 59, (t - 2) / 1.2), y: 50 }) }], [dancer(1, 50, 50)], [dancer(1, 53, 50)]);
  assert.ok(firstLast(small, 1) >= 8);
  assert.equal(small.path(1).moves, undefined, "显示站位几乎没动不算");
  // ⑤ 收尾 F3：显示位移正好 4 格（= MOVE_EPSILON；Ditto 未命名编舞(3) T10 4 号就是 (0, 4.0)），实测同方向走 9 格：也不算（门槛是 > 4，不是 ≥ 4）。
  const edge = short([{ id: 1, at: (t) => ({ x: 50, y: lerp(50, 59, (t - 2) / 1.2) }) }], [dancer(1, 50, 50)], [dancer(1, 50, 54)]);
  assert.ok(firstLast(edge, 1) >= 8);
  assert.equal(edge.path(1).moves, undefined, "显示位移正好 4 格不算");
  const over = short([{ id: 1, at: (t) => ({ x: 50, y: lerp(50, 59, (t - 2) / 1.2) }) }], [dancer(1, 50, 50)], [dancer(1, 50, 54.5)]);
  assert.equal(over.path(1).moves?.length, 1, "对照：4.5 格（> 4）照样算");
  // 对照：同样往右挪 6 格、实测也往右走了 9 格：算 S8。
  const same = short([{ id: 1, at: (t) => ({ x: lerp(50, 59, (t - 2) / 1.2), y: 50 }) }], [dancer(1, 50, 50)], [dancer(1, 56, 50)]);
  assert.equal(same.path(1).moves?.length, 1, JSON.stringify(same.path(1).moves));
});

test("审查 2-A2（S14）/ 收尾 F1：S8 的走动段取这个人自己离开和到达的时刻（投影进度 10%–90%），不是整段过渡，也不只是中间一小段；全组的「未换位 / 已到位」留着", () => {
  assert.equal(SHORT_TRANSITION_PROGRESS_EDGE, 0.1);
  // 过渡 2.0–3.8 秒（1.8 秒）：1 号先站 0.4 秒，2.4–3.6 秒每秒走 7 格（1 秒净速 < 0.5 人高 / 秒，算不出走动段）走到 28.4，再站 0.2 秒。
  const x = (t: number) => (t <= 2.4 ? 20 : t >= 3.6 ? 28.4 : 20 + 7 * (t - 2.4));
  const { path, paths, formations, run } = shortScene([{ id: 1, at: (t) => ({ x: x(t), y: 50 }) }], 2, 3.8, [dancer(1, 20, 50)], [dancer(1, 28.4, 50)]);
  const p = path(1);
  assert.equal(moveSegments(p.points, MAX_UNITS_PER_BODY).length, 0, "前提：1 秒净速算不出走动段");
  assert.equal(p.moves?.length, 1, JSON.stringify(p.moves));
  const own = p.moves![0];
  assert.ok(own.start >= 2.4 && own.end <= 3.6 && own.end > own.start, `走动段落在真正走的那几秒里：${JSON.stringify(own)}`);
  // 收尾 F1：进度 10%–90% 约 0.96 秒；原来 0.3 人高的圈（起止只差 0.53 人高，封顶到 0.45 倍）只截到中间 0.1–0.2 秒。
  assert.ok(own.end - own.start >= 0.8, `走动段不只是中间一小段：${JSON.stringify(own)}`);
  assert.ok(p.activePoints!.length >= 9, `路线 ${p.activePoints!.length} 点`);
  assert.deepEqual([p.leaveAt, p.arriveAt], [own.start, own.end]);
  // activePoints 只覆盖这一段，和有走动段的人一样（activeRoute：平滑、首末点是站位），不是整条实测路线。
  const active = p.activePoints!;
  assert.notDeepEqual(active, p.points);
  assert.deepEqual([active[0].t, active[active.length - 1].t], [own.start, own.end]);
  assert.deepEqual([active[0].x, active[active.length - 1].x], [20, 28.4]);
  // 时间条：前后都留着「原地」（未换位 / 已到位），不是整段换位。
  const spans = transitionActiveSpans(paths, 2, 3.8);
  assert.ok(spans.length === 1 && spans[0].start > 2.2 && spans[0].end <= 3.7 + 1e-9, JSON.stringify(spans));
  const timeline = buildFormationTimeline(formations, run.segments);
  const trajectories = new Map([[transitionKey("A", "B"), paths]]);
  const pre = stageAtTime(timeline, 2.1, trajectories);
  assert.equal(pre.phase, "pre");
  assert.ok(near(pre.dancers[0], 20, 50, 1e-6));
  const arrived = stageAtTime(timeline, 3.75, trajectories);
  assert.equal(arrived.phase, "arrived");
  assert.ok(near(arrived.dancers[0], 28.4, 50, 1e-6));
  assert.equal(stageAtTime(timeline, 3, trajectories).phase, "move");
});

/** 收尾 F1：过渡 2.0–4.5 秒（2.5 秒），1 号从 (20, 50) 到 (29.6, 50)（9.6 格 = 0.6 人高），x(t) 给他怎么走。 */
function shortWalk(x: (t: number) => number) {
  const s = shortScene([{ id: 1, at: (t) => ({ x: x(t), y: 50 }) }], 2, 4.5, [dancer(1, 20, 50)], [dancer(1, 29.6, 50)]);
  const p = s.path(1);
  assert.equal(moveSegments(p.points, MAX_UNITS_PER_BODY).length, 0, "前提：1 秒净速算不出走动段（走 S8）");
  assert.equal(p.moves?.length, 1, `S8：${JSON.stringify(p.moves)}`);
  return { ...s, p, own: p.moves![0] };
}

test("收尾 F1：慢慢挪了 1.8 秒的人，走动段就是这 1.8 秒的 10%–90%（不再只截中间一小段、再压进 1 秒）", () => {
  // 2.0–2.3 站着，2.3–4.1 匀速挪 9.6 格（0.33 人高 / 秒），4.1–4.5 站着。
  const { p, own } = shortWalk((t) => lerp(20, 29.6, (t - 2.3) / 1.8));
  assert.ok(own.start >= 2.3 && own.start <= 2.6 && own.end >= 3.8 && own.end <= 4.1, JSON.stringify(own));
  assert.ok(own.end - own.start >= 1.3, `走动段 ${(own.end - own.start).toFixed(2)} 秒`);
  assert.ok(p.activePoints!.length >= 13, `路线 ${p.activePoints!.length} 点`);
});

test("收尾 F1：原地前后晃（晃回原处）最后才走的人，走动段只在后面", () => {
  // 2.0–3.3 秒顺着走的方向前后晃 ±2 格（每 0.8 秒一个来回），3.3–4.5 秒走 9.6 格。
  const x = (t: number) => (t < 3.3 ? 20 + 2 * Math.sin((2 * Math.PI * (t - 2)) / 0.8) : lerp(20, 29.6, (t - 3.3) / 1.2));
  const { own } = shortWalk(x);
  assert.ok(own.start >= 3.1, `离开 ${own.start}`);
  assert.ok(own.end >= 4.2, `到达 ${own.end}`);
});

test("收尾 F1（另加）：先往前错了 3 格、站了 1 秒才走（ITZY T7 4 号那种），离开取站完的那一刻；走到终点附近站住、最后再挪一点的，到达取站住的那一刻", () => {
  assert.deepEqual([SHORT_TRANSITION_STAND_SECONDS, SHORT_TRANSITION_STAND_SPREAD_BODY, SHORT_TRANSITION_STAND_NEAR_BODY], [0.5, 0.05, 0.25]);
  // 2.2–2.4 往前错 3 格（起止的 31%，不到 0.25 人高），站到 3.5，3.5–4.3 走完剩下的 6.6 格。只按进度 < 10% 离开是 2.2 秒左右。
  const step = (t: number) => (t < 2.2 ? 20 : t < 2.4 ? lerp(20, 23, (t - 2.2) / 0.2) : t < 3.5 ? 23 : lerp(23, 29.6, (t - 3.5) / 0.8));
  const leave = shortWalk(step).own;
  assert.ok(leave.start >= 3.3 && leave.start <= 3.6, `离开 ${JSON.stringify(leave)}`);
  // 2.2–2.9 走 7.2 格到离终点 2.4 格处，站到 3.7，3.7–4.0 再挪 2.4 格。只按进度 > 90% 到达是 3.8 秒左右。
  const settle = (t: number) => (t < 2.2 ? 20 : t < 2.9 ? lerp(20, 27.2, (t - 2.2) / 0.7) : t < 3.7 ? 27.2 : lerp(27.2, 29.6, (t - 3.7) / 0.3));
  const arrive = shortWalk(settle).own;
  assert.ok(arrive.end >= 2.8 && arrive.end <= 3.1, `到达 ${JSON.stringify(arrive)}`);
  assert.ok(arrive.start <= 2.4, `离开 ${JSON.stringify(arrive)}`);
});

test("收尾 F1：起止只有 0.5 人高时，走到一半停一会儿再走完的人不算已经到了（「附近」封顶到起止距离的 0.4 倍）", () => {
  assert.equal(SHORT_TRANSITION_STAND_NEAR_SHARE, 0.4);
  // 过渡 2.0–4.5 秒，1 号从 20 到 28.2（8.2 格 = 0.51 人高）：2.3–2.8 走到 24.5（55%），停 0.8 秒，3.6–4.1 走完。
  // 停的地方离终点 3.7 格：不到 0.25 人高（4 格），但超过起止距离的 0.4 倍（3.3 格）。未命名编舞(2) 78.21–80.63 4 号就是这样（52% 处停）。
  const x = (t: number) => (t < 2.3 ? 20 : t < 2.8 ? lerp(20, 24.5, (t - 2.3) / 0.5) : t < 3.6 ? 24.5 : t < 4.1 ? lerp(24.5, 28.2, (t - 3.6) / 0.5) : 28.2);
  const { path } = shortScene([{ id: 1, at: (t) => ({ x: x(t), y: 50 }) }], 2, 4.5, [dancer(1, 20, 50)], [dancer(1, 28.2, 50)]);
  const p = path(1);
  assert.equal(moveSegments(p.points, MAX_UNITS_PER_BODY).length, 0, "前提：1 秒净速算不出走动段（走 S8）");
  const own = p.moves![0];
  assert.ok(own.start <= 2.5 && own.end >= 3.8, `走动段包住两次走动和中间的停顿：${JSON.stringify(own)}`);
});

test("收尾 F1：没有路线的人显示位移 ÷ 走动时段总长不超过 33.3 格 / 秒——不够时以全组时段为中心扩，扩出的部分也是走动时段", () => {
  assert.ok(Math.abs(NO_ROUTE_MAX_SPEED - 20 / 0.4 / 1.5) < 1e-12);
  const base = { points: [pt(10, 0, 0), pt(20, 0, 0)], start: { x: 0, y: 0 }, end: { x: 0, y: 0 } };
  const route = (moves: Array<{ start: number; end: number }>) => ({
    ...base, moves, leaveAt: moves[0].start, arriveAt: moves[moves.length - 1].end,
    activePoints: [pt(moves[0].start, 0, 0), pt(moves[moves.length - 1].end, 0, 0)],
  });
  const lost = (shift: number): TrajectoryPath => ({ ...base, fallback: "linear", end: { x: shift, y: 0 } });
  // 1 号自己走 0.3 秒（扩到 1 秒：14.65–15.65）；2 号退直线、显示位移 50 格，要 1.5 秒：以 15.15 为中心扩到 14.4–15.9。
  assert.deepEqual(transitionActiveSpans(new Map([[1, route([{ start: 15, end: 15.3 }])], [2, lost(50)]]), 10, 20), [{ start: 14.4, end: 15.9 }]);
  // 位移不大（30 格，0.9 秒）：1 秒够了，不扩。有路线的人不算（他按自己的路线走）。
  assert.deepEqual(transitionActiveSpans(new Map([[1, route([{ start: 15, end: 15.3 }])], [2, lost(30)]]), 10, 20), [{ start: 14.65, end: 15.65 }]);
  assert.deepEqual(transitionActiveSpans(new Map([[1, route([{ start: 15, end: 15.3 }])], [2, { ...route([{ start: 15, end: 15.3 }]), end: { x: 80, y: 0 } }]]), 10, 20),
    [{ start: 14.65, end: 15.65 }]);
  // 碰到过渡一头就往另一头挪；过渡本身不够长时就是整段过渡。
  assert.deepEqual(transitionActiveSpans(new Map([[1, route([{ start: 10.1, end: 10.3 }])], [2, lost(50)]]), 10, 20), [{ start: 10, end: 11.5 }]);
  assert.deepEqual(transitionActiveSpans(new Map([[1, route([{ start: 10.1, end: 10.3 }])], [2, lost(50)]]), 10, 11.2), [{ start: 10, end: 11.2 }]);
  // 两段走动之间隔得远：扩出的一段放在全组时段中间，和两段连成一段（总长够了）。
  assert.deepEqual(transitionActiveSpans(new Map([[1, route([{ start: 12, end: 13 }, { start: 16, end: 17 }])], [2, lost(100)]]), 10, 20),
    [{ start: 11.8, end: 17.2 }]);

  // 时间线：Contemporary Piece(1) 9.1–11.5 秒那种——只有一人走 S8（0.2 秒，扩到 1 秒），退直线的 5 号显示位移 47.5 格。
  // 原来全挤进 1 秒，0.4 秒冲 27 格；现在用 1.43 秒，0.4 秒不超过 20 格，「原地」里不动。
  const from = [dancer(3, 50, 50), dancer(5, 20, 30)];
  const to = [dancer(3, 60, 50), dancer(5, 67.5, 30)];
  const formations: Formation[] = [
    { formationId: "A", name: "队形 1", videoTime: 8, dancers: from, isAIGenerated: true, isManuallyEdited: false },
    { formationId: "B", name: "队形 2", videoTime: 12, dancers: to, isAIGenerated: true, isManuallyEdited: false },
  ];
  const timeline = buildFormationTimeline(formations, [{ linkedFormationId: "A", startTime: 7, endTime: 9.1 }, { linkedFormationId: "B", startTime: 11.5, endTime: 13 }]);
  const walker: TrajectoryPath = {
    points: [pt(9.1, 50, 50), pt(11.5, 60, 50)], start: { x: 50, y: 50 }, end: { x: 60, y: 50 },
    moves: [{ start: 10.3, end: 10.5 }], leaveAt: 10.3, arriveAt: 10.5, activePoints: [pt(10.3, 50, 50), pt(10.5, 60, 50)],
  };
  const five: TrajectoryPath = { points: [pt(9.1, 20, 30), pt(11.5, 67.5, 30)], fallback: "linear", start: { x: 20, y: 30 }, end: { x: 67.5, y: 30 } };
  const paths = new Map([[3, walker], [5, five]]);
  const spans = transitionActiveSpans(paths, 9.1, 11.5);
  assert.equal(spans.length, 1);
  assert.ok(spans[0].end - spans[0].start >= 47.5 / NO_ROUTE_MAX_SPEED - 1e-3, JSON.stringify(spans));
  const trajectories = new Map([[transitionKey("A", "B"), paths]]);
  const at = (t: number) => stageAtTime(timeline, t, trajectories).dancers.find((d) => d.id === 5)!;
  let fastest = 0;
  for (let t = 9.1; t + 0.4 <= 11.5 + 1e-9; t += 0.02) fastest = Math.max(fastest, Math.hypot(at(t + 0.4).x - at(t).x, at(t + 0.4).y - at(t).y));
  assert.ok(fastest <= 20 + 1e-6, `5 号 0.4 秒最多 ${fastest.toFixed(2)} 格`);
  assert.ok(near(at(spans[0].start - 0.01), 20, 30, 1e-9) && near(at(spans[0].end + 0.01), 67.5, 30, 1e-9), "走动时段以外（原地）不动");
});

test("收尾 F2：全组走动时段之间不到 0.3 秒的「原地」并掉，0.3 秒以上的照旧留着", () => {
  assert.equal(MIN_PAUSE_SECONDS, 0.3);
  const base = { points: [pt(10, 0, 0), pt(20, 0, 0)], start: { x: 0, y: 0 }, end: { x: 0, y: 0 } };
  const two = (secondStart: number) => new Map<number, TrajectoryPath>([
    [1, { ...base, moves: [{ start: 11, end: 12 }] }], [2, { ...base, moves: [{ start: secondStart, end: secondStart + 1 }] }],
  ]);
  // 各留 0.2 秒后中间只剩 0.2 秒：并成一段。
  assert.deepEqual(transitionActiveSpans(two(12.6), 10, 20), [{ start: 10.8, end: 13.8 }]);
  // 剩 0.35 秒：照旧两段。
  assert.deepEqual(transitionActiveSpans(two(12.75), 10, 20), [{ start: 10.8, end: 12.2 }, { start: 12.55, end: 13.95 }]);
});

test("收尾 F1：ITZY 未命名编舞(5) T7（63.8–66.3）——S8 的 4、5 号走动段落在主要动作 65.1–66.3 附近，时间条前面留着「未换位」", (t) => {
  const dancePath = process.env.ITZY5_DANCE ?? path.join(os.homedir(), "Downloads", "未命名编舞(5).dance");
  if (!fs.existsSync(dancePath)) {
    skipMissing(t, dancePath, "T7 不在任何片段里，只有整曲文件才守");
    return;
  }
  const { frames, calibration, regularizedRun } = replayRunOf(dancePath);
  const formations = [...regularizedRun.formations].sort((a, b) => a.videoTime - b.videoTime);
  const map = buildTrajectories({ frames, segments: regularizedRun.segments, sampleFps: regularizedRun.sampleFps }, formations, calibration);
  const span = new Map(regularizedRun.segments.map((s) => [s.linkedFormationId, s]));
  const i = formations.findIndex((f, k) => k > 0 && Math.abs(span.get(formations[k - 1].formationId)!.endTime - 63.8) < 0.05);
  assert.ok(i > 0, "找到 T7");
  const paths = map.get(transitionKey(formations[i - 1].formationId, formations[i].formationId))!;
  for (const id of [4, 5]) {
    const own = paths.get(id)!.moves!;
    assert.equal(own.length, 1, `${id} 号 S8`);
    assert.ok(own[0].start >= 65.0 && own[0].end <= 66.3 && own[0].end - own[0].start >= 0.5, `${id} 号 ${JSON.stringify(own)}`);
    assert.ok(paths.get(id)!.activePoints!.length >= 6, `${id} 号路线 ${paths.get(id)!.activePoints!.length} 点`);
  }
  const spans = transitionActiveSpans(paths, 63.8, 66.3);
  assert.ok(spans.length === 1 && spans[0].start >= 64.8, `T7 走动时段 ${JSON.stringify(spans)}`);
});

test("审查 2-A3（S11）：默认路线残差太大退直线时，按走动钟摆点——两段走动之间的停顿是平的，舞台上停顿时不动", () => {
  // 2–3 秒从 (20,50) 走到 (40,50)，3–4 秒站着，4–5 秒走到 (60,50)；终点站位比实测偏 30 格（残差 > 16 格，退直线）。
  const xs = (t: number) => (t <= 2 ? 20 : t <= 3 ? 20 + 20 * (t - 2) : t <= 4 ? 40 : t <= 5 ? 40 + 20 * (t - 4) : 60);
  const measured: TrajectoryPath = { points: series(xs, () => 50, 1.5, 5.5), start: { x: 20, y: 50 }, end: { x: 60, y: 50 } };
  const moves = [{ start: 2, end: 3 }, { start: 4, end: 5 }];
  const identity = { from: { sx: 1, bx: 0, sy: 1, by: 0 }, to: { sx: 1, bx: 0, sy: 1, by: 0 } };
  const route = activeRoute(measured, moves, { x: 20, y: 50 }, { x: 60, y: 80 }, identity)!;
  assert.deepEqual(route.map((q) => [q.t, q.x, q.y]), [[2, 20, 50], [3, 40, 65], [4, 40, 65], [5, 60, 80]], "每段走动起止一个点，停顿处两点同位");
  assert.ok(route.every((q) => q.kind === "filled"));
  // 时间线：停顿 3.2–3.8（全组走动时段之间的「原地」）里一动不动；走动段里照常走。
  const formations: Formation[] = [
    { formationId: "A", name: "队形 1", videoTime: 0.5, dancers: [dancer(1, 20, 50)], isAIGenerated: true, isManuallyEdited: false },
    { formationId: "B", name: "队形 2", videoTime: 6.5, dancers: [dancer(1, 60, 80)], isAIGenerated: true, isManuallyEdited: false },
  ];
  const timeline = buildFormationTimeline(formations, [{ linkedFormationId: "A", startTime: 0, endTime: 1.5 }, { linkedFormationId: "B", startTime: 5.5, endTime: 7 }]);
  const path: TrajectoryPath = { ...measured, start: { x: 20, y: 50 }, end: { x: 60, y: 80 }, moves, leaveAt: 2, arriveAt: 5, activePoints: route };
  const trajectories = new Map([[transitionKey("A", "B"), new Map([[1, path]])]]);
  const at = (t: number) => stageAtTime(timeline, t, trajectories).dancers[0];
  const pause = [3.25, 3.4, 3.5, 3.6, 3.75].map(at);
  for (const q of pause) assert.ok(near(q, 40, 65, 1e-6), `停顿时不动：${JSON.stringify(q)}`);
  assert.ok(near(at(2.5), 30, 57.5, 1e-6) && near(at(4.5), 50, 72.5, 1e-6), "走动段里沿直线按时间走");
  // 时间线按差值再摊一次（原始站位、手动改过的站位）时停顿也是平的。
  const moved = anchoredPath(path, { x: 22, y: 50 }, { x: 60, y: 84 }).activePoints!;
  assert.deepEqual([moved[1].x, moved[1].y], [moved[2].x, moved[2].y]);
});

test("C-R4 activePoints 同样接到模板站位（缩放夹住）；原地不动、退直线的人不填", () => {
  const { path } = swapScene();
  const p1 = path(1);
  assert.ok(p1.activePoints && p1.activePoints.length > 5, "swap: active route, not a 2-point straight fallback");
  assert.deepEqual([p1.activePoints[0].x, p1.activePoints[0].y], [38, 61]);
  const last = p1.activePoints[p1.activePoints.length - 1];
  assert.deepEqual([last.x, last.y], [38, 39]);
  const mid = p1.activePoints.find((q) => Math.abs(q.t - 5) < 0.01)!;
  assert.ok(near(mid, 38, 50, 2), `mid ${JSON.stringify(mid)}`);
  // 原地不动（E1 那个场景）没有 activePoints；退直线的没有。
  const still = scene([{ id: 1, at: () => ({ x: 50, y: 50 }) }], { a: [dancer(1, 50, 50)], b: [dancer(1, 50, 50)] }).path(1);
  assert.equal(still.activePoints, undefined);
  const straight = (t: number) => ({ x: lerp(20, 80, (t - 2) / 6), y: 50 });
  const lost = scene([{ id: 1, at: (t) => (t > 3 && t < 7.1 ? null : straight(t)) }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] }).path(1);
  assert.equal(lost.activePoints, undefined);
});

/* ─── 真实数据（ITZY 手机文件 2，文件不在时跳过） ───────────── */

test("真实数据 ITZY 未命名编舞(5)：调查的假串号不再出现、长洞不再退直线；完整路线没有 0.4 秒冲 25 格、总路程 ≤ 改前 1.5 倍；T15 5 号有走动段，T8 分成几段走动", (t) => {
  const dancePath = process.env.ITZY5_DANCE ?? path.join(os.homedir(), "Downloads", "未命名编舞(5).dance");
  if (!fs.existsSync(dancePath)) {
    // 审查第 2 轮 C4（S21）：跳过提示写全哪些只有整曲才守。片段在 89.5–137.7 秒断开、26–44 秒那份没存队形，T10 和 26.2 / 50.x 秒算不了。
    skipMissing(t, dancePath, "T08、T15 的走动段和 79.2、140.1–140.3 秒的假串号由片段测试（realDataFixtures.test.ts）守着；" +
      "26.2 / 50.0 / 50.2 秒的假串号、T10（99–115 秒）长洞补上、完整路线任意 0.4 秒不冲 25 格、总路程 ≤ 改前 1.5 倍只有整曲文件才守");
    return;
  }
  const { frames, calibration, regularizedRun } = replayRunOf(dancePath);
  const formations = [...regularizedRun.formations].sort((a, b) => a.videoTime - b.videoTime);
  const map = buildTrajectories({ frames, segments: regularizedRun.segments, sampleFps: regularizedRun.sampleFps }, formations, calibration);
  const span = new Map(regularizedRun.segments.map((s) => [s.linkedFormationId, s]));
  const transitionAt = (time: number) => {
    for (let i = 1; i < formations.length; i += 1) {
      const t0 = span.get(formations[i - 1].formationId)!.endTime;
      const t1 = span.get(formations[i].formationId)!.startTime;
      if (t0 <= time && time <= t1) return { t0, t1, paths: map.get(transitionKey(formations[i - 1].formationId, formations[i].formationId))! };
    }
    return null;
  };
  // 调查核过的假串号（支撑脚换边）：26.2 秒 2 号、50.0 秒 5 号、50.2 秒 2 号、79.2 秒 3 号、140.1–140.3 秒 1/2/3 号。
  // （182.2 秒 2 号那处在派活单 A、B 之后落在站定段里，不在过渡中。）
  for (const [time, id] of [[26.2, 2], [50.0, 5], [50.2, 2], [79.2, 3], [140.3, 1], [140.2, 2], [140.1, 3]] as const) {
    const tr = transitionAt(time);
    assert.ok(tr, `${time}s in a transition`);
    const p = tr.paths.get(id)!;
    assert.equal(p.fallback, undefined, `${time}s #${id} not linear`);
    assert.equal(p.points.filter((q) => q.kind === "suspect").length, 0, `${time}s #${id} no suspect`);
  }
  // 99.0–115.0：2、3 号被 4 号挡住 7 秒多，旧算法整段退直线；现在被挡的部分补上（filled 跨度 ≥ 3 秒）。
  const t10 = transitionAt(105)!;
  for (const id of [2, 3]) {
    const p = t10.paths.get(id)!;
    assert.equal(p.fallback, undefined, `#${id} not linear`);
    const filled = p.points.filter((q) => q.kind === "filled");
    assert.ok(filled.length > 0 && filled[filled.length - 1].t - filled[0].t >= 3, `#${id} filled span`);
  }
  // 返工 1 验收：完整路线任意 0.4 秒都不冲 25 格以上；完整路线总路程不超过改前（HEAD 算法、同一份队形，3403 格）的 1.5 倍。
  let total = 0;
  for (const paths of map.values()) {
    for (const p of paths.values()) {
      if (p.fallback) { total += Math.hypot(p.end.x - p.start.x, p.end.y - p.start.y); continue; }
      total += p.points.slice(1).reduce((sum, q, i) => sum + Math.hypot(q.x - p.points[i].x, q.y - p.points[i].y), 0);
      const a = p.points[0].t;
      const b = p.points[p.points.length - 1].t;
      for (let t = a; t <= b - 0.4 + 1e-6; t += 0.1) {
        const u = samplePath(p, t);
        const v = samplePath(p, t + 0.4);
        assert.ok(Math.hypot(v.x - u.x, v.y - u.y) <= 25, `0.4 s jump at ${t.toFixed(1)}s`);
      }
    }
  }
  assert.ok(total <= 1.5 * 3403, `total ${total.toFixed(0)}`);
  // 返工 2：139.7–146.6 的 5 号（走出去又回来、和 2 号交叉换边）有走动段和默认路线。
  const t15 = transitionAt(145)!;
  const five = t15.paths.get(5)!;
  assert.ok(five.moves && five.moves.length > 0 && five.activePoints && five.activePoints.length > 2, "T15 #5 has a move");
  // 68.8–85.1（16.3 秒，中间 72–78 秒原地跳）：全组走动时段分成几段，合起来不到过渡的 40%。
  const t8 = transitionAt(75)!;
  const spans = transitionActiveSpans(t8.paths, t8.t0, t8.t1);
  const busy = spans.reduce((sum, sp) => sum + sp.end - sp.start, 0);
  assert.ok(spans.length >= 2 && busy < 0.4 * (t8.t1 - t8.t0), `T8 spans ${JSON.stringify(spans)}`);
});

test("真实数据 Ditto 未命名编舞(3)：残差按实测格数比 16 以后，退直线回到个位数（照模板格数比是 24 条）", (t) => {
  const dancePath = process.env.DITTO3_DANCE ?? path.join(os.homedir(), "Downloads", "未命名编舞(3).dance");
  if (!fs.existsSync(dancePath)) {
    skipMissing(t, dancePath, "没有对应片段");
    return;
  }
  const { frames, calibration, regularizedRun } = replayRunOf(dancePath);
  const formations = [...regularizedRun.formations].sort((a, b) => a.videoTime - b.videoTime);
  const map = buildTrajectories({ frames, segments: regularizedRun.segments, sampleFps: regularizedRun.sampleFps }, formations, calibration);
  const linear = [...map.values()].reduce((sum, paths) => sum + [...paths.values()].filter((p) => p.fallback).length, 0);
  assert.ok(linear < 10, `linear ${linear}`);
});
