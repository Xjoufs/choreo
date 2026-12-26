// 2026-12-17 派活单 E · A 线：特征路径（外观按特征向量用时的认人流程）。
// 先筛后抽、统一分段、原子段否决（切开 + 禁号 + 重解）、存疑 / 悬空的标记、余量门、取样计划。
// 颜色路径和不带特征的行为由 identityPort / identityAnalysis 等原有测试守着；这里另有一条「传开关也不进新路径」。
import assert from "node:assert/strict";
import test from "node:test";

import {
  FEATURE_PATH_DEFAULTS,
  SAMPLE_PLAN_DEFAULTS,
  planAppearanceSamples,
  prepareIdentityVideo,
  runIdentity,
  runIdentityAsync,
  toIdentityResult,
  type AnchorClicks,
  type IdentityLabel,
  type IdentityRawFrame,
  type IdentityVideo,
} from "../src/cv/identity";
import { calibrate, makeSamples, pickByBins, shotGrades, zScore, type AppearanceContext } from "../src/cv/identity/appearance";
import { linspaceIndices } from "../src/cv/identity/numeric";
import { appearanceMargins, buildAtoms, cutVetoed, vetoChecks } from "../src/cv/identity/atoms";
import { competingAppearance, drain, runCombo } from "../src/cv/identity/combo";
import { runFeaturePathSteps, type FeaturePathRun } from "../src/cv/identity/featurePath";
import { eventsWithDancers, inferredMergeTimes } from "../src/cv/identity/crowding";
import { excludeUnnamedChains, resolveAnchors, runFrozen, unifyVideo } from "../src/cv/identity/pipeline";
import { SAMPLE_PLAN_BUDGETS } from "../src/cv/identity/samplePlan";
import { RECLAIM_DEFAULTS, secondClaim, type ClaimChain } from "../src/cv/identity/secondClaim";
import { chainTrackSet, mapSeeds, stitch } from "../src/cv/identity/stitch";
import { buildIdentityPoseFrames, fillUnlabelledByElimination } from "../src/cv/identityFrames";
import { HIST_BINS, HIST_REGIONS, type VideoDetectionResult } from "../src/types/videoDetection";
import { attachEmbeddings, decodeSidecar } from "../tools/pose-eval/osnetSidecar";
import { perturbSamplePlan } from "../tools/pose-eval/planPerturbation";

const DIM = 32;
const SIZE = { width: 1000, height: 700 };

/** 确定性的伪随机（LCG）。 */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296 - 0.5;
  };
}

/** 四个"身份"方向各占四分之一维度，加噪声（同人余弦约 0.98，异人约 0.05）。 */
function embeddingOf(person: number, noise: () => number): Float32Array {
  const v = new Float32Array(DIM);
  for (let i = 0; i < DIM; i += 1) v[i] = (Math.floor((i * 4) / DIM) === person ? 1 : 0) + 0.25 * noise();
  return v;
}

/** wa 份 a 的方向 + wb 份 b 的方向（同时有点像两个人）。 */
function blendOf(a: number, wa: number, b: number, wb: number, noise: () => number): Float32Array {
  const v = new Float32Array(DIM);
  for (let i = 0; i < DIM; i += 1) {
    const q = Math.floor((i * 4) / DIM);
    v[i] = (q === a ? wa : q === b ? wb : 0) + 0.1 * noise();
  }
  return v;
}

interface Actor {
  cx: number;
  /** 真实身份（0 起）；-1 = 两人并成的框 */
  who: number;
  /** 外观像谁（不写 = who）；-1 = 没有特征 */
  look?: number;
  embedding?: Float32Array;
  score?: number;
  w?: number;
}

interface Scene {
  frames: IdentityRawFrame[];
  /** `${帧}|${原始框下标}` → 真实身份 */
  who: Map<string, number>;
  /** 主模型的 video（只看位置 / 动作） */
  main: IdentityVideo;
  /** 外观那份 video（特征向量，osnet 模式） */
  app: IdentityVideo;
}

const boxAt = (cx: number, w = 120): [number, number, number, number] => [cx - w / 2, 240, cx + w / 2, 600];

/** 10 Hz 的合成视频：timeline(i) 给出第 i 帧的人；框按 x 从左到右排。 */
function buildScene(frameCount: number, timeline: (i: number, noise: () => number) => Actor[], seed = 11): Scene {
  const noise = rng(seed);
  const frames: IdentityRawFrame[] = [];
  const who = new Map<string, number>();
  for (let i = 0; i < frameCount; i += 1) {
    const actors = timeline(i, noise).map((a) => {
      const look = a.look ?? a.who;
      const embedding = a.embedding ?? (look >= 0 ? embeddingOf(look, noise) : undefined);
      return { bbox: boxAt(a.cx, a.w), score: a.score ?? 0.9, hist: null, valid: null, ...(embedding ? { embedding } : {}), who: a.who };
    });
    actors.sort((p, q) => p.bbox[0] - q.bbox[0]);
    actors.forEach((a, n) => who.set(`${i}|${n}`, a.who));
    frames.push({ frameIndex: i, pts: Math.round(i * 100) / 1000, detections: actors.map(({ who: _who, ...d }) => d) });
  }
  const main = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false, tracking: "auto" });
  const app = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  return { frames, who, main, app };
}

function tally(scene: Scene, labels: IdentityLabel[]): { right: number; wrong: number } {
  let right = 0;
  let wrong = 0;
  for (const l of labels) {
    const w = scene.who.get(`${l.pos}|${l.det}`) as number;
    if (w < 0) continue;
    if (l.dancer === w + 1) right += 1;
    else wrong += 1;
  }
  return { right, wrong };
}

/**
 * 场景「换人」：1 号（A）站在 540，2 号（B）从左边走过来，3.0–3.4 秒两人并成一个框（跟踪器记下并框事件，
 * 540 那条轨迹继续）；之后站在 540 的其实是 B，A 往左走开（另起一条新轨迹）。3 号（C）一直站在 900。
 * 只在 0 秒点名：540 那条轨迹的号是点名传过来的 1，并框之后整段其实是 2。
 */
function swapTimeline(i: number): Actor[] {
  const out: Actor[] = [];
  if (i < 30) out.push({ cx: 540, who: 0 }, { cx: 140 + 12 * i, who: 1 });
  else if (i < 35) out.push({ cx: 540, who: -1, look: -1, w: 150, score: 0.45 });
  else out.push({ cx: 540, who: 1 }, { cx: 480 - 12 * (i - 35), who: 0 });
  out.push({ cx: 900, who: 2 });
  return out;
}
const SWAP_CLICKS: AnchorClicks[] = [{ pts: 0, points: [
  { dancer: 1, x: 0.54, y: 0.7 }, { dancer: 2, x: 0.14, y: 0.7 }, { dancer: 3, x: 0.9, y: 0.7 },
] }];
const swapScene = (): Scene => buildScene(80, swapTimeline);

function detectionOf(scene: Scene): VideoDetectionResult {
  return {
    source: "native", engine: "coreml", platform: "ios", model: "m", detectionFps: 10, durationSeconds: scene.frames.length / 10,
    imageSize: SIZE,
    frames: scene.frames.map((f) => ({ timestamp: f.pts, detections: f.detections.map((d) => ({
      bbox: { x1: d.bbox[0], y1: d.bbox[1], x2: d.bbox[2], y2: d.bbox[3] }, score: d.score,
      footPoint: { x: (d.bbox[0] + d.bbox[2]) / 2, y: d.bbox[3] }, hist: null, valid: null })) })),
  };
}

/** 抽样帧 + 排除法之后，t 秒那一帧里每个号的把握度。 */
function peopleAt(scene: Scene, K: number, labels: IdentityLabel[], t: number): Map<number, number> {
  const frames = fillUnlabelledByElimination(buildIdentityPoseFrames(detectionOf(scene), labels, K, 10), K, 10);
  const frame = frames.find((f) => Math.abs(f.timestamp - t) < 0.01);
  return new Map((frame?.persons ?? []).map((p) => [p.targetDancerId as number, p.identityConfidence]));
}

// ---------- 第 1 步：先筛后抽 ----------

/** 三个人站着不动，只有每 every 帧的框有特征（像按取样计划只算了一部分截图）。 */
function sparseScene(frameCount: number, every: number): Scene {
  return buildScene(frameCount, (i) => [0, 1, 2].map((who) => ({ cx: 200 + 300 * who, who, look: i % every === 1 ? who : -1 })));
}

