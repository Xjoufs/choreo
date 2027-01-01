/**
 * 2026-12-01 ITZY 第 1–2 步：排法站定通道（整组来回摆）与排法不变就合并。
 */
import assert from "node:assert/strict";
import test from "node:test";

import { buildAutoFormationAnalysisRun, mergeSimilarNeighbours, neighbourMergeLocks } from "../src/cv/autoFormationAnalysis";
import { frameMotionOf } from "../src/cv/holdSegmentation";
import { planMomentSave, rebuildWithSwap, swapKeepingEdits } from "../src/cv/runCorrections";
import { assembleFormationRunFromFrames, assembleFormationRunStages } from "../src/cv/identityAnalysis";
import type { FormationDancer } from "../src/types/formation";
import type {
  AutoFormationAnalysisRun,
  AutoFormationSegment,
  NativePoseFrameDetection,
} from "../src/types/nativePose";

const WIDTH = 1920;
const HEIGHT = 1080;
const H = 400;

type Person = { id: number; x: number; y: number; h?: number };

function makePoseFrame(timestamp: number, people: Person[]): NativePoseFrameDetection {
  const box = (p: Person) => {
    const h = p.h ?? H;
    return { x1: p.x - 60, y1: p.y - h, x2: p.x + 60, y2: p.y };
  };
  return {
    timestamp,
    imageSize: { width: WIDTH, height: HEIGHT },
    detectionCandidates: people.map((p) => ({
      confidence: 0.9, keypoints: [], bbox: box(p), footPoint: { x: p.x, y: p.y },
    })),
    persons: people.map((p) => ({
      targetDancerId: p.id,
      trackId: `dancer-${p.id}`,
      trackingState: "tracked" as const,
      identityConfidence: 1,
      confidence: 0.9,
      keypoints: [],
      bbox: box(p),
      footPoint: { x: p.x, y: p.y },
      needsReview: false,
    })),
    needsReview: false,
  };
}

function borrowedWindow(count: number, mirrored: boolean, direction: -1 | 1) {
  const frames = Array.from({ length: 21 }, (_, k) => {
    const f = makePoseFrame(k / 10, Array.from({ length: count }, (_, i) => {
      const offset = i === 1 ? 20 * Math.max(-3, Math.min(3, k - 10)) : 0;
      const x = WIDTH / 2 + (i - (count - 1) / 2) * 225 + offset;
      return { id: i + 1, x: mirrored ? WIDTH - x : x, y: 740 };
    }));
    f.rawDetectionCount = f.detectionCount = count;
    for (const [i, p] of f.persons.entries()) {
      const { x, y } = p.footPoint!;
      p.keypoints = ["left_hip", "right_hip", "left_ankle", "right_ankle"].map((name, j) =>
        ({ name, x: x + (j % 2 ? 12 : -12), y: y - (j < 2 ? 180 : 0), score: 0.96 }));
      f.detectionCandidates![i].keypoints = p.keypoints;
    }
    return f;
  });
  const original = frames[10].persons[1];
  const donor = frames[10 + direction * 2].persons[1];
  // 两侧有连续观测，只有一侧能核实借框的来源。换掉 persons，保留检测器给的实框。
  for (const k of [9, 10, 11, 10 - direction * 2]) frames[k].persons[1] = { ...donor };
  const project = (stageLateral: "body" | "foot" = "body") => buildAutoFormationAnalysisRun({
    frames, expectedPeople: count, sampleFps: 10, maxFormations: 5, minStableSeconds: 1.5, calibration: null,
    platform: "ios", model: "pose-960-coreml", engine: "coreml", targetPoints: [], stageLateral,
    frameMotion: t => ({ hold: 1, calmness: Math.abs(t - 1), loose: t !== 1, standing: t === 1 }),
  }).segments[0].dancers.find(d => d.id === 2)!;
  return { frames, original, project };
}

test("借框定位只用当前独占实框，不重写身份或脚点切段，前后借和镜像均可", () => {
  for (const count of [3, 5, 8]) for (const mirrored of [false, true]) for (const direction of [-1, 1] as const) {
    const { frames, original, project } = borrowedWindow(count, mirrored, direction);
    const before = JSON.stringify(frames);
    const foot = project("foot"), actual = project();
    assert.equal(JSON.stringify(frames), before);
    frames[10].persons[1] = original;
    const expected = project();
    assert.notEqual(foot.x, expected.x);
    assert.deepEqual(actual, expected);
  }
});

test("借框定位遇到邻帧另一处同号实框或不同来源的借框时保留原位", () => {
  for (const at of [11, 12]) {
    const { frames, project } = borrowedWindow(5, false, -1);
    const other = frames[12].persons[1] = { ...frames[12].persons[1], ...frames[12].detectionCandidates![4] };
    frames[12].persons.pop();
    if (at === 11) {
      frames[11].persons[1] = { ...other };
      frames[12].persons[1] = { ...frames[10].persons[1] };
    }
    assert.equal(project().x, project("foot").x);
  }
});

test("借框定位存此刻仍核实原始前后帧，插入和替换与实框独立重算一致", () => {
  const { frames, original } = borrowedWindow(5, false, -1);
  const make = () => buildAutoFormationAnalysisRun({
    frames, expectedPeople: 5, sampleFps: 10, maxFormations: 5, minStableSeconds: 1.5, calibration: null,
    platform: "ios", model: "pose-960-coreml", engine: "coreml", targetPoints: [],
    identity: {
      method: "anchored-offline-colour-v1", detectionSource: "native", detectionFps: 10, tracking: "auto",
      anchorTimes: [0], usableClicks: [5], labelsBySource: {}, consistencyCuts: 0, corrections: [],
      precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0, tier: "fair" },
    },
    frameMotion: t => ({ hold: 1, calmness: Math.abs(t - 1), loose: t !== 1, standing: t === 1 }),
  });
  const snapshot = () => {
    const run = make();
    const replace = planMomentSave(run, run.formations, null, 1, 0.5);
    const insert = planMomentSave({ ...run, formations: [], segments: [] }, [], null, 1, 0.5);
    assert.ok("kind" in replace && replace.kind === "replace");
    assert.ok("kind" in insert && insert.kind === "insert");
    return [replace.dancers, insert.formation.rawDancers, insert.formation.dancers];
  };
  const before = JSON.stringify(frames);
  const result = snapshot();
  assert.equal(JSON.stringify(frames), before);
  frames[10].persons[1] = original;
  assert.deepEqual(result, snapshot());
});

