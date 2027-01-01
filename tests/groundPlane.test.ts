// 2026-11-22 真机反馈：视频里明明是前三后二，队形图上是挤在一起的一排。
// 没校准时舞台位置就是画面位置按比例缩放；机位低而远时，前后差半步在画面里只有十来个像素。
// 这里用一台已知参数的针孔相机合成画面（位置都以米给出），看识别出来的队形是不是真正的俯视站位。
import assert from "node:assert/strict";
import test from "node:test";

import { estimateGroundPlane, groundPosition } from "../src/cv/groundPlane";
import { buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { rebuildWithSwap } from "../src/cv/runCorrections";
import type { IdentityLabel } from "../src/cv/identity";
import type { VideoDetectionResult } from "../src/types/videoDetection";

const WIDTH = 1280;
const HEIGHT = 720;
const PERSON = 1.65;

interface Camera { focal: number; height: number }
/** 手机主摄、水平放置、离地 1 米：和 2026-11-22 那段练习室视频相近。 */
const LOW: Camera = { focal: 0.8 * WIDTH, height: 1.0 };

/** 确定的小抖动（±amplitude 像素），模拟检测框的抖动。 */
const jitter = (seed: number, amplitude: number) => (Math.sin(seed * 12.9898) * 43758.5453 % 1) * amplitude;

/** 地面上的一个人（左右 x 米、离镜头 z 米）在画面里的人框。 */
function boxOf(camera: Camera, x: number, z: number, seed: number, noise: number) {
  const footX = WIDTH / 2 + camera.focal * x / z;
  const footY = HEIGHT / 2 + camera.focal * camera.height / z + jitter(seed, noise);
  const height = camera.focal * PERSON / z + jitter(seed + 0.5, noise);
  const half = height * 0.18;
  return { bbox: { x1: footX - half, y1: footY - height, x2: footX + half, y2: footY }, score: 0.9,
    footPoint: { x: footX, y: footY }, hist: null, valid: null };
}

/** 10 Hz；layout(t) 给出每个人此刻在地面上的位置（米）。 */
function scene(camera: Camera, seconds: number, layout: (t: number) => Array<[number, number]>, noise = 1.5): VideoDetectionResult {
  const frames = [];
  for (let step = 0; step < seconds * 10; step += 1) {
    const t = step / 10;
    frames.push({ timestamp: t, detections: layout(t).map(([x, z], i) => boxOf(camera, x, z, step * 7 + i, noise)) });
  }
  return { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10,
    durationSeconds: seconds, imageSize: { width: WIDTH, height: HEIGHT }, frames };
}

function analyse(detection: VideoDetectionResult, calibration: unknown = null) {
  const people = detection.frames[0].detections.length;
  const labels: IdentityLabel[] = detection.frames.flatMap((frame, pos) =>
    frame.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })));
  return buildAnchoredAnalysisRun({
    detection, inputUri: "file:///a.mov", expectedPeople: people, labels, anchorTimes: [0], usableClicks: [people],
    consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: Array.from({ length: people }, (_v, i) => ({ x: (i + 1) / (people + 1), y: 0.5 })), calibration: calibration as never,
  });
}

const lerp = (a: number, b: number, k: number) => a + (b - a) * Math.max(0, Math.min(1, k));
/** 前三后二：前排三人离镜头 front 米，后排两人再远 gap 米，站在前排的空档后面。 */
const threeTwo = (front: number, gap: number): Array<[number, number]> =>
  [[-1.6, front], [-0.8, front + gap], [0, front], [0.8, front + gap], [1.6, front]];
/** 一横排，离镜头 z 米。 */
const line = (z: number): Array<[number, number]> => [[-2, z], [-1, z], [0, z], [1, z], [2, z]];
/** 先在远处站一排（0–6 秒），走到近处（6–10 秒），再站成前三后二（10 秒以后）。 */
const piece = (front: number, gap: number) => (t: number): Array<[number, number]> => {
  const from = line(front + 3);
  const to = threeTwo(front, gap);
  return from.map(([x, z], i) => [lerp(x, to[i][0], (t - 6) / 4), lerp(z, to[i][1], (t - 6) / 4)]);
};
const formationAt = (run: ReturnType<typeof analyse>, time: number) => {
  const segment = run.segments.find((item) => item.startTime <= time && time <= item.endTime);
  assert.ok(segment, `a formation covers ${time}s`);
  return run.formations.find((formation) => formation.formationId === segment.linkedFormationId)!;
};

