// 标准队形排法仍是模板的（对齐、左右对称），大小与整体位置照识别到的来。
// 以前每个队形都是固定大小：三角形画窄、圆画大，视频里往里收的人在图上往外走；
// 标了舞台地面，默认图的前后排距离也不变。
import assert from "node:assert/strict";
import test from "node:test";

import { regularizeFormation } from "../src/cv/formationShape";
import { generateTemplate } from "../src/cv/formationTemplates";
import { assembleFormationRunFromFrames } from "../src/cv/identityAnalysis";
import { fillUnlabelledByElimination } from "../src/cv/identityFrames";
import { tidiedAtOwnSize, withRecognisedSize } from "../src/cv/recognisedSize";
import type { Formation, FormationDancer } from "../src/types/formation";
import type { AutoFormationAnalysisRun } from "../src/types/nativePose";
import { loadRealFixture } from "./fixtures/realFixtures";

type Spot = [number, number];
/** 一个识别出来的队形：raw 是识别到的站位，每个人的标准槽位按配对给（缺省按槽位顺序）。 */
function formationOf(templateId: string, raw: Spot[], options: { slots?: number[]; lost?: number[]; shape?: Formation["shape"] } = {}): Formation {
  const slots = generateTemplate(templateId, raw.length)!;
  const dancer = (i: number, x: number, y: number): FormationDancer => ({
    id: i + 1, name: String(i + 1), x, y, trackingState: options.lost?.includes(i + 1) ? "lost" : "tracked",
  });
  return {
    formationId: templateId, name: templateId, videoTime: 1, isAIGenerated: true, isManuallyEdited: false, templateId,
    shape: options.shape ?? "rows",
    dancers: raw.map((_, i) => { const slot = slots[options.slots?.[i] ?? i]; return dancer(i, slot.x, slot.y); }),
    rawDancers: raw.map(([x, y], i) => dancer(i, x, y)),
  };
}
const sized = (formation: Formation, segments: unknown[] = []): Formation =>
  withRecognisedSize({ formations: [formation], segments } as unknown as AutoFormationAnalysisRun).formations[0];

// 两个有独立实框的舞者在不同排，被模板排成同一列。段时间保留两位，视频帧有原始时间精度。
function staggerRun(shape: "rows" | "diamond", mirror = false) {
  const raw: Spot[] = shape === "rows" ? [[28, 61], [64, 61], [43, 39], [64, 39]] :
    [[56, 68], [36, 50], [64, 50], [44, 32]];
  if (mirror) for (const p of raw) p[0] = 100 - p[0];
  const formation = formationOf(shape === "rows" ? "rows-2-2" : "diamond-4", raw,
    { shape, slots: mirror ? (shape === "rows" ? [1,0,3,2] : [0,2,1,3]) : undefined });
  formation.reviewReasons = [{ kind: "posture", dancerIds: [1], whole: true }];
  return measuredRun(formation);
}

function measuredRun(formation: Formation) {
  for (const d of [...formation.dancers, ...formation.rawDancers!]) {
    d.trackId = "cast-" + d.id;
    d.identityConfidence = 1;
  }
  const frames = [.897, 1.003, 1.101].map(timestamp => {
    const persons = formation.rawDancers!.map(d => {
      const x = d.x * 10;
      return { trackId: d.trackId!, targetDancerId: d.id, trackingState: "tracked", identityConfidence: 1,
        needsReview: false, confidence: .95, bbox: { x1: x - 40, x2: x + 40, y1: 90, y2: 405 },
        footPoint: { x, y: 400 }, keypoints: ["left_hip", "right_hip"].map(name => ({ x, y: 250, name, score: 1 })) };
    });
    return { timestamp, imageSize: { width: 1000, height: 600 }, persons, detectionCandidates: structuredClone(persons) };
  });
  return { frames, sampleFps: 10, formations: [formation], segments: [{ dancers: formation.dancers,
    representativeTime: 1, linkedFormationId: formation.formationId, sourceFrameTimestamps: [.9, 1, 1.1] }] } as unknown as AutoFormationAnalysisRun;
}

test("横向错位不能让原本可整理、增减人的标准队形被判成自由形", () => {
  for (const mirror of [false, true]) {
    const run = staggerRun("diamond", mirror);
    const baseline = withRecognisedSize({ ...run, frames: [] }).formations[0];
    assert.equal(regularizeFormation(baseline.dancers).templateId, "diamond-4");
    const adjusted = withRecognisedSize(run).formations[0];
    assert.equal(regularizeFormation(adjusted.dancers).templateId, "diamond-4");
    assert.equal(regularizeFormation([...adjusted.dancers].reverse()).templateId, "diamond-4");
    assert.equal(regularizeFormation(adjusted.dancers.map(d =>
      ({ ...d, x: Math.round(d.x * 100) / 100, y: Math.round(d.y * 100) / 100 }))).templateId, "diamond-4");
    assert.ok(tidiedAtOwnSize(adjusted.dancers));
    const gap = (at(adjusted, 1).x - at(adjusted, 4).x) * (mirror ? -1 : 1);
    assert.ok(gap >= 8 && gap <= 12);
    for (const d of adjusted.dancers) {
      const original = at(baseline, d.id);
      assert.deepEqual(d, [1, 4].includes(d.id) ? { ...original, x: d.x } : original);
    }
  }
});