test("借框定位遇到来源冲突、缺采、多余框、弱髋和未被证实的邻居仍用旧位置", () => {
  for (const change of [
    (f: NativePoseFrameDetection[]) => {
      f[12].persons[1] = { ...f[12].persons[1], ...f[12].detectionCandidates![2] };
      f[12].persons[2] = { ...f[12].persons[2], ...f[12].detectionCandidates![1] };
    },
    (f: NativePoseFrameDetection[]) => { f[11].detectionCandidates = []; },
    (f: NativePoseFrameDetection[]) => { f[10].detectionCandidates!.push(f[10].detectionCandidates![1]); },
    (f: NativePoseFrameDetection[]) => { f[9].detectionCandidates![1].keypoints[0].score = 0.1; },
    (f: NativePoseFrameDetection[]) => { f[8].persons[1].identityConfidence = 0.6; },
    (f: NativePoseFrameDetection[]) => { delete f[8].rawDetectionCount; },
    (f: NativePoseFrameDetection[]) => { f[12].detectionCount = 0; },
    (f: NativePoseFrameDetection[]) => { f[10].persons[0].identityConfidence = NaN; },
    (f: NativePoseFrameDetection[]) => { f[10].persons[0].targetDancerId = 99; },
      (f: NativePoseFrameDetection[]) => { f[9].persons[1].trackId = "dancer-4"; },
      (f: NativePoseFrameDetection[]) => { f[11].persons[1].identityConfidence = .6; },
      (f: NativePoseFrameDetection[]) => { f[9].persons[1].needsReview = true; },
      (f: NativePoseFrameDetection[]) => { f[9].rawDetectionCount = 6; },
      (f: NativePoseFrameDetection[]) => { f[11].detectionCount = 4; },
      (f: NativePoseFrameDetection[]) => {
        f[8].detectionCandidates!.pop();
        f[8].rawDetectionCount = f[8].detectionCount = 4;
      },
      (f: NativePoseFrameDetection[]) => {
        f[12].detectionCandidates!.push(f[12].detectionCandidates![4]);
        f[12].rawDetectionCount = f[12].detectionCount = 6;
      },
    (f: NativePoseFrameDetection[]) => { f[10].persons[2] = { ...f[10].persons[2], ...f[10].detectionCandidates![1] }; },
  ]) {
    const { frames, project } = borrowedWindow(5, false, -1);
    change(frames);
    assert.equal(project().x, project("foot").x);
  }
});

/** 5 人一排（间距 0.75 人高），1 号最左。 */
const BASE_X = [560, 860, 1160, 1460, 1760].map((x) => x - 200);
const BASE_Y = 860;

/** 确定性的小抖动（±0.03 人高），每人每帧不同。 */
function jitter(id: number, k: number): number {
  return Math.sin(id * 12.9898 + k * 78.233) * 0.03 * H;
}

function run(frames: NativePoseFrameDetection[]): AutoFormationAnalysisRun {
  return assembleFormationRunFromFrames({
    frames,
    expectedPeople: 5,
    sampleFps: 10,
    calibration: null,
    platform: "ios",
    model: "pose-960-coreml",
    engine: "coreml",
    targetPoints: [],
  });
}

/** 整组同步左右摆：sx(t) = 0.3 人高 × sin(2π t / 1.6s)，每人只有很小的抖动。order 给出每一时刻谁站在第几个位置。 */
function swayFrames(
  seconds: number,
  orderAt: (t: number) => number[],
  amplitude = 0.3,
): NativePoseFrameDetection[] {
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= seconds * 10; k += 1) {
    const t = k / 10;
    const sx = amplitude * H * Math.sin((2 * Math.PI * t) / 1.6);
    const order = orderAt(t);
    frames.push(makePoseFrame(t, order.map((id, slot) => ({
      id,
      x: BASE_X[slot] + sx + jitter(id, k),
      y: BASE_Y + jitter(id + 7, k) * 0.2,
    }))));
  }
  return frames;
}

/** 左边一对先换，大家原地跳 1.6 秒，右边一对再换。期间 2、4 在前，3 居中。 */
function betweenCrossings(travel: "none" | "group" | "solo" = "none"): NativePoseFrameDetection[] {
  const ramp = (u: number) => Math.max(0, Math.min(1, u));
  return Array.from({ length: 97 }, (_, k) => {
    const t = k / 10;
    const moving = Math.max(0, Math.min(1.6, t - 4));
    return makePoseFrame(t, BASE_X.map((x, i) => {
      const id = i + 1;
      const first = (id === 1 ? 1 : id === 2 ? -1 : 0) * 300 * (1 - ramp(t - 3));
      const last = (id === 4 ? 1 : id === 5 ? -1 : 0) * 300 * ramp(t - 5.6);
      const depth = id === 2 || id === 4 ? 80 : id === 3 ? 40 : 0;
      return {
        id,
        x: x + first + last + jitter(id, k) + (travel === "group" ? 95 * moving : 0),
        y: 700 + depth + jitter(id, k) * 0.2 + (travel === "solo" && id === 3 ? 72 * moving : 0),
      };
    }));
  });
}

/** 连续三次换位。前两次各自站定，第二次离前一段的边界不到一秒。 */
function quickChanges(mirrored = false, travel: "none" | "group" | "solo" | "sidestep" = "none",
  { step = 0.4, span = 1.8, noise = 1 } = {}) {
  const ramp = (t: number) => Math.min(1, Math.max(0, t));
  const start = 5.6 + step;
  const end = start + span;
  const swap = (slot: number, start: number) => slot < start ? slot
    : (slot - start) % 2 ? slot - 1 : Math.min(slot + 1, 4);
  return Array.from({ length: Math.round((end + step + 3) * 10) + 1 }, (_, k) => {
    const t = k / 10;
    const walking = Math.max(0, Math.min(span, t - start));
    return makePoseFrame(t, BASE_X.map((_, i) => {
      const prev = travel === "sidestep" ? i : swap(i, 0);
      const slot = i + (swap(prev, 1) - prev) * (1 - ramp(t - 3))
        + (prev - i) * (1 - ramp((t - 5.6) / step)) + (swap(i, 1) - i) * ramp((t - end) / step);
      const drift = travel === "sidestep" ? 120 * ramp((t - 5.6) / step) : travel === "group" ? 95 * walking : 0;
      const offset = noise * jitter(i + 1, k);
      const x = WIDTH / 2 + 228 * (slot - 2) + offset + drift;
      return {
        id: i + 1, x: mirrored ? WIDTH - x : x,
        y: 700 + (i % 3) * 40 + offset * 0.2 + (travel === "solo" && i === 2 ? 72 * walking : 0),
      };
    }));
  });
}