test("先筛后抽：特征只算了一部分框时，取样先留下有特征的框再等距抽", () => {
  const { app } = sparseScene(40, 4);
  assert.equal(app.appearanceMode, "osnet");
  const refs = Array.from(app.tracklets[app.trackletOf[app.frameStart[0]]]);
  assert.equal(refs.length, 40);
  // 40 个干净框里 10 个有特征。改前：先在 40 个里等距抽 20 个、再筛掉没特征的，只剩 5 个；改后 10 个全用上。
  assert.equal(makeSamples(app, refs, 20).length, 10);
  // 抽 5 个：改前等距抽到的 5 个框里只有 1 个有特征（不到 minSamples，z 算不出来）；改后 5 个都有特征。
  const five = makeSamples(app, refs, 5);
  assert.equal(five.length, 5);
  assert.ok(Array.from(five).every((g) => app.hasEmbedding?.[g] === 1));
  const other = Array.from(app.tracklets[app.trackletOf[app.frameStart[0] + 1]]);
  const ctx = app as AppearanceContext & IdentityVideo;
  const self = zScore(ctx, makeSamples(app, refs.slice(0, 20), 5), makeSamples(app, refs.slice(20), 5));
  const cross = zScore(ctx, makeSamples(app, refs.slice(0, 20), 5), makeSamples(app, other, 5));
  assert.ok(self !== null && cross !== null, "z is computable from the sparse features");
  assert.ok((self as number) > 0.8 && (cross as number) < 0.2, `${self} vs ${cross}`);
});

test("先筛后抽：标定的正例也按同一批有特征的框分前后半（特征稀疏时不退回备用值）", () => {
  // 20 秒、每 16 帧一张特征：每条轨迹 200 个干净框里 13 个有特征。
  // 改前：前后半各 100 个干净框先等距抽 20 个再筛，剩不到 3 个有特征的 → 一个正例都凑不出 → 退回备用值。
  const { app } = sparseScene(200, 16);
  assert.equal(app.tracklets.length, 3);
  assert.equal(app.calibration.source, "video");
  assert.equal(app.calibration.positive, 3, "every track gives a same-person pair");
  assert.equal(app.calibration.negative, 3);
  assert.ok(app.calibration.pos > app.calibration.neg + 0.5);
});

test("先筛后抽：颜色模式不变（仍是先等距抽、再筛掉没有颜色的）", () => {
  const hist = (bin: number): Float32Array => {
    const h = new Float32Array(HIST_REGIONS * HIST_BINS);
    for (let r = 0; r < HIST_REGIONS; r += 1) h[r * HIST_BINS + bin] = 1;
    return h;
  };
  const frames: IdentityRawFrame[] = [];
  for (let i = 0; i < 40; i += 1) {
    const has = i % 4 === 1;
    frames.push({ frameIndex: i, pts: i / 10, detections: [{
      bbox: boxAt(300), score: 0.9, hist: has ? hist(10) : null, valid: has ? [true, true, true] : null,
    }] });
  }
  const video = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  assert.equal(video.appearanceMode, undefined);
  const refs = Array.from(video.tracklets[0]);
  // 先在 40 个干净框里等距抽 20 个，再留下有颜色的（下标 % 4 === 1）：只剩 5 个。先筛后抽的话会是 10 个。
  const expected = Array.from(linspaceIndices(40, 20)).filter((i) => i % 4 === 1);
  assert.equal(expected.length, 5);
  assert.deepEqual(Array.from(makeSamples(video, refs, 20)).map((g) => video.detPos[g]), expected);
});

// ---------- 第 2 步：统一分段 ----------

test("不带特征（颜色 / 主模型）时传特征路径的开关也不进新路径：结果与不传逐位相同", () => {
  const hist = (bin: number): Float32Array => {
    const h = new Float32Array(HIST_REGIONS * HIST_BINS);
    for (let r = 0; r < HIST_REGIONS; r += 1) h[r * HIST_BINS + bin] = 1;
    return h;
  };
  const frames = swapScene().frames.map((f) => ({ ...f, detections: f.detections.map((d, n) => {
    const { embedding: _e, ...rest } = d;
    return { ...rest, hist: hist(10 + 30 * n), valid: [true, true, true] as [boolean, boolean, boolean] };
  }) }));
  const main = prepareIdentityVideo(frames, SIZE, { hz: 10, colourCues: false, tracking: "auto" });
  const colour = prepareIdentityVideo(frames, SIZE, { hz: 10 });
  assert.equal(colour.appearanceMode, undefined);
  const plain = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: colour });
  const withFlags = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: colour, featurePath: { unified: true, veto: true, assignMargin: 0.5, vetoBeta: 0 } });
  assert.deepEqual(withFlags, plain);
  assert.equal(plain.stats.featurePath, undefined);
  assert.equal(plain.stats.featurePathFallback, undefined);
  assert.ok("colourFallbackAdded" in plain.stats, "the colour merge layer still runs");
  const mainOnly = runIdentity(main, 3, SWAP_CLICKS);
  assert.deepEqual(runIdentity(main, 3, SWAP_CLICKS, { featurePath: { unified: true } }), mainOnly);
});

test("统一分段：外观 video 换上主模型的跟踪段和并框事件，标定在这些跟踪段上重算", () => {
  const { main, app } = swapScene();
  assert.equal(main.mergeEvents?.length, 1);
  assert.equal(app.mergeEvents?.length ?? 0, 0, "the appearance video's own frame-to-frame linking records no merge events");
  const unified = unifyVideo(main, app) as IdentityVideo;
  assert.ok(unified);
  assert.equal(unified.tracklets, main.tracklets);
  assert.equal(unified.trackletOf, main.trackletOf);
  assert.equal(unified.mergeEvents, main.mergeEvents);
  assert.equal(unified.appearanceMode, "osnet");
  assert.equal(unified.embedding, app.embedding);
  assert.ok(unified.params.tracker && unified.params.motion, "tracker / motion parameters come from the main model");
  assert.ok(unified.shotGrade);
  assert.deepEqual(unified.calibration, calibrate({ ...app, shotGrade: unified.shotGrade }, main.tracklets, unified.params));
  // 标定是在主模型的跟踪段上重算的，不是照抄外观 video 的：把主模型的跟踪段截到各剩 4 框，正例就凑不出来了
  const stubby = { ...main, tracklets: main.tracklets.map((t) => t.slice(0, 4)) };
  assert.equal(app.calibration.source, "video");
  assert.equal(unifyVideo(stubby, app)?.calibration.source, "fallback");
});

test("空时间格从非空格补足，不反复选同一帧", () => {
  const times = [0, 0.01, 0.02, 0.03, 0.04, 9];
  const picked = pickByBins(times.map((_, i) => i), 5, (g) => times[g], (a, b) => a < b);
  assert.deepEqual(picked, [0, 1, 2, 3, 5]);
});

test("截图质量同时检查检测分、相交覆盖和原子段相对框高", () => {
  const scene = buildScene(4, (i) => [
    { cx: 200, who: 0, score: i === 1 ? 0.78 : 0.99 },
    ...(i === 2 ? [{ cx: 204, who: 1, w: 22, score: 0.96 }] : []),
  ]);
  // The tall wide box covers the narrow one, but their IoU stays below 0.3.
  const testVideo = { ...scene.main, bbox: scene.main.bbox.slice() };
  const final = testVideo.frameStart[3];
  testVideo.bbox[final * 4 + 1] += 130;
  const grade = shotGrades(testVideo, [Int32Array.from([0, 1, 2, final])]);
  assert.equal(grade[0], 0);
  assert.equal(grade[1], 2);
  assert.equal(grade[3], 2);
  assert.equal(grade[final], 2);
});

test("标定正例按有特征的框平分，不按整条长轨迹平分", () => {
  const { app } = buildScene(70, (i) => [0, 1, 2].map((who) => ({
    cx: 200 + 300 * who, who, look: i < 12 ? who : -1,
  })));
  assert.equal(app.calibration.source, "video");
  assert.equal(app.calibration.positive, 3);
});

test("完整点名拒绝额外强框的整条链；不完整或另有正点名则不排除", () => {
  const { main } = buildScene(16, () => [{ cx: 200, who: 0 }, { cx: 580, who: 1 }, { cx: 840, who: 2, score: 0.99 }]);
  const named = [{ pts: 0, points: [{ dancer: 1, x: 0.2, y: 0.7 }, { dancer: 2, x: 0.58, y: 0.7 }] }];
  assert.deepEqual(runIdentity(main, 2, named).excludedDetections, Array.from({ length: 16 }, (_, pos) => ({ pos, det: 2 })));
  const set = chainTrackSet(main.tracklets, [[0], [1], [2]], main.detectionCount);
  const full = resolveAnchors(main, [{ pts: 0, points: [{ dancer: 1, x: 0.2, y: 0.7 }, { dancer: 2, x: 0.58, y: 0.7 }] }], 2);
  const partial = resolveAnchors(main, [{ pts: 0, points: [{ dancer: 1, x: 0.2, y: 0.7 }] }], 2);
  const contrary = resolveAnchors(main, [{ pts: 1, points: [{ dancer: 2, x: 0.84, y: 0.7 }] }], 2);
  assert.equal(excludeUnnamedChains(main, set, partial, 2), set);
  assert.equal(excludeUnnamedChains(main, set, [...full, ...contrary], 2), set);
  const excluded = excludeUnnamedChains(main, set, full, 2);
  assert.equal(excluded.tracks.length, 2);
  assert.ok(main.tracklets[2].every((g) => excluded.trackOf[g] === -1));
});