// D10m 改（清单 #1，A 类）：旧期望无连续实框时模板把跨排 1 号与 last 号并成同列，有实框才拆回原始 x。
// 与主人原则冲突：前提是模板合列、覆盖原始左右站位。
// 新期望：无论有无实框都不合列，任意两人左右与前后关系同原始，有无实框结果一致，保留 templateId、复核、段站位与入参不可变。
test("跨排同列有连续独立实框时只恢复冲突双方横向错位，保留前后与复核", () => {
  for (const shape of ["rows", "diamond"] as const) for (const mirror of [false, true]) {
    const run = staggerRun(shape, mirror);
    // 测试可完整还原的偏移。更宽、必须限制才能保留编辑操作的情况在上一例单独验证。
    if (shape === "diamond") {
      run.formations[0].reviewReasons = undefined;
      run.formations[0].rawDancers![0].x = mirror ? 45 : 55;
      run.formations[0].rawDancers![3].x = mirror ? 55 : 45;
    }
    const frozen = structuredClone(run);
    const baseline = withRecognisedSize({ ...run, frames: [] }).formations[0];
    const result = withRecognisedSize(run), made = result.formations[0];
    const last = shape === "rows" ? 3 : 4;
    assert.notEqual(at(baseline, 1).x, at(baseline, last).x);
    assert.notEqual(at(made, 1).x, at(made, last).x);
    assert.deepEqual(relationBreaks(baseline), []);
    assert.deepEqual(relationBreaks(made), []);
    assert.deepEqual(made.dancers, baseline.dancers);
    assert.equal(made.templateId, baseline.templateId);
    assert.deepEqual(made.reviewReasons, baseline.reviewReasons);
    assert.deepEqual(result.segments[0].dancers, made.dancers);
    assert.deepEqual(run, frozen);
  }
});

test("跨排同列不能靠借框、相交框、瞬时摆动、段外证据或手改站位解开", () => {
  const reject = (edit: (r: AutoFormationAnalysisRun) => void) => {
    const run = staggerRun("diamond");
    edit(run);
    const baseline = withRecognisedSize({ ...run, frames: [] });
    assert.deepEqual(withRecognisedSize(run).formations, baseline.formations);
  };
  reject(r => { r.frames[1].detectionCandidates!.shift(); });
  reject(r => { r.frames[2].persons[0].identityConfidence = .8; });
  reject(r => { r.frames[0].timestamp = .7; r.segments[0].sourceFrameTimestamps[0] = .7; });
  reject(r => { r.frames[2].persons[0].keypoints[0].x = 100; r.frames[2].detectionCandidates![0].keypoints[0].x = 100; });
  reject(r => { for (const b of [r.frames[1].persons[0], r.frames[1].detectionCandidates![0]]) b.keypoints[0].x = 900; });
  reject(r => { r.frames[1].detectionCandidates!.push(r.frames[1].detectionCandidates![0]); });
  reject(r => { for (const b of [r.frames[1].persons[0], r.frames[1].detectionCandidates![0]]) b.bbox.x1 = 450; });
  reject(r => { r.frames[1].persons.reverse(); r.frames.reverse(); });
  reject(r => { r.segments[0].sourceFrameTimestamps.shift(); });
  reject(r => { r.segments[0].stacked = true; });
  reject(r => { r.formations[0].isManuallyEdited = true; });
  reject(r => { r.formations[0].rawDancers![0].x = 98; });
  reject(r => { r.formations[0].rawDancers![0].x = 70; });
});

test("同列三人中两人都在第三人右边，互相的顺序仍须独立核实", () => {
  const f = formationOf("rows-2-2-2", [[44,68], [65,68], [39,50], [65,50], [24,32], [65,32]]);
  f.reviewReasons = [{ kind: "posture", dancerIds: [1,3,5], whole: true }];
  const run = measuredRun(f);
  const positions = (r: AutoFormationAnalysisRun) => withRecognisedSize(r).formations[0].dancers.map(d => d.x);
  assert.deepEqual(positions(run), [44,65,39,65,24,65]);
  const raw = f.rawDancers!;
  [raw[0].x, raw[2].x] = [raw[2].x, raw[0].x];
  assert.deepEqual(positions(run), positions({ ...run, frames: [] }));
});

test("多排保留实测起伏后，自动名和排数随清晰对称的错层变化，保留手写名称", () => {
  const raw: Spot[] = [[26,48],[50,49],[74,47],[34,35],[44,40],[57,42],[66,37]];
  const f = { ...formationOf("rows-3-4-wide", raw), name: "队形 4 · 前 3 后 4", shapeRows: [3,4] };
  const result = sized(f);
  assert.deepEqual(result.shapeRows, [3,2,2]);
  assert.equal(result.name, "队形 4 · 3-2-2");
  assert.equal(result.templateId, "rows-3-2-2");
  assert.deepEqual(result.rawDancers, f.rawDancers);
  assert.deepEqual(sized({ ...f, nameEdited: true }).name, f.name);
  assert.equal(sized({ ...f, name: "副歌 · 正面" }).name, "副歌 · 正面");
  assert.deepEqual(sized({ ...f, isManuallyEdited: true }).shapeRows, [3,4]);
  assert.deepEqual(sized({ ...f, rawDancers: f.rawDancers!.map(d => d.id === 4 ? {...d,trackingState:"lost"} : d) }).shapeRows, [3,4]);
  const asymmetric = raw.map(([x,y],i):Spot => [i===5 ? x+6 : x,y]);
  assert.deepEqual(sized({ ...f, rawDancers:formationOf("rows-3-4-wide", asymmetric).rawDancers }).shapeRows, [3,4]);
});

test("左右镜像与人号顺序不应让错列中排的一人被归到后排", () => {
  const raw: Spot[] = [[45,57],[55,57],[37,49],[62,51],[30,43],[50,48],[70,41]];
  const f = { ...formationOf("rows-2-2-3",raw), name: "队形 9 · 2-2-3", shapeRows:[2,2,3] };
  const mirror = (d: FormationDancer) => ({...d, x:100-d.x});
  for (const item of [f, {...f, dancers:f.dancers.map(mirror).reverse(), rawDancers:f.rawDancers!.map(mirror)}]) {
    const result = sized(item);
    assert.deepEqual(result.shapeRows, [2,3,2]);
    assert.equal(result.name, "队形 9 · 2-3-2");
  }
});