test("紧邻两次站定分别保留，锁定时段不吞两侧换位，镜像同样适用", () => {
  for (const mirrored of [false, true]) {
    const result = run(quickChanges(mirrored));
    const { segments, formations, formationTransitions } = result;
    assert.equal(segments.length, 4, JSON.stringify(segments.map(s => [s.startTime, s.representativeTime, s.endTime])));
    assert.deepEqual(formations.map(f => [...f.rawDancers!].sort((a, b) => a.x - b.x)
      .map(d => d.id).join("")), ["24153", "21435", "12345", "13254"].map(order =>
        mirrored ? [...order].reverse().join("") : order));
    const middle = segments[2];
    assert.ok(middle.startTime >= 6 && middle.startTime < middle.endTime && middle.endTime <= 7.8);
    assert.ok(middle.startTime <= middle.representativeTime && middle.representativeTime <= middle.endTime);
    assert.ok(middle.sourceFrameTimestamps.length >= 16);
    const samples = middle.sourceFrameTimestamps;
    assert.ok(middle.startTime > samples[0] && middle.endTime < samples[samples.length - 1]);
    assert.equal(formationTransitions.length, 3);
    for (const [i, transition] of formationTransitions.entries()) {
      assert.equal(transition.startTime, segments[i].endTime);
      assert.equal(transition.endTime, segments[i + 1].startTime);
      assert.equal(transition.duration, Number((transition.endTime - transition.startTime).toFixed(2)));
    }
  }
});

test("慢换位后紧邻段的播放从连续站稳的首个半窗中点开始，起步时不锁卡", () => {
  for (const mirrored of [false, true]) {
    const frames = quickChanges(mirrored, "none", { step: 1.2, span: 1.5, noise: 0.5 });
    const moved = run(frames).segments.find(s => s.representativeTime >= 6.8 && s.representativeTime <= 8.3);
    assert.ok(moved);
    assert.equal(moved.startTime, 7.3);
    assert.ok(moved.endTime <= 8.3 && moved.endTime > moved.startTime);
  }
});

test("队形上限只够原有三张时，紧邻段不能挤掉片尾", () => {
  const { run: result } = assembleFormationRunStages({
    frames: quickChanges(), expectedPeople: 5, sampleFps: 10, calibration: null,
    platform: "ios", engine: "coreml", model: "pose-960-coreml", targetPoints: [], maxFormations: 3,
  });
  assert.deepEqual(result.segments.map(s => s.representativeTime), [0.6, 5.1, 10.9]);
  assert.deepEqual(result.formationTransitions.map(t => [t.startTime, t.endTime]), [[2.7, 3.8], [5.8, 8.6]]);
});

test("紧邻段名额只扣实际成卡，兼容毫秒采样和没有成卡的短窗", () => {
  const sequence = [quickChanges(), quickChanges(true, "none", { span: 2.2 }), quickChanges(false, "none", { span: 2.2 })].flat();
  for (const minStableSeconds of [1.5, 1.7]) {
    const frames = sequence.map((f, i) => ({ ...f, timestamp: minStableSeconds === 1.5 ? Math.round(100.1 * i) / 1000 : i / 10 }));
    const options = { frames, expectedPeople: 5, sampleFps: 10, minStableSeconds, calibration: null,
      platform: "ios" as const, engine: "coreml" as const, model: "pose-960-coreml", targetPoints: [] };
    const reps = (maxFormations: number) => assembleFormationRunFromFrames({ ...options, maxFormations }).segments.map(s => s.representativeTime);
    const original = reps(9);
    const extra = reps(12).filter(t => !original.includes(t));
    assert.equal(original.length, 9);
    assert.ok(original[8] > 32);
    assert.equal(extra.length, minStableSeconds === 1.5 ? 3 : 2);
    assert.deepEqual(reps(10), [...original, extra[0]].sort((a, b) => a - b));
  }
});

test("紧邻同序侧移不向远处借换位，保留原卡的代表时刻和终点", () => {
  for (const mirrored of [false, true]) {
    const { segments } = run(quickChanges(mirrored, "sidestep"));
    assert.equal(segments.length, 3);
    assert.deepEqual([segments[1].startTime, segments[1].representativeTime, segments[1].endTime], [3.8, 4.9, 5.7]);
  }
});

test("紧邻段仍在移位、弱号、缺采或借框时不补", () => {
  const weak = quickChanges();
  weak[69].persons[2].identityConfidence = 0;
  const borrowed = quickChanges();
  borrowed[69].detectionCandidates!.pop();
  const gap = quickChanges().filter(f => f.timestamp !== 6.9);
  for (const frames of [weak, borrowed, gap, quickChanges(false, "group"), quickChanges(false, "solo")]) {
    assert.ok(!run(frames).segments.some(s => s.representativeTime >= 6 && s.representativeTime <= 7.8));
  }
});

/** 全组原地摆，左右两端各一对用 0.4 秒交换，短暂停一下再前后散开。 */
function crossingAtTail(start: number, mirrored = false, turnBack = false): NativePoseFrameDetection[] {
  const ramp = (u: number) => Math.max(0, Math.min(1, u));
  return Array.from({ length: start + 20 }, (_, k) => {
    const step = k - start;
    const crossing = ramp(step / 4) - (turnBack ? ramp((step - 5) / 2) : 0);
    const sway = 100 * Math.sin(k * Math.PI * 2 / 16);
    const spread = 125 * (ramp((10 - k) / 8) + ramp((step - 7) / 6));
    return makePoseFrame(k / 10, [1, -1, 0, 1, -1].map((direction, i) => ({
      id: i + 1,
      x: WIDTH / 2 + (mirrored ? -1 : 1) * (120 * (i - 2 + direction * crossing) + sway),
      y: 700 + (i % 2 === 0 ? spread : -spread),
    })));
  });
}

function beforeCrossing(frames = crossingAtTail(34)): AutoFormationAnalysisRun {
  return { ...run(frames), identity: {
    method: "anchored-offline-colour-v1", detectionSource: "mock", detectionFps: 10, tracking: "auto",
    anchorTimes: [], usableClicks: [], labelsBySource: {}, consistencyCuts: 0, corrections: [],
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0, tier: "good" },
  } };
}

test("区间改号不丢原地摆动，未剪短采样，不改实框，镜像也成立", () => {
  for (const mirror of [false, true]) {
    const old = beforeCrossing(crossingAtTail(34, mirror));
    const before = JSON.stringify(old);
    const next = rebuildWithSwap(old, null, 1.2, 1, 2, { endTime: 4 });
    assert.equal(JSON.stringify(old), before);
    assert.equal(next.formations.length, 1);
    const [s] = next.segments;
    assert.equal(s.representativeTime, 2.8);
    assert.deepEqual(s.sourceFrameTimestamps, old.segments[0].sourceFrameTimestamps);
    assert.deepEqual(s.positionFrameTimestamps, old.segments[0].positionFrameTimestamps);
    for (const [i,f] of next.frames.entries()) {
      assert.equal(f.detectionCandidates, old.frames[i].detectionCandidates);
      assert.equal(f.persons[0].targetDancerId, i >= 12 && i < 40 ? 2 : 1);
    }
    assert.equal(s.dancers.find(p => p.id === 2)?.x, old.segments[0].dancers.find(p => p.id === 1)?.x);
  }
});