test("被排除的框不借上一窗的号，真实舞者在最终队形帧仍有号", () => {
  const centers = [120, 390, 660, 930];
  const scene = buildScene(62, (i) => centers.flatMap((cx, who) =>
    who === 1 && i >= 20 ? [] : [{ cx, who, look: who === 3 ? 2 : who }]));
  const clicks = [{ pts: 0, points: centers.slice(0, 3).map((cx, i) =>
    ({ dancer: i + 1, x: cx / SIZE.width, y: 0.7 })) }];
  const result = runIdentity(scene.main, 3, clicks, { colourFallback: scene.app });
  assert.ok(result.labels.every((l) => scene.who.get(`${l.pos}|${l.det}`) === l.dancer - 1));
  const pose = buildIdentityPoseFrames(detectionOf(scene), result.labels, 3, 10);
  const filled = fillUnlabelledByElimination(pose, 3, 10);
  assert.equal(filled.length, 62);
  for (const f of filled) {
    assert.ok(f.persons.every(p => p.footPoint.x === centers[p.targetDancerId! - 1]));
    assert.ok(f.persons.some(p => p.targetDancerId === 1));
    assert.equal(f.persons.find(p => p.targetDancerId === 3)?.footPoint.x, 660);
  }
  const unified = unifyVideo(scene.main, scene.app)!;
  const run = drain(runFeaturePathSteps(unified, 3, clicks, FEATURE_PATH_DEFAULTS));
  assert.equal(run.finalSet.trackOf[3], -1);
});

test("首个 NaN 或有限异维向量不丢掉其余正常外观", () => {
  for (const bad of [Float32Array.of(NaN), Float32Array.of(1)]) {
    const { app } = buildScene(32, (i) => [0, 1, 2].map(who =>
      ({ cx: 150 + who * 300, who, ...(i === 0 && who === 0 ? { embedding: bad } : {}) })));
    assert.equal(app.hasEmbedding?.reduce((n, v) => n + v, 0), 95);
    assert.equal(app.hasEmbedding?.[0], 0);
  }
});

test("只有相互竞争且另一片段有同号点名证据时，才禁止无点名链拿这一号", () => {
  const z = Float64Array.of(0.92, 0.3, 0.83, 0.2);
  assert.deepEqual(competingAppearance(z, [1, 2], [[1], [0]], [0, 1], new Set(), 0.5), new Set([0]));
  assert.equal(competingAppearance(z, [1, 2], [[], []], [0, 1], new Set(), 0.5).size, 0);
  assert.equal(competingAppearance(z, [1, 2], [[1], [0]], [0, 2], new Set(), 0.5).size, 0);
});

test("全流程：较长的未点名同衣框不能挤掉有可信点名接续的短段", () => {
  const { main, app } = buildScene(90, (i) => {
    const actors: Actor[] = [{ cx: 575, who: 1 }, { cx: 790, who: 2 }];
    if (i < 30 || i >= 43) actors.push({ cx: 210, who: 0 });
    if (i >= 30) actors.push({ cx: 965, who: 3, look: 0 });
    return actors;
  });
  const clicks = [{ pts: 0, points: [
    { dancer: 1, x: 0.21, y: 0.7 }, { dancer: 2, x: 0.575, y: 0.7 }, { dancer: 3, x: 0.79, y: 0.7 },
  ] }];
  const video = unifyVideo(main, app)!;
  const plain = toIdentityResult(video, runFrozen(video, 3, clicks, { stitchAppearance: false }));
  const fixed = runIdentity(main, 3, clicks, { colourFallback: app });
  const pick = (labels: IdentityLabel[]) => labels.find((l) => l.pos === 55 && l.dancer === 1)?.det;
  assert.equal(pick(plain.labels), 3, "without anchored competition the longer duplicate wins");
  assert.equal(pick(fixed.labels), 0, "with anchored competition the real shorter track wins");
});

test("可分度差小于归一化噪声下限时不做原子段否决", () => {
  const { main, app } = swapScene();
  const video = unifyVideo(main, app)!;
  const strong = drain(runFeaturePathSteps(video, 3, SWAP_CLICKS, FEATURE_PATH_DEFAULTS));
  const weak = drain(runFeaturePathSteps({
    ...video, calibration: { ...video.calibration, pos: video.calibration.neg + 0.001 },
  }, 3, SWAP_CLICKS, FEATURE_PATH_DEFAULTS));
  assert.ok(strong.veto?.cut);
  assert.equal(weak.veto, undefined);
});

test("扰动取样可重复，不修改原计划，明确区分换图和参数扰动", () => {
  const base = SAMPLE_PLAN_BUDGETS.C;
  const scores = Float64Array.of(0.97, 0.9, 0.91);
  const a = perturbSamplePlan(base, scores, "noise:123:0.02");
  const b = perturbSamplePlan(base, scores, "noise:123:0.02");
  const choose = (p: typeof a) => p.chooseShot!([0, 1, 2], (x, y) => scores[x] > scores[y]);
  assert.deepEqual(Array.from({ length: 10 }, () => choose(a)), Array.from({ length: 10 }, () => choose(b)));
  assert.equal(choose(perturbSamplePlan(base, scores, "rank2")), 2);
  assert.equal(perturbSamplePlan(base, scores, "parameter:perVetoAtom:6").perVetoAtom, 6);
  assert.equal(base.perVetoAtom, 8);
  assert.throws(() => perturbSamplePlan(base, scores, "parameter:perVetoAtom:-1"));
});

test("统一分段：两份 video 的检测对不上、或标定退回备用值时走旧路径并记原因", () => {
  const scene = swapScene();
  const fewer = scene.frames.map((f, i) => (i === 50 ? { ...f, detections: f.detections.slice(0, 2) } : f));
  const mismatched = prepareIdentityVideo(fewer, SIZE, { hz: 10 });
  assert.equal(unifyVideo(scene.main, mismatched), null);
  const viaOld = runIdentity(scene.main, 3, SWAP_CLICKS, { colourFallback: mismatched });
  assert.equal(viaOld.stats.featurePathFallback, 1);
  assert.equal(viaOld.stats.featurePath, undefined);
  const { stats: _a, ...oldRest } = viaOld;
  const { stats: _b, ...forcedRest } = runIdentity(scene.main, 3, SWAP_CLICKS, { colourFallback: mismatched, featurePath: { unified: false } });
  assert.deepEqual(oldRest, forcedRest, "same labels as the old two-pass path");
  // 检测个数相同、但某一帧的原始下标错开了（前面多一个被分数门槛丢掉的框）：也算对不上
  const shifted = scene.frames.map((f, i) => (i === 50
    ? { ...f, detections: [{ bbox: boxAt(50), score: 0.1, hist: null, valid: null }, ...f.detections] }
    : f));
  const shiftedVideo = prepareIdentityVideo(shifted, SIZE, { hz: 10 });
  assert.equal(shiftedVideo.detectionCount, scene.main.detectionCount);
  assert.equal(unifyVideo(scene.main, shiftedVideo), null);

  // 只有 6 帧：凑不出 3 个同人正例，外观标定退回备用值 → 旧路径，原因 2
  const short = buildScene(6, (i) => [{ cx: 300, who: 0 }, { cx: 700 + i, who: 1 }]);
  assert.equal(unifyVideo(short.main, short.app)?.calibration.source, "fallback");
  const r = runIdentity(short.main, 2, [{ pts: 0, points: [{ dancer: 1, x: 0.3, y: 0.7 }, { dancer: 2, x: 0.7, y: 0.7 }] }], { colourFallback: short.app });
  assert.equal(r.stats.featurePathFallback, 2);
});

test("统一分段：osnet 模式默认走特征路径（一遍解完，不调合并层）；unified = false 回到旧路径", () => {
  const { main, app } = swapScene();
  const viaNew = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: app });
  assert.equal(viaNew.stats.featurePath, 1);
  assert.equal("colourFallbackAdded" in viaNew.stats, false);
  assert.equal(viaNew.stats.tracklets, main.tracklets.length);
  assert.equal(viaNew.mergeEvents?.length, 1, "merge events of the tracker survive on the feature path");
  const viaOld = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: app, featurePath: { unified: false } });
  assert.equal(viaOld.stats.featurePath, undefined);
  assert.ok("colourFallbackAdded" in viaOld.stats);
  assert.equal(FEATURE_PATH_DEFAULTS.unified, true);
  assert.equal(FEATURE_PATH_DEFAULTS.stitchAppearance, false);
});