test("有局部支撑的遮挡估位只参与描述，不将最后一名单独站后的舞者挤进前一排", () => {
  const raw: Spot[] = [[45,56],[55,56],[38,45],[42,39],[59,39],[63,47],[50,31]];
  const f = formationOf("rows-2-4-1", raw, {lost:[4]});
  f.shapeRows = [2,4,1];
  f.name = "队形 6 · 2-4-1";
  f.reviewReasons = [{kind:"occluded",dancerIds:[4,5],whole:true,wholeDancerIds:[5]}, {kind:"identity",dancerIds:[4]}];
  f.needsReview = true;
  f.rawDancers = f.rawDancers!.map(d => ({ ...d, identityConfidence: d.id === 4 ? 0 : 1,
    depthUncertain: d.id === 4 || d.id === 5, ...(d.id === 4 ? {observedWhileLost:true} : {}) }));
  const result = sized(f);
  assert.deepEqual(result.shapeRows, [2,2,2,1]);
  assert.equal(result.name, "队形 6 · 2-2-2-1");
  assert.equal(result.needsReview, true);
  assert.deepEqual(result.reviewReasons, f.reviewReasons);
  assert.equal(at(result,4).trackingState, "lost");
  assert.equal(result.rawDancers![3].identityConfidence, 0);
});

// D10m 改（清单 #2，B 类）：旧期望没有当场实测（observedWhileLost 为空）的失跟者回模板槽位（3 号在 4 号右、同排 y 相等、坐标等于模板值）。
// 与主人已定取值冲突：失跟者画在原始估计位置，不再由模板槽位覆盖。
// 新期望：有/无 observedWhileLost 时任意两人左右与前后关系都与原始一致，保留 lost 标记、templateId 且圆点间距 ≥ 8。
test("排到同排两端的失号者有实测位置时，不得穿过有把握的外侧舞者", () => {
  const raw: Spot[] = [[42,62],[58,62],[31,50],[39,42],[61,42],[69,50],[50,31]];
  const f = formationOf("rows-2-4-1", raw, {lost:[4,5], slots:[0,1,3,2,5,4,6]});
  f.rawDancers = f.rawDancers!.map(d => d.trackingState === "lost"
    ? {...d, observedWhileLost:true, depthUncertain:true, identityConfidence:0} : {...d, identityConfidence:1});
  const result = sized(f);
  assert(at(result,3).x < at(result,4).x && at(result,6).x > at(result,5).x);
  assert(at(result,3).y > at(result,4).y && at(result,6).y > at(result,5).y);
  assert(closest(result.dancers) >= 8 - 1e-6);
  assert.equal(at(result,4).trackingState, "lost");
  const old = sized({...f, rawDancers:f.rawDancers.map(d => ({...d, observedWhileLost:undefined}))});
  assert.deepEqual(relationBreaks(old), []);
  assert(at(old,3).x < at(old,4).x && at(old,6).x > at(old,5).x);
  assert.equal(at(old,4).trackingState, "lost");
  assert.equal(at(old,5).trackingState, "lost");
  assert.equal(old.templateId, f.templateId);
  assert(closest(old.dancers) >= 8 - 1e-6);
  for (const id of [1, 4, 5]) {
    const rawDancers = f.rawDancers.map(d => d.id === id
      ? {...d, trackingState:"lost" as const, observedWhileLost:undefined} : d);
    const partial = sized({...f, rawDancers});
    assert.deepEqual(relationBreaks(partial), []);
    assert(at(partial,3).x < at(partial,4).x && at(partial,6).x > at(partial,5).x);
    assert(at(partial,3).y > at(partial,4).y && at(partial,6).y > at(partial,5).y);
    assert.equal(at(partial, 4).trackingState, "lost");
    assert.equal(at(partial, 5).trackingState, "lost");
    assert.equal(partial.rawDancers!.find(d => d.id === id)!.trackingState, "lost");
    assert.equal(partial.templateId, f.templateId);
    assert(closest(partial.dancers) >= 8 - 1e-6);
  }
});

const at = (formation: Formation, id: number) => formation.dancers.find((dancer) => dancer.id === id)!;
const span = (dancers: ReadonlyArray<{ x: number; y: number }>, axis: "x" | "y") =>
  Math.max(...dancers.map((d) => d[axis])) - Math.min(...dancers.map((d) => d[axis]));
const closest = (dancers: ReadonlyArray<{ x: number; y: number }>) =>
  Math.min(...dancers.flatMap((a, i) => dancers.slice(i + 1).map((b) => Math.hypot(a.x - b.x, a.y - b.y))));
/** 每个人配到离识别站位最近的槽位（按各自的宽深换算以后）。 */
function nearestSlots(templateId: string, raw: Spot[]): number[] {
  const slots = generateTemplate(templateId, raw.length)!;
  const norm = (points: Spot[]) => {
    const [xs, ys] = [points.map((p) => p[0]), points.map((p) => p[1])];
    const unit = (v: number, all: number[]) => (v - Math.min(...all)) / Math.max(1, Math.max(...all) - Math.min(...all));
    return points.map(([x, y]) => [unit(x, xs), unit(y, ys)] as Spot);
  };
  const to = norm(slots.map((slot) => [slot.x, slot.y]));
  return norm(raw).map(([x, y]) => to.map(([u, v], j) => [Math.hypot(x - u, y - v), j]).sort((a, b) => a[0] - b[0])[0][1]);
}

// 盲审样例作品的队形 6（三角形）和队形 7（圆形）识别到的站位。
const TRIANGLE: Spot[] = [[50, 65], [34, 56], [66, 56], [23, 38], [50, 39], [77, 38]];
const CIRCLE: Spot[] = [[50, 64], [39, 59], [61, 59], [38, 43], [62, 43], [50, 33]];