test("原卡本身错号时按改后的号重算，不能把旧位置和旧号一起带回", () => {
  const right = beforeCrossing();
  const wrong = rebuildWithSwap(right, null, 0, 1, 2);
  const fixed = rebuildWithSwap(wrong, null, 1.2, 1, 2, { endTime: 4 });
  const x = (r: AutoFormationAnalysisRun) => r.formations[0]?.dancers.find(p => p.id === 1)?.x;
  assert.notEqual(x(wrong), x(right));
  assert.equal(x(fixed), x(right));
  assert.equal(fixed.frames[28].persons[0].targetDancerId, 1);
  assert.equal(fixed.frames[40].persons[0].targetDancerId, 2);
});

test("旧段中途改号、旧段不完整、删段或无实测来源均不借旧段", () => {
  const old = beforeCrossing();
  const [s] = old.segments;
  const count = (r: AutoFormationAnalysisRun, at = 1.2) => rebuildWithSwap(r, null, at, 1, 2, { endTime: 4 }).formations.length;
  assert.equal(count(old, 1.3), 0);
  assert.equal(count({ ...old, segments: [{ ...s, sourceFrameTimestamps: s.sourceFrameTimestamps.filter(t => t !== 2) }] }), 0);
  assert.equal(count({ ...old, segments: [{ ...s, positionFrameTimestamps: undefined }] }), 0);
  assert.equal(count({ ...old, identity: { ...old.identity!, removedSpans: [{ start: 2.5, end: 3 }] } }), 0);
  assert.equal(count({ ...old, frames: old.frames.map(f => f.timestamp === 2 ? { ...f, detectionCandidates: [] } : f) }), 0);
});

test("原有手摆与人工起止均保留，附近不再补一张", () => {
  const old = beforeCrossing();
  const [f] = old.formations;
  for (const form of [
    { ...f, isManuallyEdited: true, dancers: f.dancers.map(d => ({ ...d, y: d.y + 6 })) },
    { ...f, startTime: 1.1, endTime: 3.7 },
  ]) {
    const next = swapKeepingEdits(old, null, { formations: [form], transitions: [] }, 1.2, 1, 2, undefined, { endTime: 4 })!;
    assert.equal(next.analysis.formations.length, 0);
    assert.equal(next.formations.length, 1);
    assert.equal(next.keptManual, 1);
    assert.deepEqual(next.formations[0].dancers, form.dancers);
    assert.equal(next.formations[0].startTime, form.startTime);
    assert.equal(next.formations[0].endTime, form.endTime);
  }
});

test("两个不相交区间的改号与先后无关，第二次全曲重算不丢前一次复验的段", () => {
  const run = beforeCrossing();
  const state = { analysis: run, formations: run.formations, transitions: run.formationTransitions };
  const earlier = (q: typeof state) => swapKeepingEdits(q.analysis, null, q, 0.1, 3, 4, undefined, { endTime: 0.2 })!;
  const later = (q: typeof state) => swapKeepingEdits(q.analysis, null, q, 1.2, 1, 2, undefined, { endTime: 4 })!;
  const a = earlier(later(state)), b = later(earlier(state));
  assert.deepEqual(a.analysis.frames, b.analysis.frames);
  assert.equal(a.formations.length, 1);
  assert.equal(b.formations.length, 1);
  assert.deepEqual(a.formations[0].dancers, b.formations[0].dancers);
  assert.deepEqual(a.analysis.segments[0].sourceFrameTimestamps, b.analysis.segments[0].sourceFrameTimestamps);
});

test("原段重验不能挤掉后面已合格的卡", () => {
  const first = crossingAtTail(34);
  const tail = crossingAtTail(34, true).map((f,i) => ({ ...f, timestamp: (first.length + i) / 10 }));
  const old = beforeCrossing([...first, ...tail]);
  const times = (maxFormations: number) => rebuildWithSwap(old, null, 1.2, 1, 2, { endTime: 4, maxFormations })
    .formations.map(f => f.videoTime);
  assert.deepEqual(times(1), [7.4]);
  assert.deepEqual(times(2), [2.8, 7.4]);
});

test("半窗补出的站定段在两对换位前结束，镜像也把换位过程留给走位", () => {
  for (const mirrored of [false, true]) {
    const frames = crossingAtTail(34, mirrored);
    const result = run(frames);
    assert.deepEqual(result.segments.map(s => [s.startTime, s.representativeTime, s.endTime]), [[1.2, 2.8, 3.4]]);
    const motion = frameMotionOf(frames, 5);
    assert.ok(motion.get(3.4)?.sway);
    assert.ok(!motion.get(3.8)?.sway);
  }
});

test("半窗尾部短暂交叉又换回，或截短后不足两秒时保留原卡", () => {
  const span = (frames: NativePoseFrameDetection[]) => run(frames).segments.map(s => [s.startTime, s.endTime]);
  assert.deepEqual(span(crossingAtTail(32)), [[1.2, 3.2]]);
  assert.deepEqual(span(crossingAtTail(32, false, true)), [[1.2, 3.7]]);
  assert.deepEqual(span(crossingAtTail(30)), [[1.2, 3.5]]);
});

test("两次换位之间短暂停稳也有自己的卡，代表帧和前后排来自这段原地舞步", () => {
  const result = run(betweenCrossings());
  assert.equal(result.segments.length, 3, JSON.stringify(result.segments.map(s => [s.startTime, s.endTime])));
  const [first, middle, last] = result.segments;
  assert.ok(first.endTime <= 3 && last.startTime >= 6.6);
  assert.ok(middle.startTime >= 4 && middle.endTime <= 5.6 && middle.endTime - middle.startTime >= 1.5 - 1e-6);
  assert.ok(middle.representativeTime >= 4.5 && middle.representativeTime <= 5.1);
  const dancers = result.formations[1].rawDancers!;
  assert.deepEqual([...dancers].sort((a, b) => a.x - b.x).map(d => d.id), [1, 2, 3, 4, 5]);
  const y = (id: number) => dancers.find(d => d.id === id)!.y;
  assert.ok(Math.min(y(2), y(4)) > y(3) && y(3) > Math.max(y(1), y(5)));
});

test("短停里多出的框和推断号只支持取位，播放只锁住站稳的核心，保留两侧换位", () => {
  const frames = betweenCrossings(), f = frames[48];
  const reference = run(frames).segments[1];
  f.persons[1].identityConfidence = .8;
  f.detectionCandidates!.push({...f.detectionCandidates![1], confidence:.35});
  f.rawDetectionCount = f.detectionCount = f.detectionCandidates!.length;
  const s = run(frames).segments[1];
  assert.deepEqual(s.positionFrameTimestamps,reference.positionFrameTimestamps);
  assert.equal(s.representativeTime,reference.representativeTime);
  assert.ok(s.startTime > reference.startTime && s.endTime < reference.endTime);
  assert.ok(s.startTime <= s.representativeTime && s.endTime >= s.representativeTime);
});