test("统一分段下拼接只按动作：链与主模型的链相同；按外观拼接是另一种接法", () => {
  // 1 号站着不动，3.0 秒起消失 1.3 秒再在原地出现（动作接续最多 1.2 秒，接不上；外观拼接 1.5 秒以内能接）
  const scene = buildScene(90, (i) => {
    const out: Actor[] = [{ cx: 600, who: 1 }, { cx: 880, who: 2 }];
    if (i < 30 || i >= 43) out.push({ cx: 300, who: 0 });
    return out;
  });
  const unified = unifyVideo(scene.main, scene.app) as IdentityVideo & AppearanceContext;
  assert.equal(unified.calibration.source, "video");
  const clicks: AnchorClicks[] = [{ pts: 0, points: [{ dancer: 1, x: 0.3, y: 0.7 }, { dancer: 2, x: 0.6, y: 0.7 }, { dancer: 3, x: 0.88, y: 0.7 }] }];
  const anchors = resolveAnchors(unified, clicks, 3);
  const selections = anchors.flatMap((a) => a.labels.map(([det, dancer]) => ({ dancer, det })));
  const { seeds } = mapSeeds(unified, unified.trackletOf, selections);
  const mainChains = stitch(scene.main as IdentityVideo & AppearanceContext, scene.main.tracklets, seeds);
  const byMotion = stitch(unified, unified.tracklets, seeds, { appearance: false });
  const byAppearance = stitch(unified, unified.tracklets, seeds);
  assert.deepEqual(byMotion.chains, mainChains.chains);
  assert.equal(byMotion.appearanceLinks, 0);
  assert.equal(byAppearance.appearanceLinks, 1, "with appearance the 1.3 s gap is bridged");
  assert.notDeepEqual(byAppearance.chains, byMotion.chains);
  // 开关一路传到 runIdentity
  const off = runIdentity(scene.main, 3, clicks, { colourFallback: scene.app });
  const on = runIdentity(scene.main, 3, clicks, { colourFallback: scene.app, featurePath: { stitchAppearance: true } });
  assert.equal(off.stats.appearanceLinks, 0);
  assert.equal(on.stats.appearanceLinks, 1);
  assert.equal(off.stats.chains, mainChains.chains.length);
});

test("特征路径的异步版本与同步版本结果相同，取消时返回 null", async () => {
  const { main, app } = swapScene();
  const sync = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: app });
  let steps = 0;
  const viaAsync = await runIdentityAsync(main, 3, SWAP_CLICKS, { pause: async () => { steps += 1; } }, { colourFallback: app });
  assert.deepEqual(viaAsync, sync);
  assert.ok(steps > 5, "yields between the big steps");
  let n = 0;
  const cancelled = await runIdentityAsync(main, 3, SWAP_CLICKS, { pause: async () => { n += 1; }, isCurrent: () => n < 3 }, { colourFallback: app });
  assert.equal(cancelled, null);
});

// ---------- 第 3 步：原子段否决 ----------

test("原子段：跟踪段在并框事件处切开；被点成两个号的原子段不进库", () => {
  const { main, app } = swapScene();
  const unified = unifyVideo(main, app) as IdentityVideo;
  const anchors = resolveAnchors(unified, SWAP_CLICKS, 3);
  const atoms = buildAtoms(unified, anchors);
  assert.equal(atoms.atoms.length, unified.tracklets.length + 1, "the kept tracklet is split at the merge event");
  const kept = unified.tracklets[(unified.mergeEvents ?? [])[0].kept[0]];
  const first = atoms.atomOf[kept[0]];
  const last = atoms.atomOf[kept[kept.length - 1]];
  assert.notEqual(first, last);
  assert.equal(unified.detPos[atoms.atoms[last][0]], 30, "the second atom starts at the event frame");
  assert.equal(atoms.anchorOf.get(first), 1);
  assert.equal(atoms.anchorOf.has(last), false);
  assert.equal(atoms.clash.size, 0);
  // 被点名点中的原子段是库，不拿来验；验的只有号是传过来的那一段
  const plainChecks = vetoChecks(unified, atoms, runFrozen(unified, 3, SWAP_CLICKS, { stitchAppearance: false }), FEATURE_PATH_DEFAULTS);
  assert.deepEqual(plainChecks.map((c) => c.atom), [last]);
  // 同一个原子段在两次点名里被点成 1 和 2 → clash，不进任何人的库。
  // 这里 2 号别处没被点过：540 那条并框之后的段是从 2 秒那次点名传来的 2，但 2 号的库是空的 → 没法验。
  // （clash 段要是进了库，2 号的库就是它自己——1 号的样子——这段就会被拿去比、得出结论。）
  const clashClicks: AnchorClicks[] = [
    { pts: 0, points: [{ dancer: 1, x: 0.54, y: 0.7 }, { dancer: 3, x: 0.9, y: 0.7 }] },
    { pts: 2, points: [{ dancer: 2, x: 0.54, y: 0.7 }] },
  ];
  const withClash = buildAtoms(unified, resolveAnchors(unified, clashClicks, 3));
  assert.deepEqual(Array.from(withClash.clash), [first]);
  const run = runFrozen(unified, 3, clashClicks, { stitchAppearance: false });
  const afterMerge = vetoChecks(unified, withClash, run, FEATURE_PATH_DEFAULTS).find((c) => c.start === 3);
  assert.equal(afterMerge?.label, 2);
  assert.equal(afterMerge?.verdict, "untested");
  assert.equal(afterMerge?.other, 0);
});

test("原子段否决：并框后跟踪换了人，点名传过来的号被外观否决，切下来重解后两个人都标对", () => {
  const scene = swapScene();
  const { main, app } = scene;
  const noVeto = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: app, featurePath: { veto: false } });
  const oldPath = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: app, featurePath: { unified: false } });
  const veto = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: app, debug: true });
  // 不否决（和旧路径）：并框之后 540 那个框一直是硬号 1（其实是 2），走开的 A 被排除法标成 2
  assert.equal(tally(scene, noVeto.labels).wrong, 90);
  assert.equal(tally(scene, oldPath.labels).wrong, 90);
  const wrongHard = noVeto.labels.filter((l) => l.pos >= 35 && l.dancer === 1 && scene.who.get(`${l.pos}|${l.det}`) === 1);
  assert.equal(wrongHard.length, 45);
  assert.ok(wrongHard.every((l) => l.source === "hard"));
  // 否决：全对
  assert.deepEqual(tally(scene, veto.labels), { right: 230, wrong: 0 });
  assert.equal(veto.stats.vetoCuts, 1);
  assert.equal(veto.stats.vetoReverted, 0);
  assert.equal(veto.stats.vetoUnresolved, 0);
  const checks = (veto.debug as { veto: { checks: { start: number; label: number; other: number; m: number; verdict: string; after?: number | null }[] } }).veto.checks;
  const hit = checks.filter((c) => c.verdict === "veto");
  assert.equal(hit.length, 1);
  assert.equal(hit[0].start, 3);
  assert.equal(hit[0].label, 1);
  assert.equal(hit[0].other, 2);
  assert.equal(hit[0].after, 2);
  assert.ok(hit[0].m > 0.8, `margin ${hit[0].m}`);
  // 门槛调到够不着：不否决，错还在
  const tooHigh = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: app, featurePath: { vetoBeta: 9, vetoWeak: 8 } });
  assert.equal(tally(scene, tooHigh.labels).wrong, 90);
  assert.equal(tooHigh.stats.vetoCuts, 0);
  assert.equal(FEATURE_PATH_DEFAULTS.veto, true);
  assert.equal(FEATURE_PATH_DEFAULTS.vetoBeta, 0.3);
});

test("原子段否决：不到 vetoMinSeconds 或样本不足 vetoMinSamples 的段不下结论", () => {
  const { main, app } = swapScene();
  const unified = unifyVideo(main, app) as IdentityVideo;
  const run = runFrozen(unified, 3, SWAP_CLICKS, { stitchAppearance: false });
  const atoms = buildAtoms(unified, run.anchors);
  const verdictOf = (fp: Partial<typeof FEATURE_PATH_DEFAULTS>) =>
    vetoChecks(unified, atoms, run, { ...FEATURE_PATH_DEFAULTS, ...fp }).find((c) => c.label === 1 && c.start === 3);
  assert.equal(verdictOf({})?.verdict, "veto");
  assert.equal(verdictOf({})?.samples, 20);
  // 这段 5 秒 50 框、20 张样本
  assert.equal(verdictOf({ vetoMinSeconds: 5.0 })?.verdict, "veto");
  assert.equal(verdictOf({ vetoMinSeconds: 5.1 })?.verdict, "untested");
  assert.equal(verdictOf({ vetoMinSamples: 20 })?.verdict, "veto");
  assert.equal(verdictOf({ vetoMinSamples: 21 })?.verdict, "untested");
  assert.ok((verdictOf({ vetoMinSamples: 21 })?.m as number) > 0.8, "the margin is still reported");
  const kept = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: app, featurePath: { vetoMinSeconds: 5.1 } });
  assert.equal(kept.stats.vetoCuts, 0);
  assert.equal(kept.stats.vetoDoubts, 0);
});