test("三角形走到圆形：视频里往里收的 2、3 号，默认图上也往里收", () => {
  const from = formationOf("triangle-1-2-3", TRIANGLE, { slots: nearestSlots("triangle-1-2-3", TRIANGLE), shape: "triangle" });
  const to = formationOf("circle-6", CIRCLE, { slots: nearestSlots("circle-6", CIRCLE), shape: "circle" });
  assert.ok(at(to, 2).x < at(from, 2).x && at(to, 3).x > at(from, 3).x, "fixture: 固定大小时这两个人往外走");
  const [a, b] = [sized(from), sized(to)];
  assert.ok(at(b, 2).x > at(a, 2).x, `2 号往里收：${at(a, 2).x} → ${at(b, 2).x}`);
  assert.ok(at(b, 3).x < at(a, 3).x, `3 号往里收：${at(a, 3).x} → ${at(b, 3).x}`);
  for (const [made, raw] of [[a, TRIANGLE], [b, CIRCLE]] as const) {
    const seen = raw.map(([x, y]) => ({ x, y }));
    assert.ok(Math.abs(span(made.dancers, "x") - span(seen, "x")) < 4, "宽度和识别到的差不多");
    assert.ok(Math.abs(span(made.dancers, "y") - span(seen, "y")) < 4, "前后也差不多");
  }
});