test("两次换位间仍在横移、向前走、漏采或靠邻帧借人时不拼出短队形", () => {
  const gap = betweenCrossings().filter(frame => frame.timestamp !== 4.8);
  const borrowed = betweenCrossings();
  borrowed[48].detectionCandidates!.pop();
  const doubtful = betweenCrossings();
  doubtful[48].persons[2].identityConfidence = 0;
  const weak = betweenCrossings();
  weak[48].persons[2].confidence = 0;
  for (const frames of [betweenCrossings("group"), betweenCrossings("solo"), gap, borrowed, doubtful, weak]) {
    assert.ok(!frameMotionOf(frames, 5).get(4.7)?.sway);
    const segments = run(frames).segments;
    assert.equal(segments.length, 2, JSON.stringify(segments.map(s => [s.startTime, s.endTime])));
    assert.ok(segments[0].endTime <= 3 && segments[1].startTime >= 6.6);
  }
});

test("规则抽样的毫秒抖动不改变站定段或站位，回放仍用原始时间戳", () => {
  const frames = swayFrames(8, () => [1, 2, 3, 4, 5]);
  const jittered = frames.map((frame, i) => ({
    ...frame, timestamp: frame.timestamp + 0.003 * Math.sin(i),
  }));
  const timestamps = jittered.map(f => f.timestamp);
  const reference = run(frames);
  const result = assembleFormationRunStages({
    frames: jittered, sampleFps: 10, expectedPeople: 5, calibration: null,
    platform: "ios", model: "pose-960-coreml", engine: "coreml", targetPoints: [],
  });
  assert.deepEqual(result.run.segments.map(s => s.representativeTime), reference.segments.map(s => s.representativeTime));
  assert.deepEqual(result.run.segments, reference.segments);
  assert.deepEqual(result.run.formations, reference.formations);
  for (const stage of [result.rawRun, result.mergedRun, result.run]) {
    assert.deepEqual(stage.frames.map(f => f.timestamp), timestamps);
  }
  assert.deepEqual([...result.motion.keys()], timestamps);
  assert.deepEqual(jittered.map(f => f.timestamp), timestamps);
});

test("固定偏移的连续采样遇到毫秒抖动，保留两次换位之间的卡和原始帧", () => {
  const source = betweenCrossings().map((f, i) => ({ ...f, frameIndex: i, timestamp: (10 * i + 1) / 100 }));
  const empty = { ...source[0], timestamp: 0, rawDetectionCount: 0, detectionCount: 0, detectionCandidates: [] };
  for (const first of [source[0], { ...empty, persons: [] }, { ...empty, persons: structuredClone(source[1].persons) }]) {
    const exact = [first, ...source.slice(1)];
    const frames = exact.map((f, i) => ({ ...f, timestamp: f.timestamp + 0.003 * Math.sin(i) }));
    const times = frames.map(f => f.timestamp);
    const reference = run(exact);
    const actual = run(frames);
    assert.equal(reference.formations.length, 3);
    assert.deepEqual(actual.segments.map(s => [s.startTime, s.endTime, s.representativeTime]),
      reference.segments.map(s => [s.startTime, s.endTime, s.representativeTime]));
    assert.deepEqual(actual.formations, reference.formations);
    assert.deepEqual(actual.frames.map(f => f.timestamp), times);
    assert.deepEqual(frames.map(f => f.timestamp), times);
  }
});

test("片头有真框、人物来源不明或采样中断时不套用后续帧的固定偏移", () => {
  const source = betweenCrossings().map((f, i) => ({
    ...f, frameIndex: i, timestamp: (10 * i + 1) / 100 + 0.003 * Math.sin(i),
  }));
  const first = { ...source[0], timestamp: 0, rawDetectionCount: 0, detectionCount: 0 };
  const empty = { ...first, persons: [], detectionCandidates: [] };
  const borrowed = { ...empty, persons: source[1].persons };
  for (const frames of [
    [first, ...source.slice(1)],
    [{ ...first, detectionCandidates: [] }, ...source.slice(1)],
    [{ ...empty, rawDetectionCount: 1 }, ...source.slice(1)],
    [{ ...empty, detectionCount: 1 }, ...source.slice(1)],
    [borrowed, { ...source[1], detectionCandidates: [] }, ...source.slice(2)],
    [empty, ...source.slice(2)].map(({ frameIndex: _, ...f }) => f),
    source.filter((_, i) => i !== 48),
    source.map((f, i) => i === 48 ? { ...f, frameIndex: i + 1 } : f),
    source.map((f, i) => i === 48 ? { ...f, timestamp: f.timestamp + 0.02 } : f),
  ]) {
    const result = assembleFormationRunStages({
      frames, sampleFps: 10, expectedPeople: 5, calibration: null,
      platform: "ios", model: "pose-960-coreml", engine: "coreml", targetPoints: [],
    });
    assert.deepEqual(result.motion, frameMotionOf(frames, 5));
  }
});

test("不等间隔、漏采和非整数帧率按原始时间判站定", () => {
  const normal = swayFrames(4, () => [1, 2, 3, 4, 5]);
  const jittered = normal.map((f, i) => ({ ...f, timestamp: f.timestamp + 0.003 * Math.sin(i) }));
  for (const [sampleFps, frames] of [
    [10, jittered.map((f, i) => i === 15 ? { ...f, timestamp: f.timestamp + 0.02 } : f)],
    [10, jittered.filter((_, i) => i !== 15)],
    [7.5, normal.map((f, i) => ({ ...f, timestamp: i / 7.5 }))],
  ] as const) {
    const result = assembleFormationRunStages({
      frames, sampleFps, expectedPeople: 5, calibration: null,
      platform: "ios", model: "pose-960-coreml", engine: "coreml", targetPoints: [],
    });
    assert.deepEqual(result.motion, frameMotionOf(frames, 5));
  }
});

test("规则抽样的缺号卡仍指向原始视频帧", () => {
  const source = swayFrames(4, () => [1, 2, 3, 4, 5], 0).map(f => ({ ...f, persons: [] }));
  const frames = source.map((f, i) => ({ ...f, timestamp: f.timestamp + 0.003 * Math.sin(i) }));
  const reference = run(source).formations[0];
  const winner = source.findIndex(f => f.timestamp === reference.videoTime);
  const result = run(frames);
  assert.equal(result.formations.length, 1);
  const card = result.formations[0];
  assert.equal(card.videoTime, frames[winner].timestamp);
  assert.equal(card.formationId, "auto-unidentified-" + card.videoTime);
  assert.equal(card.dancers[0].id, -(Math.round(card.videoTime! * 1000000) * 64 + 1));
  assert.deepEqual(result.segments[0].sourceFrameTimestamps, frames.map(f => f.timestamp));
  assert.deepEqual(result.segments[0].positionFrameTimestamps, [card.videoTime]);
});