test("the ground plane is recovered from the dancers themselves: horizon, camera height and positions in body heights", () => {
  const run = analyse(scene(LOW, 18, piece(7.5, 0.64)));
  const plane = estimateGroundPlane(run.frames);
  assert.ok(plane);
  assert.equal(plane.source, "fitted");
  assert.ok(Math.abs(plane.horizonY - HEIGHT / 2) < 0.03 * HEIGHT, `horizon at ${plane.horizonY.toFixed(1)} (true 360)`);
  assert.ok(Math.abs(plane.slope - PERSON / LOW.height) < 0.2, `person / camera height ${plane.slope.toFixed(2)} (true 1.65)`);
  // 一个站在左边 1.6 米、离镜头 7.5 米的人。
  const foot = boxOf(LOW, -1.6, 7.5, 0, 0).footPoint;
  const at = groundPosition(plane, foot.x, foot.y, HEIGHT);
  assert.ok(Math.abs(at.x - -1.6 / PERSON) < 0.1, `sideways ${at.x.toFixed(2)} body heights (true -0.97)`);
  assert.ok(Math.abs(at.z - 7.5 / PERSON) < 0.5, `distance ${at.z.toFixed(2)} body heights (true 4.55)`);
});

test("three in front and two behind, filmed low and far: the stage shows two rows a visible step apart, not one squeezed line", () => {
  const run = analyse(scene(LOW, 18, piece(7.5, 0.64)));
  const formation = formationAt(run, 14);
  assert.deepEqual(formation.shapeRows, [3, 2]);
  assert.equal(formation.name.split(" · ")[1], "前 3 后 2");
  // D10m 改（清单 #7，A 类）：旧期望同排 y 差 < 0.01（each row is level，模板拉平同排）。
  // 与主人原则冲突：排内整理只将同排前后差收拢到原始的 0.4 倍，不拉平。
  // 新期望：前后两排每排 y 跨度 ≤ 原始的 0.4 倍，前排每人 y 严格大于后排每人 y，左右次序与原始一致；其余断言原样保留。
  const snapped = formation.dancers;
  const [a, b, c, d, e] = formation.rawDancers!;
  const ySpan = (list: ReadonlyArray<{ y: number }>) => Math.max(...list.map(p => p.y)) - Math.min(...list.map(p => p.y));
  assert.ok(ySpan([snapped[0], snapped[2], snapped[4]]) <= 0.4 * ySpan([a, c, e]) + 1e-6, "front row depth tightened");
  assert.ok(ySpan([snapped[1], snapped[3]]) <= 0.4 * ySpan([b, d]) + 1e-6, "back row depth tightened");
  assert.ok(Math.min(snapped[0].y, snapped[2].y, snapped[4].y) > Math.max(snapped[1].y, snapped[3].y), "front row ahead of back row");
  assert.ok(snapped[0].x < snapped[1].x && snapped[1].x < snapped[2].x && snapped[2].x < snapped[3].x && snapped[3].x < snapped[4].x, "drawn left to right");
  // 画面里后排的脚只比前排高约 11 像素（画面高的 1.5%）；俯视图上要看得出是两排。
  const rowGap = (a.y + c.y + e.y) / 3 - (b.y + d.y) / 2;
  assert.ok(rowGap >= 4.6, `the back row is ${rowGap.toFixed(1)} stage units behind (a dot is 4.6 across)`);
  // 真实站位：前排相邻 1.6 米，前后 0.64 米 → 比例 2.5；俯视图上不能被压扁成 10 : 1。
  const ratio = (c.x - a.x) / rowGap;
  assert.ok(ratio > 1.8 && ratio < 3.4, `sideways spacing : row gap = ${ratio.toFixed(2)} (true 2.5)`);
  assert.ok(a.x < b.x && b.x < c.x && c.x < d.x && d.x < e.x, "left to right as filmed");
  assert.ok(Math.abs(c.x - 50) < 2, "the dancer on the camera axis is on the centre line");
  assert.ok(c.x - a.x >= 9.2, "neighbours do not overlap");
});

test("the same formation filmed from further away and lower still reads as three and two (row splitting does not depend on the camera)", () => {
  // 离地 0.8 米、离人 12 米：前后 0.64 米在画面里不到人高的 3%，旧的画面门限（3.5%）分不出来。
  const camera: Camera = { focal: 0.8 * WIDTH, height: 0.8 };
  const run = analyse(scene(camera, 18, piece(12, 0.64), 0.5));
  const formation = formationAt(run, 14);
  assert.deepEqual(formation.shapeRows, [3, 2]);
  assert.ok(formation.dancers[0].y - formation.dancers[1].y >= 4.6);
  // 2026-11-30 加：原始站位里也看得出两排。
  assert.ok(formation.rawDancers![0].y - formation.rawDancers![1].y >= 2);
});