// D10m 改（诊断点名的约 247 行）：旧期望自动卡同排 y 完全相等、左右按中心镜像对称（模板槽位覆盖原始站位）。
// 与主人原则冲突：自动分析保留实际站位关系，只做适度规整。新期望：同排前后差收拢到原始的 0.4 倍（不拉平），
// 宽度、各排平均前后位置照原始，中心随视频，任意两人关系同原始；对称等距只留给手动「整理成标准」。
test("标准队形同排适度收拢、不拉平，宽度与中心随视频左右和前后移动，原始站位不改写", () => {
  // 两排各 3 人，识别到的歪一点、整体偏左偏后。
  const raw: Spot[] = [[22, 47], [41, 45], [58, 46], [21, 20], [39, 22], [61, 21]];
  const before = formationOf("grid-3x2", raw, { slots: nearestSlots("grid-3x2", raw), shape: "grid" });
  const made = sized(before);
  assert.deepEqual(made.rawDancers, before.rawDancers);
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≈ ${b}`);
  assert.deepEqual(relationBreaks(made), []);
  for (const row of [[1, 2, 3], [4, 5, 6]]) {
    const drawn = row.map(id => at(made, id)), seen = row.map(id => ({ x: raw[id - 1][0], y: raw[id - 1][1] }));
    near(span(drawn, "y"), 0.4 * span(seen, "y"));
    near(drawn.reduce((s, d) => s + d.y, 0), seen.reduce((s, d) => s + d.y, 0));
  }
  near(span(made.dancers, "x"), 61 - 21);
  const x = raw.reduce((sum, p) => sum + p[0], 0) / raw.length;
  const y = raw.reduce((sum, p) => sum + p[1], 0) / raw.length;
  const mean = (axis: "x" | "y") => made.dancers.reduce((s, d) => s + d[axis], 0) / made.dancers.length;
  assert.ok(Math.abs(mean("x") - x) < 0.5); near(mean("y"), y);
  assert.equal(made.templateId, "grid-3x2");
});

// D10m 改（清单 #3，A 类）：旧期望同排 2/4、5/7 号 y 完全相等（模板拉平前后）。
// 与主人原则冲突：自动分析同排只适度收拢，不得把错开的前后层拉平。
// 新期望：同排 2/4、5/7 号前后差 ≤ 原始的 0.4 倍且前后顺序不变；七人左右次序、templateId、圆点间距、rawDancers、手改不动原样保留。
test("多排的人明显错开时，认出排数也不能把七个横向位置压成三列", () => {
  const raw: Spot[] = [[53,52], [26,42], [43,44], [62,43], [38,34], [50,30], [74,33]];
  const slots = generateTemplate("rows-1-3-3", 7)!;
  const order = slots.map((_, i) => i).sort((a, b) => slots[b].y - slots[a].y || slots[a].x - slots[b].x);
  const formation = formationOf("rows-1-3-3", raw, { slots: order });
  const output = sized(formation);
  const ids = [2, 5, 3, 6, 1, 4, 7];
  for (let i = 1; i < ids.length; i++) {
    assert.ok(at(output, ids[i]).x > at(output, ids[i - 1]).x, `lost stagger at ${ids[i]}`);
  }
  assert.deepEqual(relationBreaks(output), []);
  assert.equal(output.templateId, "rows-1-3-3");
  assert.ok(at(output, 4).y > at(output, 2).y && at(output, 4).y - at(output, 2).y <= 0.4 * (raw[3][1] - raw[1][1]) + 1e-6);
  assert.ok(at(output, 5).y > at(output, 7).y && at(output, 5).y - at(output, 7).y <= 0.4 * (raw[4][1] - raw[6][1]) + 1e-6);
  assert.ok(closest(output.dancers) >= 8 - 1e-6);
  assert.deepEqual(output.rawDancers, formation.rawDancers);
  assert.deepEqual(sized({ ...formation, isManuallyEdited: true }).dancers, formation.dancers);
});

test("两侧分别错开小半个标记，仍要保留两处交错和夹在中间的前后层次", () => {
  const ordered = (id: string, raw: Spot[]) => {
    const slots = generateTemplate(id, raw.length)!;
    const order = slots.map((_, i) => i).sort((a, b) => slots[b].y - slots[a].y || slots[a].x - slots[b].x);
    return sized(formationOf(id, raw, { slots: order }));
  };
  const across = ordered("rows-2-1-4", [[40,55],[59,56],[50,45],[29,35],[43,32],[57,38],[71,37]]);
  assert.ok(at(across, 1).x < at(across, 5).x && at(across, 2).x > at(across, 6).x);
  const depth = ordered("rows-3-4-wide", [[26,48],[50,49],[74,47],[34,35],[44,40],[57,42],[66,37]]);
  assert.ok(Math.min(at(depth, 5).y, at(depth, 6).y) > Math.max(at(depth, 4).y, at(depth, 7).y));
  assert.ok(Math.min(at(depth, 1).y, at(depth, 2).y, at(depth, 3).y) > Math.max(at(depth, 5).y, at(depth, 6).y));
});

test("前后排隔多远照识别到的画：同一个方阵，标了地面量出来前后隔得远，默认图上也隔得远", () => {
  const grid = (gap: number): Spot[] => [[30, 50 + gap / 2], [50, 50 + gap / 2], [70, 50 + gap / 2], [30, 50 - gap / 2], [50, 50 - gap / 2], [70, 50 - gap / 2]];
  const gapOf = (gap: number) => {
    const raw = grid(gap);
    return span(sized(formationOf("grid-3x2", raw, { slots: nearestSlots("grid-3x2", raw), shape: "grid" })).dancers, "y");
  };
  assert.ok(Math.abs(gapOf(20) - 20) < 0.01);
  assert.ok(Math.abs(gapOf(44) - 44) < 0.01);
});

test("站得很挤的，圆点不叠在一起；很宽很深的，不出舞台", () => {
  const tight = sized(formationOf("row-5", [42, 46, 50, 54, 58].map((x): Spot => [x, 40]), { shape: "row" }));
  assert.ok(closest(tight.dancers) >= 8 - 1e-6, `最近两个人隔 ${closest(tight.dancers)}`);
  const wide = sized(formationOf("row-5", [0, 25, 50, 75, 100].map((x): Spot => [x, 40]), { shape: "row" }));
  assert.ok(Math.min(...wide.dancers.map((d) => d.x)) >= 4 - 1e-6 && Math.max(...wide.dancers.map((d) => d.x)) <= 96 + 1e-6);
});

test("部分遮挡后只有半队能量宽，拆列时不能把中排舞者移到前排舞者的另一侧", () => {
  const raw: Spot[] = [[48.3,44.2], [25,44.5], [59.9,48.6], [59.3,41.1], [36.2,34.7], [71.8,46], [46.4,51.8]];
  for (const side of [1, -1]) {
    const f = formationOf("rows-1-4-2", raw.map(([x,y]) => [50 + (x - 50) * side, y]), {
      slots: side > 0 ? [2,1,3,6,5,4,0] : [3,4,2,5,6,1,0],
    });
    f.reviewReasons = [{ kind: "posture", dancerIds: [1,2,5], whole: true }];
    const r = measuredRun(f);
    for (const frame of r.frames) frame.persons[1].identityConfidence = .8;
    const made = withRecognisedSize(r).formations[0];
    assert.ok((at(made,1).x - at(made,7).x) * side > 0);
    assert.ok((at(made,1).x - at(made,5).x) * side >= 8);
    assert.equal(regularizeFormation(made.dancers).templateId, f.templateId);
  }
});

test("中间一人蹲下不参与量宽，等比撑到边缘仍有重叠时也应解开", () => {
  const f = formationOf("rows-1-3", [[50,62], [35,60], [50,56], [65,60]]);
  f.reviewReasons = [{ kind: "posture", dancerIds: [3], whole: true }];
  const out = sized(f);
  assert.ok(closest(out.dancers) >= 8 - 1e-6);
  assert.ok(Math.abs(span(out.dancers, "x") - 30) < 1e-6);
  assert.deepEqual(out.reviewReasons, f.reviewReasons);
});

test("同列前后太近时保留已经足够的横向间距，不把全队撑到边缘", () => {
  for (const id of ["rows-1-3", "rows-3-1", "rows-1-3-1", "rows-1-5", "rows-2-4"]) {
    const count = id.split("-").slice(1).reduce((n, part) => n + Number(part), 0);
    const slots = generateTemplate(id, count)!;
    for (const deep of [.08, .2, .35]) {
      const raw = slots.map((p): Spot => [46 + (p.x - 50) * .7, 55 + (p.y - 50) * deep]);
      const input = formationOf(id, raw);
      const made = sized(input);
      assert.ok(closest(made.dancers) >= 8 - 1e-6, id + " 点位重叠");
      assert.ok(made.dancers.every((p,i) => Math.abs(p.x - raw[i][0]) < 1e-6), id + " 横向被放大");
      assert.equal(regularizeFormation(made.dancers).templateId, id);
      assert.deepEqual(made.rawDancers, input.rawDancers);
      assert.ok(made.dancers.every(p => p.y >= 4 && p.y <= 96));
    }
  }
});

test("识别到的前后几乎压成一条线时，默认图上还看得出是前 3 后 2，单看站位也认得回来", () => {
  const raw: Spot[] = [[36, 46], [50, 46], [64, 46], [43, 44.5], [57, 44.5]];
  const made = sized(formationOf("rows-3-2", raw, { slots: nearestSlots("rows-3-2", raw) }));
  assert.equal(regularizeFormation(made.dancers).templateId, "rows-3-2");
  assert.ok(Math.abs(span(made.dancers, "x") - 28) < 3, "宽度照样是识别到的");
});

// D10m 改（清单 #4，B 类）：旧期望失跟 5 号回模板槽位，五人总宽严格为 40。
// 与主人已定取值冲突：失跟者画在原始估计位置，不再由模板槽位替代。
// 新期望：可靠 1–4 号横向间距照原始 10（不被 5 号撑宽），失跟 5 号在其右侧、在舞台内，保留 lost 标记与 templateId，任意两人关系同原始。
test("丢失的人不参与量大小：他停在旧位置上，不能把整个队形撑宽", () => {
  const raw: Spot[] = [[30, 50], [40, 50], [50, 50], [60, 50], [98, 50]];
  const made = sized(formationOf("row-5", raw, { lost: [5], shape: "row" }));
  assert.deepEqual(relationBreaks(made), []);
  assert.equal(made.templateId, "row-5");
  for (const id of [1, 2, 3]) {
    assert.ok(Math.abs((at(made, id + 1).x - at(made, id).x) - 10) < 0.01, `可靠 ${id}-${id + 1} 号间距应为 10`);
  }
  const lost5 = at(made, 5);
  assert.equal(lost5.trackingState, "lost");
  assert.ok(lost5.x > at(made, 4).x, "失跟 5 号仍在可靠四人右侧");
  assert.ok(made.dancers.every(d => d.x >= 4 - 1e-6 && d.x <= 96 + 1e-6 && d.y >= 4 - 1e-6 && d.y <= 96 + 1e-6));
});

test("自由形不动，遮挡纵队保留标准长度但跟随位置，段上的站位和队形一致", () => {
  const free = { ...formationOf("row-5", [42, 46, 50, 54, 58].map((x): Spot => [x, 40])), shape: "free" as const, templateId: "free" };
  assert.deepEqual(sized(free), free);
  const column = formationOf("column-5", [40, 42, 44, 46, 48].map((y): Spot => [30, y]), { shape: "column" });
  const moved = sized(column, [{ linkedFormationId: "column-5", stacked: true }]);
  assert.deepEqual(moved.dancers, column.dancers.map(d => ({ ...d, x: d.x - 20, y: d.y - 6 })));
  assert.deepEqual(moved.rawDancers, column.rawDancers);
  const row = formationOf("row-5", [20, 32, 44, 56, 68].map((x): Spot => [x, 40]), { shape: "row" });
  const run = withRecognisedSize({ formations: [row], segments: [{ linkedFormationId: "row-5", dancers: row.dancers }] } as unknown as AutoFormationAnalysisRun);
  assert.deepEqual(run.segments[0].dancers, run.formations[0].dancers);
});

test("同一排连续横移、纵移、斜移和停住时，三人跟随整队且相对位置不变", () => {
  for (const [x, y] of [[25, 25], [60, 25], [60, 65], [80, 80], [80, 80]] as const) {
    const raw: Spot[] = [[x - 15, y], [x, y], [x + 15, y]];
    const f = formationOf("row-3", raw, { shape: "row" });
    f.rawDancers!.reverse();
    const moved = sized(f);
    assert.deepEqual(moved.dancers.map(d => [d.x, d.y]), raw);
  }
});

test("靠边时整排只平移到圆点不出界，不把外侧的人挤到一起", () => {
  const row = (raw: Spot[]) => sized(formationOf("row-3", raw, { shape: "row" })).dancers.map(d => [d.x, d.y]);
  assert.deepEqual(row([[0, 1], [10, 1], [20, 1]]), [[4, 4], [14, 4], [24, 4]]);
  assert.deepEqual(row([[80, 99], [90, 99], [100, 99]]), [[76, 96], [86, 96], [96, 96]]);
});

// D10m 改（诊断点名的约 392 行）：旧期望失跟 5 号、整段遮挡 4 号被放进模板空槽 (50,75)、(60,75)；全员失跟时整排摆到舞台正中 (50,50)。
// 与主人已定取值冲突：失跟、估位的人画在原始估计位置，模板不得无条件覆盖原始站位。
// 新期望：可靠三人原地不动、不被旧坐标拖偏；估位两人在原始一侧（关系同原始），保留标记；全员失跟时关系同原始、在舞台内。
test("可靠的人原地不动，不让失跟或整段遮挡的旧坐标拖偏整排", () => {
  const raw: Spot[] = [[20, 75], [30, 75], [40, 75], [95, 30], [98, 5]];
  const row = formationOf("row-5", raw, { shape: "row", lost: [5] });
  row.reviewReasons = [{ kind: "occluded", dancerIds: [4], wholeDancerIds: [4] }];
  const made = sized(row);
  assert.deepEqual(made.dancers.slice(0, 3).map(d => [d.x, d.y]), [[20, 75], [30, 75], [40, 75]]);
  assert.deepEqual(relationBreaks(made), []);
  assert.equal(at(made, 5).trackingState, "lost");
  assert.deepEqual(made.reviewReasons, row.reviewReasons);
  const lost = sized(formationOf("row-5", raw, { shape: "row", lost: [1, 2, 3, 4, 5] }));
  assert.deepEqual(relationBreaks(lost), []);
  assert.ok(lost.dancers.every(d => d.x >= 4 - 1e-6 && d.x <= 96 + 1e-6 && d.y >= 4 - 1e-6 && d.y <= 96 + 1e-6));
});

test("「整理成标准」只排整齐，不改大小；已经整齐的再点一次不变", () => {
  const raw: Spot[] = [[32, 47], [51, 46], [68, 45], [41, 34], [60, 35]];
  const first = tidiedAtOwnSize(formationOf("rows-3-2", raw).rawDancers!)!;
  assert.equal(first.label, "前 3 后 2");
  assert.ok(Math.abs(span(first.dancers, "x") - 36) < 2 && Math.abs(span(first.dancers, "y") - 11.5) < 2,
    `${span(first.dancers, "x")} × ${span(first.dancers, "y")}`);
  const again = tidiedAtOwnSize(first.dancers)!;
  again.dancers.forEach((dancer, i) => assert.ok(Math.hypot(dancer.x - first.dancers[i].x, dancer.y - first.dancers[i].y) < 1e-6));
  assert.equal(tidiedAtOwnSize(formationOf("rows-3-2", [[10, 90], [52, 12], [88, 61], [33, 40], [71, 77]]).rawDancers!), null);
});

test("整条识别管线：真实素材里认出的队形，默认图的宽度和识别到的一致", () => {
  const fixture = loadRealFixture("itzy5-26-44.json.gz");
  const run = assembleFormationRunFromFrames({
    frames: fillUnlabelledByElimination(fixture.frames, fixture.expectedPeople, fixture.sampleFps), expectedPeople: fixture.expectedPeople,
    calibration: fixture.calibration, sampleFps: fixture.sampleFps, maxFormations: 80, platform: "ios", model: "m", engine: "coreml", targetPoints: [],
  });
  assert.equal(run.formations.length, 2);
  for (const formation of run.formations) {
    const drawn = span(formation.dancers, "x");
    assert.ok(Math.abs(drawn - span(formation.rawDancers!, "x")) < 3, `${formation.name}: 画 ${drawn}，识别到 ${span(formation.rawDancers!, "x")}`);
    assert.equal(regularizeFormation(formation.dancers).templateId, formation.templateId);
  }
});

// ---- 排内整理（D10m）：自动卡只用模板分排，坐标来自原始站位。----
// 主人原则：自动分析优先保留实际站位关系（中心、宽度、纵深、疏密），只做适度规整，模板不得无条件覆盖原始站位；
// 手动「整理成标准」保持左右对称等距。

/** 任意两人左右、前后关系与原始一致（原始相等的对不管）。返回违反的对。 */
function relationBreaks(made: Formation): string[] {
  const raw = new Map(made.rawDancers!.map(d => [d.id, d]));
  const out: string[] = [];
  made.dancers.forEach((a, i) => made.dancers.slice(i + 1).forEach(b => {
    const [p, q] = [raw.get(a.id)!, raw.get(b.id)!];
    for (const axis of ["x", "y"] as const) {
      const before = p[axis] - q[axis], after = a[axis] - b[axis];
      if (Math.abs(before) > 1e-9 && !(before * after > 0)) out.push(`${a.id}/${b.id}${axis}:${before.toFixed(2)}→${after.toFixed(3)}`);
    }
  }));
  return out;
}

test("自动卡：任意两人左右、前后关系与原始站位一致（各种模板、随机歪斜）", () => {
  let seed = 7;
  const rand = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
  let checked = 0;
  for (const templateId of ["rows-2-3", "rows-1-3", "rows-3-4", "rows-2-1-4", "rows-3-2-2", "rows-2-5", "grid-2x2", "grid-3x2", "diamond-4", "triangle-1-2-3", "row-5", "v-5"]) {
    const count = templateId === "grid-2x2" || templateId === "diamond-4" || templateId === "rows-1-3" ? 4
      : templateId === "grid-3x2" || templateId === "triangle-1-2-3" ? 6 : templateId === "row-5" || templateId === "v-5" || templateId === "rows-2-3" ? 5 : 7;
    const slots = generateTemplate(templateId, count);
    if (!slots) continue;
    for (let k = 0; k < 12; k++) {
      const cx = 35 + rand() * 30, cy = 35 + rand() * 30, sx = .4 + rand() * .5, sy = .2 + rand() * .5;
      const raw: FormationDancer[] = slots.map((p, i) => ({ id: i + 1, name: String(i + 1), trackingState: "tracked" as const,
        x: cx + (p.x - 50) * sx + (rand() - .5) * 7, y: cy + (p.y - 50) * sy + (rand() - .5) * 6 }));
      const fit = regularizeFormation<FormationDancer>(raw);
      if (!fit.confident || fit.shape === "free" || fit.shape === "column") continue;
      const formation: Formation = { formationId: "f" + k, name: fit.label, videoTime: 1, isAIGenerated: true,
        isManuallyEdited: false, templateId: fit.templateId, shape: fit.shape,
        dancers: fit.points.map((p: FormationDancer) => ({ ...p })), rawDancers: raw };
      const made = sized(formation);
      assert.deepEqual(relationBreaks(made), [], `${fit.templateId} #${k}`);
      assert.equal(made.templateId, formation.templateId);
      assert.equal(made.name, formation.name);
      assert.ok(closest(made.dancers) >= 8 - 1e-6 || closest(made.dancers) >= closest(raw) - 1e-6);
      assert.ok(made.dancers.every(d => d.x >= 4 - 1e-6 && d.x <= 96 + 1e-6 && d.y >= 4 - 1e-6 && d.y <= 96 + 1e-6));
      checked++;
    }
  }
  assert.ok(checked >= 40, `检查了 ${checked} 张`);
});