test("ITZY 问题 1：整组同步左右摆 ±0.3 人高、左右顺序不变 → 1 个队形，代表时刻离段首尾 ≥ 0.5 秒", () => {
  const result = run(swayFrames(8, () => [1, 2, 3, 4, 5]));
  assert.equal(result.segments.length, 1, JSON.stringify(result.segments.map((s) => [s.startTime, s.endTime])));
  const seg = result.segments[0];
  assert.ok(seg.endTime - seg.startTime >= 6, `段应覆盖大部分时段，实际 ${seg.startTime}–${seg.endTime}`);
  assert.ok(seg.representativeTime - seg.startTime >= 0.5 - 1e-6 && seg.endTime - seg.representativeTime >= 0.5 - 1e-6,
    `代表时刻 ${seg.representativeTime} 离段首尾不足 0.5 秒（${seg.startTime}–${seg.endTime}）`);
  const margin = Math.max(0.5, 0.15 * (seg.endTime - seg.startTime));
  assert.ok(seg.representativeTime - seg.startTime >= margin - 0.11 && seg.endTime - seg.representativeTime >= margin - 0.11,
    `代表时刻应离段首尾 ≥ max(0.5, 15% 段长) = ${margin.toFixed(2)}`);
});

test("ITZY 问题 1：整组单向平移 1 人高（顺序不变）→ 不出队形（2026-11-14 的教训：单向挪动不算站定）", () => {
  for (const seconds of [2.5, 4, 6, 8]) {
    const frames: NativePoseFrameDetection[] = [];
    for (let k = 0; k <= seconds * 10; k += 1) {
      const t = k / 10;
      const sx = (t / seconds) * H; // 总共平移 1 人高
      frames.push(makePoseFrame(t, [1, 2, 3, 4, 5].map((id, slot) => ({
        id, x: BASE_X[slot] + sx + jitter(id, k), y: BASE_Y,
      }))));
    }
    // 排法站定通道一帧都不能补（8 秒那一档平移速度 0.125 人高 / 秒，原有的宽松段通道会切出一小段，这是改前就有的行为，不在这里管）。
    const motion = frameMotionOf(frames, 5);
    assert.ok([...motion.values()].every((entry) => !entry.sway), `${seconds} 秒平移 1 人高不应被排法站定通道补成站定`);
    if (seconds <= 6) {
      const result = run(frames);
      assert.equal(result.segments.length, 0,
        `${seconds} 秒平移 1 人高不应出队形，实际 ${JSON.stringify(result.segments.map((s) => [s.startTime, s.endTime]))}`);
    }
  }
});

test("ITZY 问题 1：摆动中途两人对调 → 2 个队形，代表时刻不落在对调过程里", () => {
  // 0–7.4 秒顺序 12345；7.5–8.5 秒 2、3 号对调走位；8.6–16 秒顺序 13245。
  const frames: NativePoseFrameDetection[] = [];
  for (let k = 0; k <= 160; k += 1) {
    const t = k / 10;
    const sx = 0.3 * H * Math.sin((2 * Math.PI * t) / 1.6);
    const swap = Math.min(1, Math.max(0, (t - 7.5) / 1.0)); // 0 → 1
    const xOf = (id: number, slot: number) => {
      if (id === 2) return BASE_X[1] + swap * (BASE_X[2] - BASE_X[1]);
      if (id === 3) return BASE_X[2] + swap * (BASE_X[1] - BASE_X[2]);
      return BASE_X[slot];
    };
    frames.push(makePoseFrame(t, [1, 2, 3, 4, 5].map((id, slot) => ({
      id, x: xOf(id, slot) + sx + jitter(id, k), y: BASE_Y + (id === 2 && swap > 0 && swap < 1 ? 60 : 0),
    }))));
  }
  const result = run(frames);
  assert.equal(result.segments.length, 2, JSON.stringify(result.segments.map((s) => [s.startTime, s.endTime, s.representativeTime])));
  const [a, b] = result.segments;
  assert.ok(a.representativeTime < 7.5 && b.representativeTime > 8.5,
    `代表时刻 ${a.representativeTime} / ${b.representativeTime} 不应落在 7.5–8.5 秒的对调过程里`);
});

// ── 排法不变就合并（ITZY 问题 2） ──

function makeRun(options: {
  a: { start: number; end: number; rep: number; image: Person[]; stage: Array<{ id: number; x: number; y: number }> };
  b: { start: number; end: number; rep: number; image: Person[]; stage: Array<{ id: number; x: number; y: number }> };
  /** 两段之间的帧（t → 人）；不给就没有帧。 */
  between?: (t: number) => Person[];
}): { run: AutoFormationAnalysisRun; frames: NativePoseFrameDetection[]; segA: AutoFormationSegment; segB: AutoFormationSegment; motion: Map<number, { hold: number | null; calmness: number }> } {
  const frames: NativePoseFrameDetection[] = [];
  const motion = new Map<number, { hold: number | null; calmness: number }>();
  const ts = (from: number, to: number) => {
    const out: number[] = [];
    for (let k = Math.round(from * 10); k <= Math.round(to * 10); k += 1) out.push(k / 10);
    return out;
  };
  const tsA = ts(options.a.start, options.a.end);
  const tsB = ts(options.b.start, options.b.end);
  for (const t of tsA) { frames.push(makePoseFrame(t, options.a.image)); motion.set(t, { hold: 0, calmness: 0.02 }); }
  if (options.between) {
    for (const t of ts(options.a.end + 0.1, options.b.start - 0.1)) {
      frames.push(makePoseFrame(t, options.between(t)));
      motion.set(t, { hold: null, calmness: 1 });
    }
  }
  for (const t of tsB) { frames.push(makePoseFrame(t, options.b.image)); motion.set(t, { hold: 1, calmness: 0.08 }); }
  const dancers = (pts: Array<{ id: number; x: number; y: number }>): FormationDancer[] =>
    pts.map((p) => ({ id: p.id, name: String(p.id), x: p.x, y: p.y, trackingState: "tracked" }));
  const seg = (index: number, spec: typeof options.a, stamps: number[]): AutoFormationSegment => ({
    segmentId: `auto-segment-${index}`,
    linkedFormationId: `auto-form-${index}`,
    startTime: spec.start,
    endTime: spec.end,
    representativeTime: spec.rep,
    holdSource: "core",
    confidence: 0.9,
    lowConfidence: false,
    needsReview: false,
    expectedPeople: 5,
    detectedPeople: 5,
    sourceFrameTimestamps: stamps,
    positionFrameTimestamps: stamps.filter((t) => Math.abs(t - spec.rep) <= 0.5 + 1e-6),
    dancers: dancers(spec.stage),
  });
  const segA = seg(1, options.a, tsA);
  const segB = seg(2, options.b, tsB);
  const run: AutoFormationAnalysisRun = {
    engine: "coreml",
    platform: "ios",
    model: "pose-960-coreml",
    sampleFps: 10,
    expectedPeople: 5,
    processedAt: "2026-12-01T00:00:00.000Z",
    applicationStatus: "preview",
    frames,
    segments: [segA, segB],
    formations: [segA, segB].map((s, i) => ({
      formationId: s.linkedFormationId, name: `Formation ${i + 1}`, videoTime: s.representativeTime,
      dancers: s.dancers, isAIGenerated: true, isManuallyEdited: false, needsReview: false,
    })),
    formationTransitions: [{
      transitionId: "t1", fromFormationId: "auto-form-1", toFormationId: "auto-form-2",
      startTime: segA.endTime, endTime: segB.startTime, duration: segB.startTime - segA.endTime, confidence: 0.9,
    }],
  };
  return { run, frames, segA, segB, motion };
}