test("原子段否决：两侧点名都证实的段，外观再不像也不否决", () => {
  // 540 那个框在 3.5–5.9 秒外观像 2 号、6.0 秒起又像 1 号；5.0–5.9 秒旁边出现一条短轨迹再消失（第二个并框事件）。
  // 7.5 秒第二次点名把 540 点成 1：中间那段夹在两次点名之间、两边都点成 1。
  const scene = buildScene(100, (i) => {
    const out: Actor[] = [];
    if (i < 30) out.push({ cx: 540, who: 0 }, { cx: 140 + 12 * i, who: 1 });
    else if (i < 35) out.push({ cx: 540, who: -1, look: -1, w: 150, score: 0.45 });
    else out.push({ cx: 540, who: 0, look: i < 60 ? 1 : 0 });
    if (i >= 50 && i < 60) out.push({ cx: 400, who: 3 });
    out.push({ cx: 900, who: 2 });
    return out;
  });
  const second: AnchorClicks = { pts: 7.5, points: [{ dancer: 1, x: 0.54, y: 0.7 }, { dancer: 3, x: 0.9, y: 0.7 }] };
  const both = runIdentity(scene.main, 3, [...SWAP_CLICKS, second], { colourFallback: scene.app, debug: true });
  const checksOf = (r: typeof both) => (r.debug as { veto: { checks: { start: number; verdict: string; m: number }[] } }).veto.checks;
  assert.equal(checksOf(both).find((c) => c.start === 3)?.verdict, "confirmed");
  assert.equal(both.stats.vetoCuts, 0);
  assert.equal(both.labels.filter((l) => l.pos >= 35 && l.pos < 60 && l.dancer === 1).length, 25, "the middle stretch keeps number 1");
  // 只有第一次点名时，同一段没有被证实，会被否决
  const single = runIdentity(scene.main, 3, SWAP_CLICKS, { colourFallback: scene.app, debug: true });
  assert.equal(checksOf(single).find((c) => c.start === 3)?.verdict, "veto");
  assert.equal(single.stats.vetoCuts, 1);
});

test("否决后的切口：被否决的原子段单独成链，带上不许拿的号", () => {
  const { main, app } = swapScene();
  const unified = unifyVideo(main, app) as IdentityVideo;
  const run = runFrozen(unified, 3, SWAP_CLICKS, { stitchAppearance: false });
  const atoms = buildAtoms(unified, run.anchors);
  const checks = vetoChecks(unified, atoms, run, FEATURE_PATH_DEFAULTS);
  const vetoed = checks.find((c) => c.verdict === "veto");
  assert.ok(vetoed);
  const refs = atoms.atoms[vetoed.atom];
  const before = run.finalSet.trackOf[refs[0]];
  const { trackSet, banned } = cutVetoed(unified, run.finalSet, atoms, checks);
  const after = trackSet.trackOf[refs[0]];
  assert.notEqual(after, before, "the vetoed atom left its chain");
  assert.deepEqual(Array.from(trackSet.tracks[after]), Array.from(refs), "the new chain is exactly the atom");
  assert.equal(trackSet.tracks[before].length, 30, "the anchored part stays on the old chain");
  assert.deepEqual(Array.from(banned), [[after, [1]]]);
  // 没有否决时原样返回
  const none = cutVetoed(unified, run.finalSet, atoms, checks.map((c) => ({ ...c, verdict: "ok" as const })));
  assert.equal(none.trackSet, run.finalSet);
  assert.equal(none.banned.size, 0);
});

test("禁号（外观分配）：被禁的号不由外观分配给回这条链", () => {
  // 1 号 0–3 秒在 300，消失 2 秒后在 300 再出现（新链，外观就是 1 号）；2 号一直在 760。
  const scene = buildScene(90, (i) => {
    const out: Actor[] = [{ cx: 760, who: 1 }];
    if (i < 30 || i >= 50) out.push({ cx: 300, who: 0 });
    return out;
  });
  const unified = unifyVideo(scene.main, scene.app) as IdentityVideo & AppearanceContext;
  const clicks: AnchorClicks[] = [{ pts: 0, points: [{ dancer: 1, x: 0.3, y: 0.7 }, { dancer: 2, x: 0.76, y: 0.7 }] }];
  const anchors = resolveAnchors(unified, clicks, 2);
  const set = chainTrackSet(unified.tracklets, unified.tracklets.map((_, t) => [t]), unified.detectionCount);
  const later = set.trackOf[unified.frameStart[60]];
  assert.equal(set.tracks[later].length, 40);
  const free = runCombo(unified, set, anchors, [1, 2], RECLAIM_DEFAULTS, unified.medianHeight);
  const pid = free.pieces.pidOfDet[unified.frameStart[60]];
  assert.equal(free.labels.get(pid), 1);
  assert.equal(free.source.get(pid), "appearance");
  const withBan = runCombo(unified, set, anchors, [1, 2], RECLAIM_DEFAULTS, unified.medianHeight, { banned: new Map([[later, [1]]]) });
  assert.equal(withBan.labels.has(withBan.pieces.pidOfDet[unified.frameStart[60]]), false, "nobody else is free either: left without a number");
  assert.equal(withBan.candAssignment.size, 0);
  // 禁别的链不影响它
  const elsewhere = runCombo(unified, set, anchors, [1, 2], RECLAIM_DEFAULTS, unified.medianHeight, { banned: new Map([[later + 99, [1]]]) });
  assert.equal(elsewhere.labels.get(elsewhere.pieces.pidOfDet[unified.frameStart[60]]), 1);
});

test("禁号（规则 1、规则 2）：按位置接续、按排除法都不许把被禁的号给回去", () => {
  const boxOf = (cx: number) => [cx - 60, 240, cx + 60, 600];
  const chain = (id: number, start: number, end: number, dancer: number | null, cx: number, banned?: number[]): ClaimChain =>
    ({ id, start, end, dancer, firstBox: boxOf(cx), lastBox: boxOf(cx), z: null, ...(banned ? { banned } : {}) });
  // 规则 1：1 号的链 0–3 秒结束在 300，没号的链 3.1 秒在同一个位置开始 → 按位置接成 1
  const rule1 = (banned?: number[]) => secondClaim(
    [chain(0, 0, 3, 1, 300), chain(1, 3.1, 4.5, null, 300, banned), chain(2, 0, 4.5, 2, 800)], [1, 2, 3], RECLAIM_DEFAULTS, 360).records;
  assert.deepEqual(rule1().map((r) => [r.chain, r.number, r.ruleNo]), [[1, 1, 1]]);
  assert.deepEqual(rule1([1]), [], "banned: position continuation refuses");
  assert.deepEqual(rule1([3]).map((r) => [r.chain, r.number, r.ruleNo]), [[1, 1, 1]], "another number banned: no effect");
  // 规则 2：2、3 号的链一直在，没号的长链只剩 1 号可拿 → 排除法给 1
  const rule2 = (banned?: number[]) => secondClaim(
    [chain(0, 0, 10, 2, 300), chain(1, 0, 10, 3, 800), chain(2, 4, 9, null, 550, banned)], [1, 2, 3], RECLAIM_DEFAULTS, 360).records;
  assert.deepEqual(rule2().map((r) => [r.chain, r.number, r.ruleNo]), [[2, 1, 2]]);
  assert.deepEqual(rule2([1]), [], "banned: the pool is empty");
  // 被禁的号从候选池里去掉后，只剩一个号时排除法给那个号
  const narrowed = secondClaim([chain(0, 0, 10, 3, 800), chain(2, 4, 9, null, 550, [1])], [1, 2, 3], RECLAIM_DEFAULTS, 360).records;
  assert.deepEqual(narrowed.map((r) => [r.chain, r.number, r.ruleNo]), [[2, 2, 2]]);
});