// 诊断（round62/template-diag-1/step2-trace.json）点名的典型卡：模板吸附后合列、拉平或反序。按 [id, 原始 x, 原始 y, 槽位 x, 槽位 y, 身份把握] 重建。
type Traced = { templateId: string; shape: Formation["shape"]; reviewReasons?: Formation["reviewReasons"]; people: number[][] };
const TRACED: Traced[] = [
  { templateId: "grid-2x2", shape: "grid", reviewReasons: [{ kind: "identity", dancerIds: [1, 4], unidentifiedCount: 2 }],
    people: [[2,59.95,53.48,64,61,1],[-1,48.42,51.58,36,61,0],[-2,44.72,42.85,36,39,0],[3,57.66,44.07,64,39,1]] },
  { templateId: "rows-1-3", shape: "rows", reviewReasons: [{ kind: "occluded", dancerIds: [2], whole: true, wholeDancerIds: [2] }, { kind: "identity", dancerIds: [2] }],
    people: [[1,56.48,53.85,74,39,1],[2,50.32,49.45,50,39,1],[3,43.52,53.79,26,39,1],[4,50.45,57.99,50,61,1]] },
  { templateId: "rows-1-3", shape: "rows", reviewReasons: [{ kind: "posture", dancerIds: [2] }],
    people: [[1,34.42,47.13,26,39,1],[2,53.42,45.64,50,39,1],[3,59.51,50.34,74,39,1],[4,43.14,60.42,50,61,1]] },
  { templateId: "rows-1-3", shape: "rows", reviewReasons: [{ kind: "identity", dancerIds: [3, 4] }, { kind: "occluded", dancerIds: [4] }],
    people: [[1,55.8,52.7,74,39,1],[2,46.78,52.36,26,39,1],[3,50.95,55.68,50,61,1],[4,50.55,49.58,50,39,0]] },
  { templateId: "diamond-4", shape: "diamond", reviewReasons: [{ kind: "identity", dancerIds: [3] }],
    people: [[1,43.02,46.95,36,50,1],[2,55.07,42.38,50,32,1],[3,61.31,47.35,64,50,.6],[4,50.72,50.12,50,68,1]] },
  { templateId: "rows-2-5", shape: "rows", reviewReasons: [{ kind: "occluded", dancerIds: [2, 3, 4, 6], whole: true, wholeDancerIds: [3, 4, 6] }, { kind: "posture", dancerIds: [5, 7] }, { kind: "identity", dancerIds: [4, 6] }],
    people: [[2,49.24,59.38,50,39,1],[3,38.89,54.22,16,39,1],[1,59.41,53.9,84,39,1],[5,54.48,46.32,67,39,.8],[4,53.71,66.32,58.5,61,1],[7,44.49,46.33,33,39,1],[6,43.94,69.73,41.5,61,1]] },
  { templateId: "rows-2-1-4", shape: "rows",
    people: [[1,50.64,44.87,50,50,1],[2,43.46,32.46,40,32,1],[3,40.31,55.4,40,68,1],[4,28.84,34.75,20,32,1],[5,59,56.18,60,68,1],[6,70.95,37,80,32,1],[7,57.09,37.86,60,32,1]] },
  { templateId: "rows-3-4", shape: "rows",
    people: [[1,42.21,49.96,40,39,1],[2,35.54,62.2,30,61,1],[3,26.43,51.93,20,39,1],[4,49.93,64.33,50,61,1],[5,72.19,52.64,80,39,1],[6,58,52.64,60,39,1],[7,63.28,59.63,70,61,1]] },
  { templateId: "rows-3-2-2", shape: "rows",
    people: [[1,56.42,48.81,62,50,1],[2,36.59,40.7,38,32,1],[3,28.43,54.94,26,68,1],[4,65.47,41.85,62,32,1],[5,45.58,51.47,38,50,1],[6,72.79,57.56,74,68,1],[7,50.96,59.73,50,68,1]] },
  { templateId: "rows-1-2-4", shape: "rows", reviewReasons: [{ kind: "identity", dancerIds: [4] }, { kind: "occluded", dancerIds: [4] }],
    people: [[1,43.29,47.76,40,50,1],[2,34.88,36,20,32,1],[3,46.47,36.47,40,32,1],[4,59.25,31.83,60,32,0],[5,50.44,54.12,50,68,1],[6,64.33,38.07,80,32,1],[7,56.34,48.67,60,50,1]] },
];
function tracedFormation(card: Traced, i: number): Formation {
  const dancer = ([id, x, y, , , confidence]: number[], at: [number, number]): FormationDancer => ({
    id, name: String(id), x: at[0], y: at[1], trackingState: "tracked", identityConfidence: confidence,
    ...(id < 0 ? { unidentified: true } : {}),
  });
  return { formationId: "traced-" + i, name: "队形 " + i, videoTime: 1, isAIGenerated: true, isManuallyEdited: false,
    templateId: card.templateId, shape: card.shape, ...(card.reviewReasons ? { reviewReasons: card.reviewReasons } : {}),
    dancers: card.people.map(p => dancer(p, [p[3], p[4]])), rawDancers: card.people.map(p => dancer(p, [p[1], p[2]])) };
}