const ROW_STAGE = [20, 35, 50, 65, 80].map((x, i) => ({ id: i + 1, x, y: 50 }));
const ROW_IMAGE: Person[] = BASE_X.map((x, i) => ({ id: i + 1, x, y: BASE_Y }));

test("ITZY 问题 2：两段隔了 4 秒（gap 锁）、中间左右顺序一直没变 → 排法不变就合并", () => {
  const sway = (t: number) => ROW_IMAGE.map((p) => ({ ...p, x: p.x + 0.25 * H * Math.sin(t * 3) }));
  const { run: r, frames, segA, segB, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: ROW_IMAGE, stage: ROW_STAGE },
    b: { start: 6.5, end: 9, rep: 7.8, image: ROW_IMAGE, stage: ROW_STAGE },
    between: sway,
  });
  assert.ok(neighbourMergeLocks(segA, segB, frames).includes("gap"));
  const merged = mergeSimilarNeighbours(r, frames, { motion });
  assert.equal(merged.segments.length, 1);
  assert.equal(merged.segments[0].startTime, 0);
  assert.equal(merged.segments[0].endTime, 9);
});

test("ITZY 问题 2：中间有两人换过左右（之后又换回来）→ 不合并", () => {
  const between = (t: number) => (t >= 3.5 && t <= 5.5
    ? ROW_IMAGE.map((p) => (p.id === 2 ? { ...p, x: BASE_X[2] } : p.id === 3 ? { ...p, x: BASE_X[1] } : p))
    : ROW_IMAGE);
  const { run: r, frames, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: ROW_IMAGE, stage: ROW_STAGE },
    b: { start: 6.5, end: 9, rep: 7.8, image: ROW_IMAGE, stage: ROW_STAGE },
    between,
  });
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

test("ITZY 问题 2：一排 ↔ 前 2 后 3（左右顺序一直不变）→ 不合并", () => {
  // 2、4 号往后退 0.06 人高（24 px）：画面去平移残差不大，靠 rows 锁（一排 ↔ 多排不放宽）拦住。
  const twoThree = ROW_IMAGE.map((p) => (p.id === 2 || p.id === 4 ? { ...p, y: p.y - 24 } : p));
  const twoThreeStage = ROW_STAGE.map((d) => (d.id === 2 || d.id === 4 ? { ...d, y: 42 } : d));
  const { run: r, frames, segA, segB, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: ROW_IMAGE, stage: ROW_STAGE },
    b: { start: 3.0, end: 5.5, rep: 4.2, image: twoThree, stage: twoThreeStage },
    between: () => ROW_IMAGE,
  });
  const locks = neighbourMergeLocks(segA, segB, frames);
  assert.ok(locks.includes("rows"), JSON.stringify(locks));
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

test("ITZY 问题 2：V 字 ↔ 跪姿前 3 后 2（左右顺序一直不变）→ 不合并（image 锁不放宽）", () => {
  // V：3 号最前，1、5 号最后；跪姿前 3 后 2：1、3、5 前，2、4 后，人框只剩 0.6 人高。
  const vImage = ROW_IMAGE.map((p) => ({ ...p, y: BASE_Y - [80, 40, 0, 40, 80][p.id - 1] }));
  const vStage = ROW_STAGE.map((d) => ({ ...d, y: 50 - [16, 8, 0, 8, 16][d.id - 1] }));
  const kneelImage = ROW_IMAGE.map((p) => ({ ...p, y: BASE_Y - (p.id % 2 === 0 ? 60 : 0), h: 0.6 * H }));
  const kneelStage = ROW_STAGE.map((d) => ({ ...d, y: d.id % 2 === 0 ? 38 : 50 }));
  const { run: r, frames, segA, segB, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: vImage, stage: vStage },
    b: { start: 3.0, end: 5.5, rep: 4.2, image: kneelImage, stage: kneelStage },
    between: () => vImage,
  });
  const locks = neighbourMergeLocks(segA, segB, frames);
  assert.ok(locks.includes("image"), JSON.stringify(locks));
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

// ── 返工 1（审查 M1 / M2）──

test("返工 1 M1：前 2 后 3 → 3 号从后排走到两排中间（2-1-2），左右顺序不变也不合并", () => {
  // 2、4 号在前（y 大），1、3、5 号在后；之后 3 号往前 30 px（约 0.075 人高，舞台 +11 格）。
  const before = ROW_IMAGE.map((p) => ({ ...p, y: p.id === 2 || p.id === 4 ? BASE_Y + 40 : BASE_Y }));
  const after = before.map((p) => (p.id === 3 ? { ...p, y: p.y + 30 } : p));
  const stageA = ROW_STAGE.map((d) => ({ ...d, y: d.id === 2 || d.id === 4 ? 62 : 40 }));
  const stageB = stageA.map((d) => (d.id === 3 ? { ...d, y: 51 } : d));
  const { run: r, frames, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: before, stage: stageA },
    b: { start: 8.5, end: 11, rep: 9.8, image: after, stage: stageB },
    between: (t) => before.map((p) => (p.id === 3 ? { ...p, y: p.y + 30 * Math.min(1, (t - 2.5) / 6) } : p)),
  });
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

test("返工 1 M1：前 3 后 2 → 中间 3 号再往前 0.08 人高（1-2-2 箭头），左右顺序不变也不合并", () => {
  const before = ROW_IMAGE.map((p) => ({ ...p, y: p.id % 2 === 1 ? BASE_Y + 40 : BASE_Y }));
  const after = before.map((p) => (p.id === 3 ? { ...p, y: p.y + 32 } : p));
  const stageA = ROW_STAGE.map((d) => ({ ...d, y: d.id % 2 === 1 ? 62 : 40 }));
  const stageB = stageA.map((d) => (d.id === 3 ? { ...d, y: 73 } : d));
  const { run: r, frames, motion } = makeRun({
    a: { start: 0, end: 2.5, rep: 1.2, image: before, stage: stageA },
    b: { start: 8.5, end: 11, rep: 9.8, image: after, stage: stageB },
    between: (t) => before.map((p) => (p.id === 3 ? { ...p, y: p.y + 32 * Math.min(1, (t - 2.5) / 6) } : p)),
  });
  assert.equal(mergeSimilarNeighbours(r, frames, { motion }).segments.length, 2);
});