test("存疑：余量在存疑区间的段号保留、标成没把握（0.8），这些帧里排除法不补", () => {
  // 「换人」场景 + 4 号：0–3.9 秒站在 740，之后消失；5.5–7.4 秒 740 又出现一个没有特征的强框（2 秒，规则 2 嫌短）。
  const scene = buildScene(80, (i) => {
    const out = swapTimeline(i);
    if (i < 40) out.push({ cx: 740, who: 3 });
    if (i >= 55 && i < 75) out.push({ cx: 740, who: 3, look: -1 });
    return out;
  });
  const clicks: AnchorClicks[] = [{ pts: 0, points: [...SWAP_CLICKS[0].points, { dancer: 4, x: 0.74, y: 0.7 }] }];
  // 把否决门槛抬到够不着：余量约 1.0 落在 [vetoWeak, vetoBeta) 里 → 存疑
  const doubt = runIdentity(scene.main, 4, clicks, { colourFallback: scene.app, featurePath: { vetoBeta: 9 } });
  assert.equal(doubt.stats.vetoCuts, 0);
  assert.equal(doubt.stats.vetoDoubts, 1);
  const marked = doubt.labels.filter((l) => l.mergeTime !== undefined);
  assert.equal(marked.length, 50);
  assert.equal(doubt.stats.labelledDoubt, 50);
  assert.ok(marked.every((l) => l.dancer === 1 && l.source === "hard" && l.mergeTime === 3 && l.pos >= 30), "only the doubted stretch of number 1");
  assert.equal(doubt.labels.filter((l) => l.dancer === 1 && l.pos < 30).every((l) => l.mergeTime === undefined), true);
  const withDoubt = peopleAt(scene, 4, doubt.labels, 6.5);
  assert.equal(withDoubt.get(1), 0.8);
  assert.equal(withDoubt.has(4), false, "a doubtful peer: elimination must not fill the 4th box");
  // 对照：不验（没有存疑标记）时 1 号把握度是 1，排除法把 4 号补上了
  const plain = runIdentity(scene.main, 4, clicks, { colourFallback: scene.app, featurePath: { veto: false } });
  assert.equal(plain.labels.some((l) => l.mergeTime !== undefined), false);
  const withoutDoubt = peopleAt(scene, 4, plain.labels, 6.5);
  assert.equal(withoutDoubt.get(1), 1);
  assert.equal(withoutDoubt.get(4), 0.6);
});

test("悬空：被否决的段没人接手时，同时段拿着「它更像的那个号」的框标成没把握，排除法不把被否决的号补回去", () => {
  // 「换人」场景 + 7.0 秒第二次点名：把往左走开的那个框点成 2（1 号没点）。540 那段更像 2，但 2 被点名占着。
  const scene = swapScene();
  const clicks: AnchorClicks[] = [...SWAP_CLICKS, { pts: 7.0, points: [{ dancer: 2, x: 0.06, y: 0.7 }, { dancer: 3, x: 0.9, y: 0.7 }] }];
  const r = runIdentity(scene.main, 3, clicks, { colourFallback: scene.app, debug: true });
  assert.equal(r.stats.vetoCuts, 1);
  assert.equal(r.stats.vetoUnresolved, 1);
  assert.equal(r.stats.vetoReverted, 0);
  const check = (r.debug as { veto: { checks: { verdict: string; after?: number | null; other: number }[] } }).veto.checks.find((c) => c.verdict === "veto");
  assert.equal(check?.after, null);
  assert.equal(check?.other, 2);
  assert.equal(r.labels.some((l) => l.pos >= 35 && l.dancer === 1), false, "the vetoed number is gone from the vetoed stretch");
  const marked = r.labels.filter((l) => l.mergeTime !== undefined);
  assert.equal(marked.length, 45);
  assert.ok(marked.every((l) => l.dancer === 2 && l.mergeTime === 3 && l.pos >= 35));
  const people = peopleAt(scene, 3, r.labels, 6.0);
  assert.equal(people.get(2), 0.8);
  assert.equal(people.has(1), false, "elimination must not put the vetoed number back");
  // 对照：去掉这些标记，排除法就把 1 号补回 540 那个框
  const stripped = r.labels.map(({ mergeTime: _m, ...l }) => l);
  assert.equal(peopleAt(scene, 3, stripped, 6.0).get(1), 0.6);
});

// ---------- 第 4 步：余量门 ----------

/**
 * 1、2、3 号 0–3 秒各站一处并被点名，然后都消失；5.5 秒起出现两条新轨迹：X 就是 1 号；Y 最像 1 号、其次像 2 号
 *（同帧互斥，Y 只能拿第二像的 2）。另有一条没有特征的长轨迹在 3 号的位置（只剩 3 号可拿，规则 2 给号）。
 */
function crowdedScene(): Scene {
  return buildScene(100, (i, noise) => {
    const out: Actor[] = [];
    if (i < 30) out.push({ cx: 200, who: 0 }, { cx: 500, who: 1 }, { cx: 800, who: 2 });
    if (i >= 55) {
      out.push({ cx: 200, who: 0 });
      out.push({ cx: 500, who: 0, embedding: blendOf(0, 0.78, 1, 0.7, noise) });
      out.push({ cx: 800, who: 2, look: -1 });
    }
    return out;
  });
}
const CROWDED_CLICKS: AnchorClicks[] = [{ pts: 0, points: [
  { dancer: 1, x: 0.2, y: 0.7 }, { dancer: 2, x: 0.5, y: 0.7 }, { dancer: 3, x: 0.8, y: 0.7 },
] }];

test("余量门：被同帧互斥挤到第二像的号不给；规则给的号不受影响", () => {
  const scene = crowdedScene();
  const at = (r: { labels: IdentityLabel[] }, pos: number, det: number) => r.labels.find((l) => l.pos === pos && l.det === det);
  const open = runIdentity(scene.main, 3, CROWDED_CLICKS, { colourFallback: scene.app, featurePath: { assignMargin: null }, debug: true });
  // 不设门：X = 1（外观），Y = 2（外观，但它其实更像 1），第三条 = 3（规则 2）
  assert.equal(at(open, 70, 0)?.dancer, 1);
  assert.equal(at(open, 70, 1)?.dancer, 2);
  assert.equal(at(open, 70, 1)?.source, "appearance");
  assert.equal(at(open, 70, 2)?.dancer, 3);
  assert.equal(at(open, 70, 2)?.source, "rule2");
  assert.equal(open.stats.assignMarginDropped, undefined);
  const run = open.debug as { final: Parameters<typeof appearanceMargins>[1]; numbers: number[] };
  const unified = unifyVideo(scene.main, scene.app) as IdentityVideo;
  const margins = appearanceMargins(unified, run.final, run.numbers);
  const pidOf = (pos: number, det: number) => run.final.pieces.pidOfDet[unified.frameStart[pos] + det];
  assert.ok((margins.get(pidOf(70, 0)) as number) > 0.2, `X leads clearly: ${margins.get(pidOf(70, 0))}`);
  assert.ok((margins.get(pidOf(70, 1)) as number) < 0, `Y's number is not its best: ${margins.get(pidOf(70, 1))}`);
  assert.equal(margins.has(pidOf(70, 2)), false, "rule 2 pieces are not in the table");
  assert.equal(margins.has(pidOf(10, 0)), false, "hard pieces are not in the table");
  // 设门（默认 0.05，以及 0）：Y 没号，X 和规则 2 的号还在
  for (const assignMargin of [FEATURE_PATH_DEFAULTS.assignMargin, 0]) {
    const gated = runIdentity(scene.main, 3, CROWDED_CLICKS, { colourFallback: scene.app, featurePath: { assignMargin } });
    assert.equal(at(gated, 70, 1), undefined);
    assert.equal(at(gated, 70, 0)?.dancer, 1);
    assert.equal(at(gated, 70, 2)?.dancer, 3);
    assert.equal(gated.stats.assignMarginDropped, 45);
    assert.equal(gated.stats.labelledDetections, gated.labels.length);
    assert.equal(gated.labels.length, open.labels.length - 45);
    assert.equal(gated.stats.labelledAppearance, open.stats.labelledAppearance - 45);
  }
  assert.equal(FEATURE_PATH_DEFAULTS.assignMargin, 0.05);
  // 门槛高到 X 也过不了时，X 的号也去掉（门看的是余量，不是来源）
  const strict = runIdentity(scene.main, 3, CROWDED_CLICKS, { colourFallback: scene.app, featurePath: { assignMargin: 5 } });
  assert.equal(at(strict, 70, 0), undefined);
  assert.equal(at(strict, 70, 2)?.dancer, 3);
});

// ---------- 第 5 步：取样计划 ----------