test("a real single row stays a single row, and positions survive a rebuild and do not depend on which frames a snapshot uses", () => {
  const run = analyse(scene(LOW, 18, piece(7.5, 0.64)));
  const first = formationAt(run, 3);
  assert.equal(first.shape, "row");
  assert.equal(first.templateId, "row-5");
  // D10m 改（清单 #8，A 类）：旧期望一排五人 y 完全相等（模板拉平）。
  // 与主人原则冲突：排内整理只将同排前后差收拢到原始的 0.4 倍，不拉平。
  // 新期望：一排五人 y 跨度 ≤ 原始的 0.4 倍，左右次序与原始一致；远排比近排靠后、对调重算位置互换等其余断言原样保留。
  const rowSpanY = (list: ReadonlyArray<{ y: number }>) => Math.max(...list.map(p => p.y)) - Math.min(...list.map(p => p.y));
  assert.ok(rowSpanY(first.dancers) <= 0.4 * rowSpanY(first.rawDancers!) + 1e-6, "single row depth tightened");
  for (let i = 1; i < first.dancers.length; i++) {
    assert.ok((first.dancers[i].x - first.dancers[i - 1].x) * (first.rawDancers![i].x - first.rawDancers![i - 1].x) > 0, "left-to-right order kept");
  }
  // 远处的一排比后来近处的队形靠后（舞台 y 更小）。2026-11-30 改：标准队形都居中到舞台正中，改看原始站位。
  assert.ok(first.rawDancers![0].y < formationAt(run, 14).rawDancers![1].y);
  // 对调编号后重算：同一份检测数据，位置完全一样，只是换了人。
  const rebuilt = rebuildWithSwap(run, null, 0, 1, 2);
  const before = formationAt(run, 14).dancers;
  const after = formationAt(rebuilt, 14).dancers;
  assert.deepEqual([after[1].x, after[1].y, after[0].x, after[0].y], [before[0].x, before[0].y, before[1].x, before[1].y]);
});

test("a stage the user calibrated by hand still wins over the automatic estimate", () => {
  const detection = scene(LOW, 18, piece(7.5, 0.64));
  const corners = [{ x: 0, y: 400 }, { x: WIDTH, y: 400 }, { x: WIDTH, y: 520 }, { x: 0, y: 520 }];
  const calibration = { calibrated: true, corners, sourceSize: { width: WIDTH, height: HEIGHT },
    targetRect: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }] };
  const formation = formationAt(analyse(detection, calibration), 14);
  const foot = boxOf(LOW, 0, 7.5, 0, 0).footPoint;
  // 2026-11-30 改：标准队形居中到舞台正中，四角换算的位置看原始站位 rawDancers。
  assert.ok(Math.abs(formation.rawDancers![2].y - (foot.y - 400) / 120 * 100) < 3, "positions come from the four corners");
  assert.deepEqual(formation.shapeRows, [3, 2]);
});

test("when the dancers never move towards or away from the camera, a level camera is assumed and said so; too little data gives no estimate", () => {
  const still = analyse(scene(LOW, 8, () => line(7.5)));
  const plane = estimateGroundPlane(still.frames);
  assert.ok(plane);
  assert.equal(plane.source, "assumed");
  assert.equal(plane.horizonY, HEIGHT / 2);
  assert.equal(still.formations[0].shape, "row");
  assert.equal(estimateGroundPlane(still.frames.slice(0, 2)), null);
  assert.equal(estimateGroundPlane([]), null);
});


// 2026-11-29 第 2 批（R-12 / R-13）：没校准、走 groundPlane 时，归整上限不能把规则队形误退成自由队形。
test("without calibration (ground plane), the shape limits do not turn the low and far camera's regular formations into free ones", () => {
  const cameras: Array<{ camera: Camera; front: number; noise: number }> = [
    { camera: LOW, front: 7.5, noise: 1.5 },
    { camera: LOW, front: 7.5, noise: 3 },
    { camera: { focal: 0.8 * WIDTH, height: 0.8 }, front: 12, noise: 0.5 },
  ];
  for (const { camera, front, noise } of cameras) {
    const run = analyse(scene(camera, 18, piece(front, 0.64), noise));
    const label = `camera ${camera.height} m, ${front} m away, noise ${noise}`;
    assert.equal(formationAt(run, 3).shape, "row", label);
    assert.deepEqual(formationAt(run, 14).shapeRows, [3, 2], label);
    assert.ok(run.formations.every((formation) => formation.shape !== "free"), `${label}: ${run.formations.map((f) => f.name).join(" / ")}`);
  }
});