test("诊断点名的典型卡不再合列、拉平或反序，名字和模板不变，中心宽深基本随原始", () => {
  TRACED.forEach((card, i) => {
    const before = tracedFormation(card, i);
    const made = sized(before);
    assert.deepEqual(relationBreaks(made), [], `${card.templateId} 第 ${i} 张`);
    assert.equal(made.templateId, before.templateId);
    assert.equal(made.name, before.name);
    assert.deepEqual(made.rawDancers, before.rawDancers);
    assert.deepEqual(made.reviewReasons, before.reviewReasons);
    const raw = before.rawDancers!;
    const mean = (list: FormationDancer[], axis: "x" | "y") => list.reduce((s, d) => s + d[axis], 0) / list.length;
    // 原始太挤时按最小间距等比撑开，中心不动。
    assert.ok(Math.abs(mean(made.dancers, "x") - mean(raw, "x")) < 1.5 && Math.abs(mean(made.dancers, "y") - mean(raw, "y")) < 1.5);
    assert.ok(span(made.dancers, "x") >= span(raw, "x") * .9 - 1e-6, "宽度不被压窄");
    assert.ok(span(made.dancers, "y") >= span(raw, "y") * .6 - 1e-6, "纵深不被拉平");
  });
});

test("自动卡：失跟或估位的人画在原始估计位置，保留估位标记；可靠的人同排适度收拢", () => {
  const raw: Spot[] = [[30, 62], [50, 60], [70, 63], [38, 40], [61, 44]];
  const f = formationOf("rows-3-2", raw, { slots: nearestSlots("rows-3-2", raw), lost: [5] });
  f.rawDancers = f.rawDancers!.map(d => d.id === 5 ? { ...d, depthUncertain: true } : d);
  const made = sized(f);
  assert.deepEqual(relationBreaks(made), []);
  assert.deepEqual([at(made, 5).x, at(made, 5).y], [61, 44]);
  assert.equal(at(made, 5).trackingState, "lost");
  // 前排三人：前后差向本排均值收拢但不拉平，左右向等距轻推但不越过原位顺序。
  const front = [1, 2, 3].map(id => at(made, id));
  assert.ok(span(front, "y") > 0 && span(front, "y") < 3, `前排起伏 ${span(front, "y")}`);
  assert.ok(front[0].x < front[1].x && front[1].x < front[2].x);
  assert.ok(Math.abs(span(made.dancers, "x") - 40) < 1e-6, "宽度照原始");
});

test("手动「整理成标准」不受排内整理影响：同排对齐、左右对称、等距", () => {
  const raw: Spot[] = [[31, 48], [50, 45], [70, 47], [40, 33], [61, 36]];
  const tidy = tidiedAtOwnSize(formationOf("rows-3-2", raw).rawDancers!)!;
  assert.ok(tidy);
  const d = tidy.dancers;
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-6, `${a} ≈ ${b}`);
  near(d[0].y, d[1].y); near(d[1].y, d[2].y); near(d[3].y, d[4].y);
  near(d[1].x - d[0].x, d[2].x - d[1].x);
  near(d[0].x + d[2].x, d[3].x + d[4].x);
  near(d[1].x * 2, d[3].x + d[4].x);
});