test("取样计划：只看框、跟踪结果和点名；每类原子段的张数", () => {
  // 「换人」场景 + 一条 0.7 秒的短轨迹（2.0–2.6 秒在 300，不是点名段）
  const timeline = (i: number): Actor[] => [...swapTimeline(i), ...(i >= 60 && i < 67 ? [{ cx: 300, who: 3 }] : [])];
  const scene = buildScene(80, timeline);
  const { main } = scene;
  // 先不算点名加密（anchorNear = 0），看每类原子段自己的张数
  const budgetA = { ...SAMPLE_PLAN_BUDGETS.A, anchorNear: 0 };
  const plan = planAppearanceSamples(main, 3, SWAP_CLICKS, budgetA);
  const atoms = buildAtoms(main, resolveAnchors(main, SWAP_CLICKS, 3));
  const countIn = (refs: Int32Array) => Array.from(refs).filter((g) => plan.want[g]).length;
  const atomAt = (pos: number, cx: number) => {
    for (let g = main.frameStart[pos]; g < main.frameStart[pos + 1]; g += 1) {
      if (Math.abs((main.bbox[g * 4] + main.bbox[g * 4 + 2]) / 2 - cx) < 1) return atoms.atoms[atoms.atomOf[g]];
    }
    throw new Error(`no box at ${pos} / ${cx}`);
  };
  // 点名段（540 那条并框之前的 3 秒、左边走来的 2 号、一直站着的 3 号）：至少 12 张
  assert.equal(countIn(atomAt(10, 540)), 12);
  assert.equal(countIn(atomAt(10, 900)), 12);
  assert.ok(countIn(atomAt(10, 260)) >= 12);
  // 要验的段（540 那条并框之后的 5 秒：号是点名传过来的）：至少 8 张，都是干净框
  const toVerify = atomAt(60, 540);
  assert.equal(countIn(toVerify), 8);
  assert.ok(Array.from(toVerify).filter((g) => plan.want[g]).every((g) => main.clean[g] === 1 && main.detPos[g] >= 35));
  // 普通的段（走开的那条，4.5 秒）：每秒 1 张、至少 5 张
  assert.equal(countIn(atomAt(60, 180)), 5);
  // 不到 1 秒的非点名段：预算 A 不取；预算 B（0.5 秒起取）取
  assert.equal(countIn(atomAt(62, 300)), 0);
  const planB = planAppearanceSamples(main, 3, SWAP_CLICKS, { ...SAMPLE_PLAN_BUDGETS.B, anchorNear: 0 });
  assert.equal(Array.from(atomAt(62, 300)).filter((g) => planB.want[g]).length, 5);
  // 清单与 want 一致，按 (pos, det) 升序，都是干净框
  assert.equal(plan.boxes.length, plan.stats.count);
  assert.equal(plan.boxes.length, plan.want.reduce((a, b) => a + b, 0));
  for (let i = 1; i < plan.boxes.length; i += 1) {
    const a = plan.boxes[i - 1];
    const b = plan.boxes[i];
    assert.ok(a.pos < b.pos || (a.pos === b.pos && a.det < b.det));
  }
  assert.equal(plan.stats.vetoAtoms, 1);
  assert.equal(plan.stats.anchorAtoms, 3);
  // 不碰特征：把特征全换掉（或全拿掉），计划一样
  const noise = rng(99);
  const shuffled = scene.frames.map((f) => ({ ...f, detections: f.detections.map((d) => ({ ...d, embedding: embeddingOf(Math.floor((noise() + 0.5) * 4), noise) })) }));
  const other = prepareIdentityVideo(shuffled, SIZE, { hz: 10, colourCues: false, tracking: "auto" });
  assert.deepEqual(planAppearanceSamples(other, 3, SWAP_CLICKS, budgetA).boxes, plan.boxes);
  // 默认档
  assert.deepEqual(planAppearanceSamples(main, 3, SWAP_CLICKS).boxes, planAppearanceSamples(main, 3, SWAP_CLICKS, SAMPLE_PLAN_DEFAULTS).boxes);
});

test("取样计划：只取干净框——和别人叠在一起的框分数再高也不取", () => {
  // 1 号站在 300；2.0–2.9 秒有人贴着他站（两个框重叠，这 10 帧 1 号的框分数反而最高）。
  const scene = buildScene(60, (i) => {
    const crowded = i >= 20 && i < 30;
    const out: Actor[] = [{ cx: 300, who: 0, score: crowded ? 0.99 : 0.9 }, { cx: 800, who: 1 }];
    if (crowded) out.push({ cx: 350, who: 2, score: 0.6 });
    return out;
  });
  const { main } = scene;
  const clicks: AnchorClicks[] = [{ pts: 0, points: [{ dancer: 1, x: 0.3, y: 0.7 }, { dancer: 2, x: 0.8, y: 0.7 }] }];
  const plan = planAppearanceSamples(main, 2, clicks, { ...SAMPLE_PLAN_BUDGETS.A, anchorNear: 0 });
  let overlapped = 0;
  for (let g = 0; g < main.detectionCount; g += 1) {
    if (main.detPos[g] >= 20 && main.detPos[g] < 30 && (main.bbox[g * 4] + main.bbox[g * 4 + 2]) / 2 < 400) {
      overlapped += 1;
      assert.equal(main.clean[g], 0);
      assert.equal(plan.want[g], 0, `frame ${main.detPos[g]}: an overlapped box must not be planned`);
    }
  }
  assert.equal(overlapped, 20);
  assert.ok(plan.boxes.length >= 24);
  for (let g = 0; g < main.detectionCount; g += 1) if (plan.want[g]) assert.equal(main.clean[g], 1);
});

test("取样计划：点名前后 2 秒加密；有拼接候选的跟踪段头尾补截图（预算 C）", () => {
  // 1 号站在 300，10 秒；3.0 秒起消失 1.3 秒再出现（有拼接候选）。2 号一直在 760。点名在 6 秒。
  const scene = buildScene(100, (i) => {
    const out: Actor[] = [{ cx: 760, who: 1 }];
    if (i < 30 || i >= 43) out.push({ cx: 300, who: 0 });
    return out;
  });
  const { main } = scene;
  const clicks: AnchorClicks[] = [{ pts: 6, points: [{ dancer: 1, x: 0.3, y: 0.7 }, { dancer: 2, x: 0.76, y: 0.7 }] }];
  const near = (plan: { want: Uint8Array }, cx: number, lo: number, hi: number) => {
    let n = 0;
    for (let g = 0; g < main.detectionCount; g += 1) {
      const t = main.pts[main.detPos[g]];
      if (plan.want[g] && Math.abs((main.bbox[g * 4] + main.bbox[g * 4 + 2]) / 2 - cx) < 1 && t >= lo - 1e-9 && t <= hi + 1e-9) n += 1;
    }
    return n;
  };
  const planA = planAppearanceSamples(main, 2, clicks, SAMPLE_PLAN_BUDGETS.A);
  const sparse = planAppearanceSamples(main, 2, clicks, { ...SAMPLE_PLAN_BUDGETS.A, anchorNear: 0 });
  // 2 号那条 10 秒只有 12 张（点名段），点名前后 2 秒里本来只有 4–5 张；加密后这 4 秒里至少 10 张
  assert.ok(near(sparse, 760, 4, 8) <= 6, `without densifying: ${near(sparse, 760, 4, 8)}`);
  assert.ok(near(planA, 760, 4, 8) >= 10, `with densifying: ${near(planA, 760, 4, 8)}`);
  assert.ok(near(planA, 300, 4, 8) >= 10);
  // 预算 C：前一段的尾 3 秒、后一段的头 3 秒各补 3 张
  const planC = planAppearanceSamples(main, 2, clicks, SAMPLE_PLAN_BUDGETS.C);
  assert.equal(planC.stats.edgeTracks, 2);
  assert.equal(planA.stats.edgeTracks, 0);
  assert.ok(planC.stats.count > planA.stats.count);
  for (let g = 0; g < main.detectionCount; g += 1) assert.ok(!planA.want[g] || planC.want[g], "C only adds to A");
  // 前一段 0–2.9 秒：边缘的 3 个等宽格均取最高质量，同档同分取各格第一帧。
  assert.equal(near(planA, 300, 2.9, 2.9), 0);
  assert.equal(near(planC, 300, 1, 1), 1);
  assert.equal(near(planC, 300, 2, 2), 1);
  assert.equal(near(planC, 300, 0, 2.9), near(planA, 300, 0, 2.9) + 2);
  const narrow = planAppearanceSamples({ ...main, params: { ...main.params, stitchWindow: 0.2 } }, 2, clicks, SAMPLE_PLAN_BUDGETS.C);
  assert.equal(near(narrow, 300, 1, 1), 0);
  assert.ok(near(narrow, 300, 2.7, 2.9) >= 2);
  const distant = { ...main, bbox: main.bbox.slice() };
  const restart = distant.tracklets.find((t) => distant.detPos[t[0]] === 43)!;
  for (const g of restart) {
    distant.bbox[g * 4] += 2000;
    distant.bbox[g * 4 + 2] += 2000;
  }
  assert.equal(planAppearanceSamples(distant, 2, clicks, SAMPLE_PLAN_BUDGETS.C).stats.edgeTracks, 0);
});

test("取样预算有上下界：干净框不足不取，长段按上限，短段不升为待验预算", () => {
  const { main } = buildScene(90, (i) => [
    { cx: 200, who: 0 }, ...(i < 5 ? [{ cx: 820, who: 1 }] : []),
  ]);
  const clicks = [{ pts: 0, points: [{ dancer: 1, x: 0.2, y: 0.7 }] }];
  const base = { ...SAMPLE_PLAN_BUDGETS.A, perAnchorAtom: 0, anchorNear: 0, minSeconds: 0,
    perVetoAtom: 8, ratePerSecond: 10, maxPerAtom: 4, minPerAtom: 2 };
  const run = runFrozen(main, 2, clicks);
  const short = main.tracklets.find((t) => t.length === 5)!;
  const final = { ...run.final, source: new Map(run.final.source) };
  final.source.set(final.pieces.pidOfDet[short[0]], "hard");
  const plan = planAppearanceSamples(main, 2, clicks, base, { final });
  assert.equal(plan.stats.vetoAtoms, 0);
  assert.equal(plan.boxes.length, 8);
  const strict = planAppearanceSamples(main, 2, clicks, { ...base, minClean: 6 }, { final });
  assert.equal(strict.stats.sampledAtoms, 1);
  assert.equal(strict.boxes.length, 4);
});