for (const T of [3, 4]) {
  test(`返工 1 M2：整组小幅摆动（±0.15 人高）时 2、3 号用 ${T} 秒慢慢换位 → 没有代表时刻落在换位里`, () => {
    const frames: NativePoseFrameDetection[] = [];
    for (let k = 0; k <= 200; k += 1) {
      const t = k / 10;
      const sx = 0.15 * H * Math.sin((2 * Math.PI * t) / 1.6);
      const swap = Math.min(1, Math.max(0, (t - 8) / T));
      const xOf = (id: number, slot: number) => {
        if (id === 2) return BASE_X[1] + swap * (BASE_X[2] - BASE_X[1]);
        if (id === 3) return BASE_X[2] + swap * (BASE_X[1] - BASE_X[2]);
        return BASE_X[slot];
      };
      frames.push(makePoseFrame(t, [1, 2, 3, 4, 5].map((id, slot) => ({
        // 两人在同一排里直接对着走过去（不绕前后），审查探针的设定。
        id, x: xOf(id, slot) + sx + jitter(id, k), y: BASE_Y,
      }))));
    }
    const result = run(frames);
    for (const seg of result.segments) {
      assert.ok(seg.representativeTime < 8 - 1e-6 || seg.representativeTime > 8 + T + 1e-6,
        `代表时刻 ${seg.representativeTime}（段 ${seg.startTime}–${seg.endTime}）落在 8–${8 + T} 秒的换位里`);
    }
  });
}

// ── 返工 2（审查第 2 轮 N1：5–8 秒的慢换位）──

/** yieldPx：换位期间 2 号往前（画面 y 增大）让半步的像素数（审查第 3 轮 R1：两人不能穿过对方走，一前一后让开；40 px ≈ 0.1 人高）。 */
function slowSwapFrames(amp: number, period: number, T: number, jitterOn: boolean, yieldPx = 0): NativePoseFrameDetection[] {
  const frames: NativePoseFrameDetection[] = [];
  const end = 8 + T + 10;
  for (let k = 0; k <= end * 10; k += 1) {
    const t = k / 10;
    const sx = amp * H * Math.sin((2 * Math.PI * t) / period);
    const swap = Math.min(1, Math.max(0, (t - 8) / T));
    const xOf = (id: number, slot: number) => {
      if (id === 2) return BASE_X[1] + swap * (BASE_X[2] - BASE_X[1]);
      if (id === 3) return BASE_X[2] + swap * (BASE_X[1] - BASE_X[2]);
      return BASE_X[slot];
    };
    frames.push(makePoseFrame(t, [1, 2, 3, 4, 5].map((id, slot) => ({
      id, x: xOf(id, slot) + sx + (jitterOn ? jitter(id, k) : 0), y: BASE_Y + (id === 2 && swap > 0 && swap < 1 ? yieldPx : 0),
    }))));
  }
  return frames;
}

function assertNoSwayInSwap(frames: NativePoseFrameDetection[], T: number, label: string, checkFrames = true): void {
  const motion = frameMotionOf(frames, 5);
  // 换位过程中段（两头各留 1 秒）不能被排法站定通道补成站定。
  const inside = frames.filter((frame) => frame.timestamp > 9 && frame.timestamp < 8 + T - 1 && motion.get(frame.timestamp)?.sway);
  if (checkFrames) {
    assert.equal(inside.length, 0, `${label}：排法站定通道把换位中的 ${inside[0]?.timestamp}–${inside[inside.length - 1]?.timestamp} 秒补成了站定`);
  }
  const result = run(frames);
  for (const seg of result.segments) {
    const sway = motion.get(seg.representativeTime)?.sway === true;
    assert.ok(!sway || seg.representativeTime <= 8 || seg.representativeTime >= 8 + T,
      `${label}：排法站定段代表时刻 ${seg.representativeTime}（${seg.startTime}–${seg.endTime}）落在 8–${8 + T} 秒的换位里`);
  }
}

for (const [amp, period, T] of [[0.2, 2.4, 8], [0.2, 2.4, 6], [0.15, 1.6, 5]] as const) {
  test(`返工 2 N1：摆幅 ${amp}、周期 ${period} 秒时 2、3 号用 ${T} 秒慢慢换位 → 排法站定通道不补换位、代表时刻不落在换位里`, () => {
    assertNoSwayInSwap(slowSwapFrames(amp, period, T, true), T, `摆幅 ${amp} 周期 ${period} 换位 ${T} 秒`);
  });
}

// 返工 3（审查第 3 轮 R1）：换位时 2 号往前让半步（y + 40 px ≈ 0.1 人高）。审查表里的三个场景。
for (const [amp, period, T] of [[0.2, 2.4, 8], [0.2, 2.4, 6], [0.15, 1.6, 5]] as const) {
  test(`返工 3 R1：摆幅 ${amp}、周期 ${period} 秒、换位 ${T} 秒且 2 号让半步 → 排法站定通道不补换位、代表时刻不落在换位里`, () => {
    assertNoSwayInSwap(slowSwapFrames(amp, period, T, true, 40), T, `让半步 摆幅 ${amp} 周期 ${period} 换位 ${T} 秒`);
  });
}

test("返工 3 R1：慢换位扫参 × 让半步 0 / 20 / 40 px（往前）和 40 px（往后）→ 排法站定段代表时刻都不落在换位里", () => {
  for (const yieldPx of [0, 20, 40, -40]) {
    for (const amp of [0.1, 0.15, 0.2, 0.25]) {
      for (const period of [1.6, 2.4]) {
        for (const T of [3, 4, 5, 6, 8]) {
          // 让半步 ±40 px 时，摆幅 0.2 / 周期 2.4 / 换位 5 秒那例站定段的段尾还会伸进换位开头 1.2 秒（审查第 3 轮 B1，代表时刻不受影响），
          // 所以 ±40 px 只断言代表时刻；0 / 20 px 两样都断言。
          assertNoSwayInSwap(slowSwapFrames(amp, period, T, true, yieldPx), T,
            `让半步 ${yieldPx} px 摆幅 ${amp} 周期 ${period} 换位 ${T} 秒`, Math.abs(yieldPx) < 40);
        }
      }
    }
  }
});

test("返工 2 N1：慢换位扫参（摆幅 0.1–0.25 × 周期 1.6 / 2.4 × 换位 3–8 秒，带抖动）→ 排法站定通道都不补换位", () => {
  for (const amp of [0.1, 0.15, 0.2, 0.25]) {
    for (const period of [1.6, 2.4]) {
      for (const T of [3, 4, 5, 6, 8]) {
        assertNoSwayInSwap(slowSwapFrames(amp, period, T, true), T, `摆幅 ${amp} 周期 ${period} 换位 ${T} 秒`);
      }
    }
  }
});