test("fused 仍然走旧双路，不使用统一特征分段", () => {
  const { main, app } = swapScene();
  const fused = { ...app, appearanceMode: "fused" as const };
  const result = runIdentity(main, 3, SWAP_CLICKS, { colourFallback: fused, featurePath: { unified: true } });
  assert.equal(result.stats.featurePath, undefined);
  assert.ok("colourFallbackAdded" in result.stats);
});

test("否决在链头不产生空链，且只封住原子段，后续仍能拿原编号", () => {
  const { main } = buildScene(12, () => [{ cx: 300, who: 0 }]);
  const set = chainTrackSet(main.tracklets, [[0]], main.detectionCount);
  for (const [first, last] of [[0, 3], [4, 7]]) {
    const refs = set.tracks[0].slice(first, last + 1);
    const atoms = { ...buildAtoms(main, []), atoms: [refs] };
    const check = { atom: 0, start: first / 10, end: last / 10, label: 1, other: 2,
      z: 0, zOther: 1, m: 1, samples: 5, verdict: "veto" as const };
    const { trackSet, banned } = cutVetoed(main, set, atoms, [check]);
    assert.ok(trackSet.tracks.every((t) => t.length));
    const excluded = trackSet.trackOf[first];
    assert.deepEqual(trackSet.tracks[excluded], refs);
    assert.deepEqual(banned.get(excluded), [1]);
    assert.equal(banned.has(trackSet.trackOf[last + 1]), false);
  }
});

test("独立外观分配不被未来并框追溯降级；已发生的并框仍然降级", () => {
  const scene = buildScene(12, () => [{ cx: 300, who: 0 }, { cx: 640, who: 1 }]);
  const { main } = scene;
  const run = runFrozen(main, 2, []);
  const early = main.tracklets[0][5], late = main.tracklets[0][8], at = main.tracklets[0][6];
  const pid = run.final.pieces.pidOfDet[early];
  run.final.labels.set(pid, 1);
  run.final.source.set(pid, "appearance");
  const dancerOf = new Int32Array(main.detectionCount);
  for (const g of main.tracklets[0]) dancerOf[g] = 1;
  const raw = { time: 0.7, pos: 7, tracks: [0, 1], lost: [0], kept: [1],
    dets: [at, main.tracklets[1][6]], cx: 300, cy: 400, h: 360 };
  const events = eventsWithDancers(main, [raw], dancerOf, main.tracklets, main.trackletOf);
  assert.equal(inferredMergeTimes(main, run, events, dancerOf)[early], 0.7);
  const fixed = inferredMergeTimes(main, run, events, dancerOf, undefined, true);
  assert.ok(Number.isNaN(fixed[early]));
  assert.equal(fixed[late], 0.7);
});

test("存疑只降低原来的传播号，不降低后来分的外观号或不同的编号", () => {
  const { main } = buildScene(12, () => [{ cx: 300, who: 0 }]);
  const run: FeaturePathRun = runFrozen(main, 1, []);
  const g = main.tracklets[0][0], pid = run.final.pieces.pidOfDet[g];
  run.veto = { cut: 0, doubt: 1, reverted: 0, unresolved: 0, atoms: [main.tracklets[0]], checks: [{
    atom: 0, start: 0, end: 1.1, label: 1, other: 2, z: 0.2, zOther: 0.4, m: 0.2, samples: 5, verdict: "doubt",
  }] };
  run.final.labels.set(pid, 1);
  run.final.source.set(pid, "hard");
  assert.equal(toIdentityResult(main, run).labels[0]?.mergeTime, 0);
  run.final.source.set(pid, "appearance");
  assert.equal(toIdentityResult(main, run).labels[0]?.mergeTime, undefined);
  run.final.source.set(pid, "hard");
  run.final.labels.set(pid, 2);
  assert.equal(toIdentityResult(main, run).labels[0]?.mergeTime, undefined);
});

test("取样计划：管线只读计划内的特征；按计划挂特征后否决照样命中", () => {
  const scene = swapScene();
  const plan = planAppearanceSamples(scene.main, 3, SWAP_CLICKS, SAMPLE_PLAN_BUDGETS.A);
  assert.ok(plan.boxes.length > 30 && plan.boxes.length < 80, `planned ${plan.boxes.length} of ${scene.main.detectionCount}`);
  const wanted = new Set(plan.boxes.map((b) => b.pos * 65536 + b.det));
  const planned = scene.frames.map((f, pos) => ({ ...f, detections: f.detections.map((d, det) => {
    if (wanted.has(pos * 65536 + det)) return d;
    const { embedding: _e, ...rest } = d;
    return rest;
  }) }));
  const app = prepareIdentityVideo(planned, SIZE, { hz: 10 });
  assert.equal(app.hasEmbedding?.reduce((a, b) => a + b, 0), plan.boxes.length);
  // 特征数组套一层：读到计划外的下标就抛错
  const guard = (video: IdentityVideo, allow: (g: number) => boolean): IdentityVideo => ({
    ...video,
    embedding: new Proxy(video.embedding as (Float32Array | null)[], {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key) && !allow(Number(key))) throw new Error(`read feature ${key} outside the plan`);
        return Reflect.get(target, key, receiver);
      },
    }),
  });
  const r = runIdentity(scene.main, 3, SWAP_CLICKS, { colourFallback: guard(app, (g) => plan.want[g] === 1) });
  assert.equal(r.stats.featurePath, 1);
  assert.equal(r.stats.vetoCuts, 1);
  assert.deepEqual(tally(scene, r.labels), { right: 230, wrong: 0 });
  // 套子本身管用：一个都不许读时管线会抛错
  assert.throws(() => runIdentity(scene.main, 3, SWAP_CLICKS, { colourFallback: guard(app, () => false) }), /outside the plan/);
});

test("旁路文件：only 返回 false 的框不挂特征（字段不存在）", () => {
  const q = (v: number) => Math.round(((v + 1) / 2) * 65535);
  const values = [1, 0, 0, 1, -1, 0.5];
  const bin = new Uint8Array(values.length * 2);
  values.forEach((v, i) => {
    bin[2 * i] = q(v) & 255;
    bin[2 * i + 1] = q(v) >> 8;
  });
  const rawFrames = [{ t: 0.0, d: [[1, 2, 3, 4, 0.9]] }, { t: 0.1, d: [[10, 0, 20, 30, 0.9], [40, 0, 50, 30, 0.9]] }];
  const sidecar = decodeSidecar({ dim: 2, count: 3, frames: [{ t: 0.0, e: [0] }, { t: 0.1, e: [1, 2] }] }, bin);
  const make = (): VideoDetectionResult => ({
    source: "native", engine: "coreml", platform: "pc", model: "m", detectionFps: 10, durationSeconds: 0.1, imageSize: SIZE,
    frames: [
      { timestamp: 0.0, detections: [{ bbox: { x1: 1, y1: 2, x2: 3, y2: 4 }, score: 0.9, footPoint: { x: 2, y: 4 }, hist: null, valid: null }] },
      { timestamp: 0.1, detections: [
        { bbox: { x1: 10, y1: 0, x2: 20, y2: 30 }, score: 0.9, footPoint: { x: 15, y: 30 }, hist: null, valid: null },
        { bbox: { x1: 40, y1: 0, x2: 50, y2: 30 }, score: 0.9, footPoint: { x: 45, y: 30 }, hist: null, valid: null },
      ] },
    ],
  });
  const all = make();
  assert.deepEqual(attachEmbeddings(all, rawFrames, sidecar), { attached: 3, withFeature: 3 });
  const some = make();
  const seen: [number, number, number][] = [];
  const r = attachEmbeddings(some, rawFrames, sidecar, { only: (t, det, frame) => { seen.push([t, det, frame]); return frame === 1 && det === 1; } });
  assert.deepEqual(r, { attached: 1, withFeature: 3 });
  assert.deepEqual(seen, [[0, 0, 0], [0.1, 0, 1], [0.1, 1, 1]]);
  assert.equal("embedding" in some.frames[0].detections[0], false);
  assert.equal("embedding" in some.frames[1].detections[0], false);
  assert.ok(some.frames[1].detections[1].embedding);
  // 数字参数（stride）照旧
  const strided = make();
  assert.deepEqual(attachEmbeddings(strided, rawFrames, sidecar, 2), { attached: 1, withFeature: 1 });
  assert.deepEqual(attachEmbeddings(make(), rawFrames, sidecar, { stride: 2 }), { attached: 1, withFeature: 1 });
});
