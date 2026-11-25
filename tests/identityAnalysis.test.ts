import assert from "node:assert/strict";
import test from "node:test";

import { HIST_BINS, HIST_REGIONS, type IdentityLabel } from "../src/cv/identity";
import { buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { buildIdentityPoseFrames } from "../src/cv/identityFrames";
import { deriveIdentityHints, deriveIdentityPrecheckTier, isShortVideo } from "../src/cv/precheckVerdict";
import { rebuildWithSwap, swapDancersFrom, swapInFormation, identityDoubts } from "../src/cv/runCorrections";
import {
  createMockVideoDetection,
  decodeBase64,
  normalizeVideoDetectionResponse,
  toIdentityFrames,
  type VideoDetectionResult,
} from "../src/native/videoDetection";
import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";

const WIDTH = 1000;
const HEIGHT = 500;

/** 两个人各站一边、10 Hz、duration 秒；labelsFor 决定每帧谁有编号。 */
function twoPeople(duration: number): VideoDetectionResult {
  const frames = [];
  for (let step = 0; step < duration * 10; step += 1) {
    frames.push({
      timestamp: step / 10,
      detections: [200, 800].map((x) => ({
        bbox: { x1: x - 40, y1: 100, x2: x + 40, y2: 400 }, score: 0.9, footPoint: { x, y: 400 }, hist: null, valid: null,
      })),
    });
  }
  return {
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10,
    durationSeconds: duration, imageSize: { width: WIDTH, height: HEIGHT }, frames,
  };
}

function labelsWhere(detection: VideoDetectionResult, keep: (pos: number, dancer: number) => boolean): IdentityLabel[] {
  const labels: IdentityLabel[] = [];
  detection.frames.forEach((_frame, pos) => {
    for (const dancer of [1, 2]) {
      if (keep(pos, dancer)) labels.push({ pos, det: dancer - 1, dancer, source: "appearance" });
    }
  });
  return labels;
}

test("every sampled frame carries the labelled dancers with their own boxes", () => {
  const detection = twoPeople(4);
  const frames = buildIdentityPoseFrames(detection, labelsWhere(detection, () => true), 2, 1);
  assert.deepEqual(frames.map((frame) => frame.timestamp), [0, 1, 2, 3]);
  for (const frame of frames) {
    assert.equal(frame.needsReview, false);
    assert.deepEqual(frame.persons.map((person) => person.targetDancerId), [1, 2]);
    assert.equal(frame.persons[0].footPoint.x, 200);
    assert.equal(frame.persons[1].footPoint.x, 800);
    assert.equal(frame.detectionCandidates?.length, 2);
  }
});

test("a dancer missing on the sampled frame is taken from a frame within 0.25 s, never further", () => {
  const detection = twoPeople(4);
  // 2 号在 1.0 s 那一帧没有编号（1.1 s 有）；在 2.0 s 前后 0.5 s 都没有。
  const labels = labelsWhere(detection, (pos, dancer) => dancer === 1 || (pos !== 10 && (pos < 15 || pos > 25)));
  const frames = buildIdentityPoseFrames(detection, labels, 2, 1);
  assert.deepEqual(frames[1].persons.map((person) => person.targetDancerId), [1, 2]);
  assert.equal(frames[1].needsReview, false);
  assert.deepEqual(frames[2].persons.map((person) => person.targetDancerId), [1]);
  assert.equal(frames[2].needsReview, true, "留空的画面必须标成需复核，不能拿别的框补位");
});

test("the same number on two boxes in one frame is not guessed", () => {
  const detection = twoPeople(1);
  const frames = buildIdentityPoseFrames(detection, [
    { pos: 0, det: 0, dancer: 1, source: "hard" }, { pos: 0, det: 1, dancer: 1, source: "appearance" },
  ], 2, 1);
  assert.deepEqual(frames[0].persons, []);
});

test("precheck tiers follow the calibrated rule", () => {
  assert.equal(isShortVideo(19.9), true);
  assert.equal(isShortVideo(20), false);
  assert.deepEqual(deriveIdentityHints(5, { C: 0.04, U: 0.04, X: 0.02 }), []);
  assert.deepEqual(deriveIdentityHints(4, { C: 0.2, U: 0.01, X: 0.75 }), ["occlusion", "extraPeople"]);
  assert.deepEqual(deriveIdentityHints(5, { C: 0.05, U: 0.17, X: 0 }), ["occlusion"]);
  const base = { C: 0.04, U: 0.04, X: 0.02, comparablePairs: 12 };
  assert.equal(deriveIdentityPrecheckTier(5, { ...base, S: 0.38 }).tier, "good");
  assert.equal(deriveIdentityPrecheckTier(5, { ...base, S: 0.2 }).tier, "good");
  assert.deepEqual(deriveIdentityPrecheckTier(6, { ...base, S: -0.17 }), { tier: "poor", reason: "服装相近" });
  assert.equal(deriveIdentityPrecheckTier(5, { ...base, S: null }).tier, "fair");
  assert.equal(deriveIdentityPrecheckTier(5, { ...base, S: 0.9, comparablePairs: 3 }).tier, "fair", "少于 4 对时 S 不算数");
  assert.equal(deriveIdentityPrecheckTier(5, { ...base, C: 0.2, S: null }).tier, "poor");
});

test("swapping from a time relabels only later frames, and moves a lone dancer onto the free number", () => {
  const detection = twoPeople(4);
  const frames = buildIdentityPoseFrames(detection, labelsWhere(detection, (pos, dancer) => dancer === 1 || pos < 25), 2, 1);
  const swapped = swapDancersFrom(frames, 2, 1, 2);
  assert.deepEqual(swapped[1].persons.map((p) => [p.targetDancerId, p.footPoint.x]), [[1, 200], [2, 800]]);
  assert.deepEqual(swapped[2].persons.map((p) => [p.targetDancerId, p.footPoint.x]), [[2, 200], [1, 800]]);
  assert.deepEqual(swapped[3].persons.map((p) => [p.targetDancerId, p.footPoint.x]), [[2, 200]]);
  assert.equal(frames[2].persons[0].targetDancerId, 1, "原帧不被改写");
  assert.equal(swapDancersFrom(frames, 2, 1, 1), frames);
});

function anchoredRun(detection: VideoDetectionResult, labels: IdentityLabel[]) {
  return buildAnchoredAnalysisRun({ sampleFps: 1,
    detection, inputUri: "file:///var/mobile/dance.mov", expectedPeople: 2, labels,
    anchorTimes: [0], usableClicks: [2], consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }], calibration: null,
  });
}

test("identity labels become a preview with formations, coverage and a run record", () => {
  const detection = twoPeople(6);
  const run = anchoredRun(detection, labelsWhere(detection, () => true));
  assert.equal(run.applicationStatus, "preview");
  assert.equal(run.formations.length, 1);
  assert.deepEqual(run.targetCoverage, { totalFrameCount: 6, usableFrameCount: 6 });
  assert.equal(run.identity?.method, "anchored-offline-colour-v1");
  assert.deepEqual(run.identity?.labelsBySource, { appearance: 120 });
  assert.deepEqual(run.formations[0].dancers.map((dancer) => dancer.id), [1, 2]);
  assert.ok(run.formations[0].dancers[0].x < run.formations[0].dancers[1].x);
});

test("a labelled detection scoring between 0.3 and 0.5 still counts (frozen design min score)", () => {
  const detection = twoPeople(6);
  for (const frame of detection.frames) frame.detections[1].score = 0.4;
  const run = anchoredRun(detection, labelsWhere(detection, () => true));
  assert.equal(run.targetCoverage?.usableFrameCount, 6);
  assert.equal(run.formations.length, 1);
});

test("swap correction rebuilds the preview, records the correction and survives save and reopen", () => {
  const detection = twoPeople(6);
  const run = anchoredRun(detection, labelsWhere(detection, () => true));
  const corrected = rebuildWithSwap(run, null, 0, 1, 2);
  assert.notEqual(corrected, run);
  assert.deepEqual(corrected.identity?.corrections, [{ time: 0, a: 1, b: 2 }]);
  assert.ok(corrected.formations[0].dancers[0].x > corrected.formations[0].dancers[1].x, "1 号现在是右边的人");
  assert.equal(rebuildWithSwap(run, null, 0, 1, 9), run, "编号越界时不改");
  assert.equal(rebuildWithSwap({ ...run, identity: undefined }, null, 0, 1, 2).identity, undefined);

  const state = {
    choreography: { title: "t", bpm: 120, timeSignature: "4/4", dancers: [], beatMarkers: [],
      waveform: [], formations: [], formationMarkers: [] },
    confirmedIds: [], correctionPointsMap: {}, correctedPathsMap: {}, videoInfo: null, calibration: null,
    autoAnalysis: null, analysisPreview: corrected, reviewSource: "preview", formationTransitions: [],
  } as never;
  const editor = { beat: 0, segment: "Video", selectedId: 1, editMode: "Select", pathStrength: 50,
    visible: true, solo: false, currentTime: 0, playbackSpeed: 1 } as never;
  const reopened = importProjectJSON(exportProjectJSON(state, editor));
  assert.ok(reopened?.analysisPreview);
  assert.equal(reopened.analysisPreview.engine, "coreml", "Core ML 的结果重开后仍是 Core ML");
  assert.deepEqual(reopened.analysisPreview.identity?.corrections, [{ time: 0, a: 1, b: 2 }]);
  assert.deepEqual(reopened.analysisPreview.frames[0].persons.map((p) => p.targetDancerId).sort(), [1, 2]);
});

test("native detection payload decodes boxes and uint16 descriptors", () => {
  const width = HIST_REGIONS + HIST_REGIONS * HIST_BINS;
  const words = new Uint16Array(width * 2);
  words.set([1, 0, 1], 0);
  words[HIST_REGIONS + 5] = 65535;
  words[HIST_REGIONS + 2 * HIST_BINS + 7] = 32768;
  words.set([1, 1, 1], width);
  words[width + HIST_REGIONS + HIST_BINS + 1] = 13107;
  const bytes = new Uint8Array(words.buffer);
  const base64 = Buffer.from(bytes).toString("base64");
  assert.deepEqual(Array.from(decodeBase64(base64)), Array.from(bytes));
  assert.deepEqual(Array.from(decodeBase64("QUJD")), [65, 66, 67]);
  assert.deepEqual(Array.from(decodeBase64("QUI=")), [65, 66]);

  const result = normalizeVideoDetectionResponse({
    engine: "coreml", model: "pose-960-coreml", detectionFps: 10, durationSeconds: 0.2,
    imageSize: { width: 1920, height: 1080 }, descriptors: base64, descriptorRowWidth: width,
    frames: [
      { t: 0.1, d: [[10, 20, 110, 320, 0.9, 60, 318, 1], [300, 20, 380, 300, 0.35, 340, 300, -1]] },
      { t: 0, d: [[10, 20, 110, 320, 0.8, 60, 318, 0], [5, 5, 5, 9, 0.9, 5, 9, -1], ["bad"]] },
      { t: -1, d: [] },
    ],
  }, "coreml");
  assert.deepEqual(result.frames.map((frame) => frame.timestamp), [0, 0.1], "按时间排序，丢掉非法时间戳");
  assert.equal(result.frames[0].detections.length, 1, "零面积框与坏行被丢掉");
  const first = result.frames[0].detections[0];
  assert.deepEqual(first.valid, [true, false, true]);
  assert.equal(first.hist?.length, HIST_REGIONS * HIST_BINS);
  assert.equal(first.hist?.[5], 1);
  assert.ok(Math.abs((first.hist?.[2 * HIST_BINS + 7] ?? 0) - 32768 / 65535) < 1e-6);
  const second = result.frames[1].detections;
  assert.deepEqual(second[0].valid, [true, true, true]);
  assert.ok(Math.abs((second[0].hist?.[HIST_BINS + 1] ?? 0) - 0.2) < 1e-4);
  assert.equal(second[1].hist, null);
  const identityFrames = toIdentityFrames(result);
  assert.deepEqual(identityFrames[1].detections[1].bbox, [300, 20, 380, 300]);
  assert.equal(identityFrames[1].pts, 0.1);
});

test("mock detection is marked as mock and feeds the identity input shape", () => {
  const mock = createMockVideoDetection("coreml", 4, 30);
  assert.equal(mock.source, "mock");
  assert.equal(mock.frames.length, 300);
  assert.equal(toIdentityFrames(mock)[0].detections.length, 4);
});

// ── 2026-11-11 真机反馈：点名时刻选到纵队、缺一人整段不出队形、出界、16 个上限 ──────────

import { pickNextAnchorTime } from "../src/cv/anchorChoice";
import { prepareIdentityVideo, selectAnchorTimes } from "../src/cv/identity";

/** 两位主舞 + 两位伴舞，45 秒；20 秒前后主舞排成纵队，只有 1 号有框。 */
function columnVideo() {
  const frames = [];
  for (let step = 0; step <= 450; step += 1) {
    const pts = step / 10;
    const column = pts >= 18 && pts <= 22;
    const xs = column ? [300, 900, 1100] : [300, 500, 900, 1100];
    frames.push({
      frameIndex: step, pts,
      detections: xs.map((x) => ({ bbox: [x - 40, 200, x + 40, 500] as [number, number, number, number], score: 0.9, hist: null, valid: null })),
    });
  }
  return prepareIdentityVideo(frames, { width: 1280, height: 720 }, { hz: 10 });
}

test("with the dancers known, a moment where one of them has no box is not offered for naming", () => {
  const video = columnVideo();
  assert.deepEqual(selectAnchorTimes(video, 2), [0, 20, 40], "the frozen box-count rule does pick the column at 20 s");
  assert.equal(pickNextAnchorTime(video, 2, [], [], null), 20, "before anyone is named there is nothing better to go on");
  // 主舞是下标 0（1 号）与 1（2 号）；纵队期间只有 1 号有编号。
  const labels: IdentityLabel[] = [];
  for (let pos = 0; pos <= 450; pos += 1) {
    labels.push({ pos, det: 0, dancer: 1, source: "appearance" });
    if (pos < 180 || pos > 220) labels.push({ pos, det: 1, dancer: 2, source: "appearance" });
  }
  assert.equal(pickNextAnchorTime(video, 2, [], [], labels), 0);
  assert.equal(pickNextAnchorTime(video, 2, [0], [], labels), 25, "20 s is skipped; the next moment is ≥ 20 s from the first");
  assert.equal(pickNextAnchorTime(video, 2, [0], [25], labels), 30, "a rejected moment is not offered again");
  assert.equal(pickNextAnchorTime(video, 2, [0, 25], [], labels), 45);
  assert.equal(pickNextAnchorTime(video, 2, [0, 25, 45], [], labels), null);
});

test("one dancer without a number is held at the last known place instead of dropping the formation", () => {
  const detection = twoPeople(12);
  const three = { ...detection, frames: detection.frames.map((frame) => ({ ...frame, detections: [...frame.detections,
    { bbox: { x1: 460, y1: 100, x2: 540, y2: 400 }, score: 0.9, footPoint: { x: 500, y: 400 }, hist: null, valid: null }] })) };
  // 3 号没有编号的那几秒，她的框也不清楚（分数 0.4）：框数和人数对不上，不走排除法补号。
  three.frames.forEach((frame, pos) => { if (pos >= 40 && pos < 90) frame.detections[2] = { ...frame.detections[2], score: 0.4 }; });
  const all: IdentityLabel[] = [];
  three.frames.forEach((_f, pos) => {
    for (const dancer of [1, 2, 3]) {
      // 3 号在 4.0–8.9 秒没有编号；4 秒那个抽样画面能从 3.9 秒借到，所以靠记忆顶上的是 5、6、7、8 秒。
      if (dancer === 3 && pos >= 40 && pos < 90) continue;
      all.push({ pos, det: dancer - 1, dancer, source: "appearance" });
    }
  });
  const run = buildAnchoredAnalysisRun({ sampleFps: 1,
    detection: three, inputUri: "file:///a.mov", expectedPeople: 3, labels: all, anchorTimes: [0], usableClicks: [3],
    consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }, { x: 0.5, y: 0.5 }], calibration: null,
  });
  assert.deepEqual(run.targetCoverage, { totalFrameCount: 12, usableFrameCount: 12, heldFrameCount: 4, completeFrameCount: 8 });
  assert.equal(run.formations.length, 1, "the layout never changed, so it stays one formation across the gap");
  assert.equal(run.formations[0].needsReview, true, "a formation that leans on a held position asks to be checked");
  const held = run.segments[0];
  assert.deepEqual(held.sourceFrameTimestamps, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);

  // 三个人里缺两个：不靠记忆拼队形。
  const two = all.filter((label) => !(label.dancer === 2 && label.pos >= 40 && label.pos < 90));
  const sparse = buildAnchoredAnalysisRun({ sampleFps: 1,
    detection: three, inputUri: "file:///a.mov", expectedPeople: 3, labels: two, anchorTimes: [0], usableClicks: [3],
    consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }, { x: 0.5, y: 0.5 }], calibration: null,
  });
  assert.equal(sparse.targetCoverage?.usableFrameCount, 8, "5–8 秒缺两个人，这 4 帧不用");
  // 从没出现过的人没有"上一次的位置"可用。
  const late = all.filter((label) => !(label.dancer === 3 && label.pos < 30));
  const lateDetection = { ...three, frames: three.frames.map((frame, pos) => pos < 30
    ? { ...frame, detections: frame.detections.map((item, index) => index === 2 ? { ...item, score: 0.4 } : item) } : frame) };
  const lateRun = buildAnchoredAnalysisRun({ sampleFps: 1,
    detection: lateDetection, inputUri: "file:///a.mov", expectedPeople: 3, labels: late, anchorTimes: [0], usableClicks: [3],
    consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }, { x: 0.5, y: 0.5 }], calibration: null,
  });
  assert.equal(lateRun.targetCoverage?.firstRejectedTime, 0);
  assert.equal(lateRun.targetCoverage?.usableFrameCount, 9, "0–2 秒没有可用的位置（3 帧不用），5–8 秒用之前的位置顶上");
});

test("positions beyond the calibrated stage are pulled back to its edge and flagged", () => {
  const detection = twoPeople(4);
  const run = buildAnchoredAnalysisRun({ sampleFps: 1,
    detection, inputUri: "file:///a.mov", expectedPeople: 2, labels: labelsWhere(detection, () => true),
    anchorTimes: [0], usableClicks: [2], consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: [{ x: 0.2, y: 0.5 }, { x: 0.8, y: 0.5 }],
    // 舞台后沿标在 y = 450，脚在 y = 400：人站在后沿之外。
    calibration: { calibrated: true, corners: [{ x: 100, y: 450 }, { x: 900, y: 450 }, { x: 900, y: 500 }, { x: 100, y: 500 }],
      targetRect: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], sourceSize: { width: WIDTH, height: HEIGHT } } as never,
  });
  for (const dancer of run.formations[0].dancers) {
    assert.equal(dancer.y, 0);
    assert.ok(dancer.x >= 0 && dancer.x <= 100);
    assert.equal(dancer.depthUncertain, true);
  }
});

test("a long piece keeps its later formations instead of stopping at sixteen", () => {
  const frames = [];
  for (let step = 0; step < 800; step += 1) {
    // 每 4 秒换一次站位（两人左右互换远近）。
    const flip = Math.floor(step / 40) % 2 === 0;
    frames.push({ timestamp: step / 10, detections: [flip ? 200 : 400, flip ? 800 : 600].map((x) => ({
      bbox: { x1: x - 40, y1: 100, x2: x + 40, y2: 400 }, score: 0.9, footPoint: { x, y: 400 }, hist: null, valid: null })) });
  }
  const detection: VideoDetectionResult = { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml",
    detectionFps: 10, durationSeconds: 80, imageSize: { width: WIDTH, height: HEIGHT }, frames };
  const run = anchoredRun(detection, labelsWhere(detection, () => true));
  assert.equal(run.formations.length, 20);
  assert.ok(run.formations[19].videoTime > 75);
});

test("formations from the identity stage are snapped to a named regular shape", () => {
  // 五个人站成有点歪的一排。
  const xs = [150, 320, 500, 690, 850];
  const feet = [400, 412, 396, 408, 402];
  const frames = [];
  for (let step = 0; step < 60; step += 1) {
    frames.push({ timestamp: step / 10, detections: xs.map((x, i) => ({
      bbox: { x1: x - 40, y1: feet[i] - 300, x2: x + 40, y2: feet[i] }, score: 0.9, footPoint: { x, y: feet[i] }, hist: null, valid: null })) });
  }
  const detection: VideoDetectionResult = { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml",
    detectionFps: 10, durationSeconds: 6, imageSize: { width: WIDTH, height: HEIGHT }, frames };
  const labels: IdentityLabel[] = [];
  frames.forEach((_f, pos) => xs.forEach((_x, i) => labels.push({ pos, det: i, dancer: i + 1, source: "appearance" })));
  const run = buildAnchoredAnalysisRun({ sampleFps: 1,
    detection, inputUri: "file:///a.mov", expectedPeople: 5, labels, anchorTimes: [0], usableClicks: [5], consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: xs.map((x) => ({ x: x / WIDTH, y: 0.5 })), calibration: null,
  });
  const formation = run.formations[0];
  assert.equal(formation.shape, "row");
  assert.equal(formation.name, "队形 1 · 一排");
  assert.equal(new Set(formation.dancers.map((dancer) => dancer.y)).size, 1, "everyone is on the same line");
  const gaps = formation.dancers.slice(1).map((dancer, i) => Math.round((dancer.x - formation.dancers[i].x) * 100) / 100);
  // 2026-11-22：位置改由地面透视换算后间距不再是整数，四舍五入到 0.01 会差一个末位。
  assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 0.011, "and evenly spaced");
  assert.deepEqual(run.segments[0].dancers, formation.dancers, "the segment carries the same snapped positions");
  assert.equal(rebuildWithSwap(run, null, 0, 1, 2).formations[0].shape, "row");
});

// ── 2026-11-12 真机反馈：队形取在换位过程中、代表画面不稳、前后分排受校准影响 ──────────

import { frameMotionOf, relativeDepths } from "../src/cv/holdSegmentation";

/** 5 个人、每秒一帧；layout(t) 给出每个人脚的像素位置 [x, 框底 y]，人高 400。 */
function scene(seconds: number, layout: (t: number) => Array<[number, number]>, wobble: (t: number, i: number) => number = () => 0): VideoDetectionResult {
  const frames = [];
  for (let step = 0; step < seconds * 10; step += 1) {
    const t = step / 10;
    frames.push({ timestamp: t, detections: layout(t).map(([x, bottom], i) => {
      const grow = wobble(t, i);
      return { bbox: { x1: x - 60 - grow, y1: bottom - 400 - grow, x2: x + 60 + grow, y2: bottom }, score: 0.9, footPoint: { x, y: bottom - 12 }, hist: null, valid: null };
    }) });
  }
  return { source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml", detectionFps: 10,
    durationSeconds: seconds, imageSize: { width: 1920, height: 1080 }, frames };
}
const everyone = (detection: VideoDetectionResult): IdentityLabel[] => detection.frames.flatMap((frame, pos) =>
  frame.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })));
const fiveRun = (detection: VideoDetectionResult) => buildAnchoredAnalysisRun({ sampleFps: 1,
  detection, inputUri: "file:///a.mov", expectedPeople: 5, labels: everyone(detection), anchorTimes: [0], usableClicks: [5],
  consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
  targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })), calibration: null,
});
const XS = [400, 700, 1000, 1300, 1600];
const lerp = (a: number, b: number, k: number) => a + (b - a) * Math.max(0, Math.min(1, k));

test("frames in the middle of a move belong to no formation; each formation is taken while standing", () => {
  // 0–6 秒一排；6–10 秒走位（每人横移一个多身位）；10–16 秒 2-1-2（前 1、5，中 3，后 2、4；每排只差 20 像素）。
  const rowY = [860, 860, 860, 860, 860];
  const xY = [880, 840, 860, 840, 880];
  const detection = scene(16, (t) => XS.map((x, i) => [lerp(x, x + (i % 2 ? -500 : 500), (t - 6) / 4), lerp(rowY[i], xY[i], (t - 6) / 4)]));
  const run = fiveRun(detection);
  assert.deepEqual(run.segments.map((segment) => [segment.startTime, segment.endTime]), [[0, 6], [10, 15]],
    "the four seconds of walking produce no formation");
  assert.deepEqual(run.formations.map((formation) => formation.name), ["队形 1 · 一排", "队形 2 · 2-1-2"]);
  assert.deepEqual(run.formations[1].shapeRows, [2, 1, 2]);
  assert.deepEqual(run.formationTransitions.map((item) => [item.startTime, item.endTime]), [[6, 10]],
    "the move between them is the transition");
});

test("two formations that differ only by who stands in front are not merged, even with a 1-second switch", () => {
  // 0–6 秒 1、5 在前；6–7 秒互换前后（脚下只挪 40 像素）；7–13 秒 3、4 在前。
  const a = [880, 840, 840, 840, 880];
  const b = [840, 840, 880, 880, 840];
  const detection = scene(13, (t) => XS.map((x, i) => [x, lerp(a[i], b[i], t - 6)]));
  const run = fiveRun(detection);
  assert.deepEqual(run.formations.map((formation) => formation.shapeRows), [[2, 3], [2, 3]]);
  const front = (index: number) => [...run.formations[index].dancers].sort((p, q) => q.y - p.y).slice(0, 2).map((d) => d.id).sort();
  assert.deepEqual(front(0), [1, 5]);
  assert.deepEqual(front(1), [3, 4]);
});

test("the picture for a formation is its stillest moment, not its midpoint", () => {
  // 0–9 秒站位不变，但 3–7 秒在原地做动作（人框忽大忽小）；只有开头和结尾是站稳的。
  const detection = scene(10, () => XS.map((x) => [x, 860]), (t, i) => t >= 2.5 && t <= 7.5 ? ((Math.round(t) + i) % 2 ? 60 : -60) : 0);
  const run = fiveRun(detection);
  assert.equal(run.formations.length, 1);
  assert.deepEqual([run.segments[0].startTime, run.segments[0].endTime], [0, 9]);
  assert.ok(run.formations[0].videoTime <= 1 || run.formations[0].videoTime >= 9, `picked ${run.formations[0].videoTime}s`);
});

test("row splitting uses depth relative to body height, so it does not depend on stage calibration", () => {
  const detection = scene(6, () => XS.map((x, i) => [x, [880, 840, 860, 840, 880][i]]));
  for (const depthScale of [1, 3]) {
    // 同一段画面，校准的舞台纵深差 3 倍：结果应当相同。
    const run = buildAnchoredAnalysisRun({ sampleFps: 1,
      detection, inputUri: "file:///a.mov", expectedPeople: 5, labels: everyone(detection), anchorTimes: [0], usableClicks: [5],
      consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
      targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
      calibration: { calibrated: true, corners: [{ x: 0, y: 800 }, { x: 1920, y: 800 }, { x: 1920, y: 800 + 120 * depthScale }, { x: 0, y: 800 + 120 * depthScale }],
        targetRect: [{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }, { x: 0, y: 100 }], sourceSize: { width: 1920, height: 1080 } } as never,
    });
    assert.deepEqual(run.formations[0].shapeRows, [2, 1, 2], `depth scale ${depthScale}`);
  }
  const depths = relativeDepths(fiveRun(detection).frames, [0, 1, 2]);
  assert.ok((depths.get(1) ?? 0) > (depths.get(3) ?? 0) && (depths.get(3) ?? 0) > (depths.get(2) ?? 0));
  assert.equal(frameMotionOf([]).size, 0);
});

// ---- 2026-11-13：排除法补号、并段、覆盖数字 ----
import { GUESSED_IDENTITY_CONFIDENCE } from "../src/cv/identityFrames";

const rowScene = (seconds: number) => scene(seconds, () => XS.map((x) => [x, 860]));
const runWith = (detection: VideoDetectionResult, labels: IdentityLabel[]) => buildAnchoredAnalysisRun({ sampleFps: 1,
  detection, inputUri: "file:///a.mov", expectedPeople: 5, labels, anchorTimes: [0], usableClicks: [5],
  consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
  targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })), calibration: null,
});

test("five clear boxes with one number missing: the unnumbered box gets the missing number, flagged for review", () => {
  const detection = rowScene(6);
  // 2 号从第 2 秒起没有编号，但她的框一直在。
  const labels = everyone(detection).filter((label) => label.dancer !== 2 || detection.frames[label.pos].timestamp < 1.95);
  const run = runWith(detection, labels);
  assert.deepEqual(run.segments.map((segment) => [segment.startTime, segment.endTime]), [[0, 5]]);
  const two = run.frames[4].persons.find((person) => person.targetDancerId === 2)!;
  assert.equal(two.identityConfidence, GUESSED_IDENTITY_CONFIDENCE);
  assert.ok(Math.abs((two.bbox.x1 + two.bbox.x2) / 2 - XS[1]) < 1, "it is the box the real dancer 2 stands in");
  assert.ok(run.formations[0].dancers.every((dancer) => dancer.trackingState !== "lost"), "nobody is held at a stale place");
  assert.equal(run.formations[0].needsReview, true, "a number given by elimination must be checked by the user");
  assert.deepEqual([run.targetCoverage?.usableFrameCount, run.targetCoverage?.completeFrameCount], [6, 3],
    "only the frames where identity itself numbered everyone count as complete");
});

test("two numbers missing with two unnumbered boxes: both are filled and stay on the same people across frames", () => {
  const detection = rowScene(6);
  const run = runWith(detection, everyone(detection).filter((label) => label.dancer !== 2 && label.dancer !== 4));
  assert.equal(run.formations.length, 1);
  assert.equal(run.formations[0].needsReview, true);
  const centres = (dancer: number) => new Set(run.frames.map((frame) => {
    const person = frame.persons.find((item) => item.targetDancerId === dancer)!;
    return Math.round((person.bbox.x1 + person.bbox.x2) / 2);
  }));
  assert.equal(centres(2).size, 1);
  assert.equal(centres(4).size, 1);
  assert.equal(run.targetCoverage?.completeFrameCount, 0);
});

test("with an extra box in the picture nothing is filled by elimination", () => {
  const detection = scene(6, () => [...XS, 1800].map((x) => [x, 860]));
  const labels = everyone(detection).filter((label) => label.dancer <= 5 && label.dancer !== 2);
  const run = runWith(detection, labels);
  assert.ok(run.frames.every((frame) => !frame.persons.some((person) => person.targetDancerId === 2)));
});

test("one formation interrupted by a one-second wobble is one formation, not two", () => {
  // 0–13 秒同一排；第 6 秒那一帧所有人往旁边晃了大半个身位又回来。
  const detection = scene(14, (t) => XS.map((x, i) => [x + (Math.abs(t - 6) < 0.45 ? (i % 2 ? 260 : -260) : 0), 860]));
  const run = fiveRun(detection);
  assert.deepEqual(run.segments.map((segment) => [segment.startTime, segment.endTime]), [[0, 13]]);
});

// ---- 2026-11-13：对调后保留确认与删除；采用后删队形清干净；采用后还能不能对调 ----
import { canSwapAppliedAnalysis, withoutFormation } from "../src/cv/runCorrections";
import { choreographyReducer, initialChoreographyState, type ChoreographyState } from "../src/state/ChoreographyContext";

function twoFormationRun() {
  // 0–6 秒一排；6–10 秒走位；10–16 秒 2-1-2。2 号在前 3 秒没有编号（排除法补上），所以队形 1 待确认。
  const rowY = [860, 860, 860, 860, 860];
  const xY = [880, 840, 860, 840, 880];
  const detection = scene(16, (t) => XS.map((x, i) => [lerp(x, x + (i % 2 ? -500 : 500), (t - 6) / 4), lerp(rowY[i], xY[i], (t - 6) / 4)]));
  return runWith(detection, everyone(detection).filter((label) => label.dancer !== 2 || detection.frames[label.pos].timestamp >= 2.95));
}

test("a swap keeps what the user confirmed and deleted before the swap time", () => {
  const run = twoFormationRun();
  assert.deepEqual(run.formations.map((formation) => formation.needsReview), [true, false]);
  const confirmed = { ...run, formations: run.formations.map((formation, index) => index === 0 ? { ...formation, needsReview: false } : formation) };
  const swapped = rebuildWithSwap(confirmed, null, 12, 1, 5);
  assert.equal(swapped.formations.length, 2);
  assert.equal(swapped.formations[0].needsReview, false, "confirmed before the swap time: stays confirmed");
  assert.equal(swapped.identity?.corrections.length, 1);

  const deleted = withoutFormation(run, run.formations[0].formationId);
  assert.deepEqual(deleted.identity?.removedSpans, [{ start: 0, end: 6 }]);
  const afterSwap = rebuildWithSwap(deleted, null, 12, 1, 5);
  // 12 秒起 1、5 对调，第二个队形从 12 秒重新开始；被删的第一个队形（0–6 秒）不再回来。
  assert.deepEqual(afterSwap.segments.map((segment) => segment.startTime), [12], "the deleted formation does not come back");
  assert.equal(afterSwap.formations[0].name.startsWith("队形 1 · "), true);
  // 对调时刻之后被删的队形会重新生成（对调可能正好把它改对了）。
  const lateDelete = rebuildWithSwap(withoutFormation(run, run.formations[1].formationId), null, 1, 1, 5);
  assert.equal(lateDelete.formations.length, 2);
});

test("deleting an adopted formation also removes its marker and transitions, and renumbers the names", () => {
  const run = { ...twoFormationRun(), applicationStatus: "applied" as const };
  const base = initialChoreographyState;
  const adopted: ChoreographyState = {
    ...base,
    choreography: { ...base.choreography, formations: run.formations, formationMarkers: run.formationMarkers },
    autoAnalysis: run,
    formationTransitions: run.formationTransitions.map((transition) => ({ ...transition, needsReview: true })),
  };
  assert.equal(adopted.formationTransitions.length, 1);
  assert.equal(canSwapAppliedAnalysis(adopted), true);
  const next = choreographyReducer(adopted, { type: "DELETE_FORMATION", payload: run.formations[0].formationId });
  assert.deepEqual(next.choreography.formations.map((formation) => formation.name), ["队形 1 · 2-1-2"]);
  assert.equal(next.formationTransitions.length, 0, "no transition is left pointing at a formation that is gone");
  assert.equal(next.choreography.formationMarkers.length, 1);
  assert.equal(next.autoAnalysis?.formations.length, 1);
  assert.equal(choreographyReducer(next, { type: "UNDO_FORMATION_EDIT" }).formationTransitions.length, 1, "undo brings all of it back");

  const edited = { ...adopted, choreography: { ...adopted.choreography,
    formations: adopted.choreography.formations.map((formation, index) => index ? formation : { ...formation, isManuallyEdited: true }) } };
  assert.equal(canSwapAppliedAnalysis(edited), false, "after a manual edit a whole-run swap would overwrite it");
});

// ---- 2026-11-13：点歪了当场提示；覆盖数字怎么说；报错说中文 ----
import { describeClickProblems } from "../src/cv/anchorChoice";
import { describeIdentityCoverage } from "../src/cv/precheckVerdict";
import { describeAnalysisError } from "../src/utils/analysisErrorText";

test("a click that identity would throw away is reported at once, by the same rule", () => {
  const boxes = [{ x1: 0.1, y1: 0.2, x2: 0.3, y2: 0.8 }, { x1: 0.25, y1: 0.2, x2: 0.45, y2: 0.8 }, { x1: 0.6, y1: 0.2, x2: 0.8, y2: 0.8 }];
  const problems = describeClickProblems(boxes, [
    { x: 0.15, y: 0.5 },   // 1 号：只在第一个框里
    { x: 0.28, y: 0.5 },   // 2 号：在两个框的重叠处
    { x: 0.5, y: 0.5 },    // 3 号：不在任何框里
    { x: 0.7, y: 0.5 },    // 4 号：第三个框
    { x: 0.75, y: 0.6 },   // 5 号：也点在第三个框
    null, undefined,
  ]);
  assert.equal(problems[0], null);
  assert.match(problems[1]!, /重叠/);
  assert.match(problems[2]!, /没有点在人身上/);
  assert.match(problems[3]!, /和 5 号点在了同一个人身上/);
  assert.match(problems[4]!, /和 4 号点在了同一个人身上/);
  assert.deepEqual(problems.slice(5), [null, null]);
});

test("coverage is told as fully recognised / patched / blank, never counting patched frames as recognised", () => {
  const told = describeIdentityCoverage({ totalFrameCount: 167, usableFrameCount: 148, heldFrameCount: 20, completeFrameCount: 81 });
  assert.equal(told.headline, "81/167 个抽样画面里每个人都认出来了");
  assert.deepEqual([told.complete, told.patched, told.blank], [81, 67, 19]);
  assert.match(told.detail, /另有 67 个画面.*待确认；19 个画面没有把握，留空了/);
  // 旧结果没有 completeFrameCount：按 usable − held 估。
  assert.equal(describeIdentityCoverage({ totalFrameCount: 133, usableFrameCount: 110, heldFrameCount: 43 }).complete, 67);
  assert.equal(describeIdentityCoverage({ totalFrameCount: 10, usableFrameCount: 10, completeFrameCount: 10 }).detail, "");
});

test("native failures are told in Chinese with a next step; Chinese messages pass through", () => {
  assert.match(describeAnalysisError(new Error("The video could not be read for detection.")), /读不了这段视频/);
  assert.match(describeAnalysisError(new Error("Video decoding stopped before completion.")), /解码到一半停了/);
  assert.match(describeAnalysisError(new Error("pose-960.mlmodelc is missing from the ChoreoPose resource bundle. Add modules/...")), /缺少识别模型/);
  assert.equal(describeAnalysisError(new Error("整段视频里没有检测到人，无法识别队形。")), "整段视频里没有检测到人，无法识别队形。");
  const unknown = describeAnalysisError({ code: 7 });
  assert.match(unknown, /分析没有完成。请重试一次/);
  assert.doesNotMatch(unknown, /object Object/);
  assert.match(describeAnalysisError(new Error("weird native thing")), /技术信息：weird native thing/);
});

// ---- 2026-11-14：一直在走位的片段不会自动出队形；用户可以把任意一刻存成队形 ----
import { formationGaps } from "../src/cv/runCorrections";

test("a moment in the middle of a move can be saved as a formation from what was recognised there", () => {
  // 0–6 秒一排；6–10 秒走位；10–16 秒 2-1-2。
  const rowY = [860, 860, 860, 860, 860];
  const xY = [880, 840, 860, 840, 880];
  const detection = scene(16, (t) => XS.map((x, i) => [lerp(x, x + (i % 2 ? -500 : 500), (t - 6) / 4), lerp(rowY[i], xY[i], (t - 6) / 4)]));
  const run = fiveRun(detection);
  assert.equal(run.formations.length, 2);
  assert.deepEqual(formationGaps(run, 3), [{ start: 6, end: 10 }]);
  // 3 秒在第一个队形的站定段里：不新建，改成替换那个队形（见下面 2026-11-22 的测试）。
  const held = planMomentSave(run, run.formations, null, 3, 0.5);
  assert.ok("kind" in held && held.kind === "replace" && held.target === run.formations[0]);

  const plan = planMomentSave(run, run.formations, null, 8.2, 0.5);
  assert.ok("kind" in plan && plan.kind === "insert");
  if (!("kind" in plan) || plan.kind !== "insert") return;
  const added = withMomentInserted(run, plan);
  assert.deepEqual(added.run.formations.map((formation) => formation.videoTime), [run.formations[0].videoTime, 8, run.formations[1].videoTime]);
  assert.deepEqual(added.run.formations.map((formation) => formation.name.split(" · ")[0]), ["队形 1", "队形 2", "队形 3"]);
  const snap = added.run.formations[1];
  assert.equal(snap.dancers.length, 5);
  // 8 秒时每个人走了一半：1 号在起点右边 250 像素处，位置取的是这一刻的，不是前后队形的。
  const first = run.formations[0].dancers.find((dancer) => dancer.id === 1)!;
  const last = run.formations[1].dancers.find((dancer) => dancer.id === 1)!;
  const mid = snap.dancers.find((dancer) => dancer.id === 1)!;
  assert.ok(mid.x > Math.min(first.x, last.x) && mid.x < Math.max(first.x, last.x), `1 号在 ${mid.x}`);
  assert.equal(added.run.segments.length, 3);

  // 有人没编号的时刻存不了。
  const partial = { ...run, frames: run.frames.map((frame) => frame.timestamp === 8
    ? { ...frame, persons: frame.persons.filter((person) => person.targetDancerId !== 4) } : frame) };
  assert.deepEqual(planMomentSave(partial, partial.formations, null, 8, 0.5), { failure: "not-everyone-visible" });
});

// ---- 2026-11-14：原地跳动的队形、被挡住一两帧的队形、一路纵队 ----

test("dancers bouncing in place keep their formation: same left-to-right order and rows is one formation", () => {
  // 0–9 秒同一排。每秒整组左右晃四分之一个身位，每个人的框底上下跳 20 像素：位置差超过「站定」门槛，但谁在谁旁边没变。
  const detection = scene(10, (t) => XS.map((x, i) => [x + (Math.round(t) % 2 ? 50 : -50), 860 + ((Math.round(t) + i) % 2 ? 10 : -10)]));
  const run = fiveRun(detection);
  assert.deepEqual(run.segments.map((segment) => [segment.startTime, segment.endTime]), [[0, 9]]);
  assert.equal(run.formations[0].name, "队形 1 · 一排");
});

test("bouncing with people changing places is still no formation", () => {
  // 每秒都有相邻两个人互换左右：顺序一直在变，不出队形。
  const detection = scene(8, (t) => {
    const order = [0, 1, 2, 3, 4];
    for (let step = 0; step < Math.round(t); step += 1) { const k = step % 4; [order[k], order[k + 1]] = [order[k + 1], order[k]]; }
    return XS.map((_x, i) => [XS[order.indexOf(i)], 860]);
  });
  assert.equal(fiveRun(detection).formations.length, 0);
});

test("a frame where two people are hidden does not cut a formation in two", () => {
  // 0–7 秒同一排；第 3 秒有两个人没有框。
  const detection = rowScene(8);
  const labels = everyone(detection);
  detection.frames.forEach((frame) => { if (Math.abs(frame.timestamp - 3) < 0.45) frame.detections = frame.detections.slice(0, 3); });
  const run = runWith(detection, labels.filter((label) => label.det < detection.frames[label.pos].detections.length));
  assert.deepEqual(run.segments.map((segment) => [segment.startTime, segment.endTime]), [[0, 7]]);
});

test("everyone stacked behind one another for a moment is a single-file formation to confirm", () => {
  // 0–4 秒一排；第 6 秒所有人排成一路纵队，镜头里只看得见 3 个互相叠着的框；8–12 秒又散开成一排。
  const detection = scene(13, (t) => {
    const k = Math.abs(t - 6) < 0.6 ? 1 : Math.abs(t - 6) < 1.6 ? 0.5 : 0;
    return XS.map((x, i) => [lerp(x, 1000 + (i - 2) * 12, k), 860 - (k === 1 ? i * 6 : 0)] as [number, number]);
  });
  detection.frames.forEach((frame) => { if (Math.abs(frame.timestamp - 6) < 0.6) frame.detections = frame.detections.slice(0, 3); });
  const run = runWith(detection, everyone(detection).filter((label) => label.det < detection.frames[label.pos].detections.length));
  const column = run.formations.find((formation) => Math.abs((formation.videoTime ?? 0) - 6) < 0.5);
  assert.ok(column, `formations at ${run.formations.map((formation) => formation.videoTime).join(", ")}`);
  assert.equal(column.shape, "column");
  assert.equal(column.needsReview, true, "who stands where in the file cannot be seen, so the user confirms it");
  assert.equal(column.dancers.length, 5);
  const xs = column.dancers.map((dancer) => dancer.x);
  assert.ok(Math.max(...xs) - Math.min(...xs) < 1, "everyone is on one line front to back");
});

// ---- 2026-11-14：复核时的「几号是谁」对照 ----
import { buildDancerReference } from "../src/cv/dancerReference";

test("the who-is-who reference is the naming moment where most dancers carry a number, as normalised boxes", () => {
  const detection = rowScene(12);
  const run = buildAnchoredAnalysisRun({ sampleFps: 1,
    detection, inputUri: "file:///a.mov", expectedPeople: 5, labels: everyone(detection), anchorTimes: [2, 8], usableClicks: [3, 5],
    consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })), calibration: null,
  });
  // 第一次点名（2 秒）那一帧里 4 号、5 号没有编号；第二次点名（8 秒）五个人都有。
  const frames = run.frames.map((frame) => Math.abs(frame.timestamp - 2) < 0.01
    ? { ...frame, persons: frame.persons.filter((person) => (person.targetDancerId ?? 0) <= 3) } : frame);
  const reference = buildDancerReference({ ...run, frames });
  assert.ok(reference);
  assert.equal(reference.time, 8, "the fuller naming moment wins");
  assert.equal(reference.dancerBoxes.length, 5);
  const third = reference.dancerBoxes[2]!;
  assert.ok(Math.abs((third.x1 + third.x2) / 2 - XS[2] / 1920) < 1e-6, "dancer 3's box is where dancer 3 stands");
  assert.ok(third.y1 >= 0 && third.y2 <= 1 && third.y2 > third.y1);

  const early = buildDancerReference({ ...run, frames, identity: { ...run.identity!, anchorTimes: [2] } });
  assert.deepEqual(early?.dancerBoxes.map((box) => box !== null), [true, true, true, false, false],
    "a dancer not numbered at that moment has no picture");
  assert.equal(buildDancerReference({ ...run, identity: undefined }), null, "only identity runs have naming moments");
  assert.equal(buildDancerReference(null), null);
});

test("只改这个队形：只换这一个队形和它站定时段的逐帧编号，其余不动", () => {
  const detection = twoPeople(6);
  const run = anchoredRun(detection, labelsWhere(detection, () => true));
  const id = run.formations[0].formationId;
  const swapped = swapInFormation(run, id, 1, 2);
  assert.notEqual(swapped, run);
  assert.ok(swapped.formations[0].dancers[0].x > swapped.formations[0].dancers[1].x, "1 号现在是右边的人");
  const segment = run.segments[0];
  const inside = swapped.frames.filter((frame) => frame.timestamp >= segment.startTime && frame.timestamp <= segment.endTime);
  assert.ok(inside.length > 0);
  for (const frame of inside) {
    const one = frame.persons.find((person) => person.targetDancerId === 1);
    const two = frame.persons.find((person) => person.targetDancerId === 2);
    assert.ok(one && two && one.footPoint.x > two.footPoint.x);
  }
  assert.equal(swapInFormation(run, id, 1, 1), run);
  assert.equal(swapInFormation(run, "nope", 1, 2), run);
});

test("编号没把握的人：站定时段里多半帧没有直接编号（排除法补的或没看见）就标出来", () => {
  const detection = twoPeople(6);
  const run = anchoredRun(detection, labelsWhere(detection, () => true));
  assert.equal(identityDoubts(run).size, 0, "全程有编号时不打扰");
  const guessed = {
    ...run,
    frames: run.frames.map((frame) => ({ ...frame, persons: frame.persons.map((person) =>
      person.targetDancerId === 2 ? { ...person, identityConfidence: GUESSED_IDENTITY_CONFIDENCE } : person) })),
  };
  assert.deepEqual([...identityDoubts(guessed).values()], [[2]]);
  assert.equal(identityDoubts({ ...guessed, identity: undefined }).size, 0);
});

// ---- 2026-11-22：「存此刻」停在已有队形上时替换它，不再静默不存 ----
import { formationOwningMoment, planMomentSave, withFormationDancers, withMomentInserted } from "../src/cv/runCorrections";

function rowThenMoveThenTwoOneTwo() {
  // 0–6 秒一排；6–10 秒走位；10–16 秒 2-1-2（和上面「走位中的一刻」同一段）。
  const rowY = [860, 860, 860, 860, 860];
  const xY = [880, 840, 860, 840, 880];
  return fiveRun(scene(16, (t) => XS.map((x, i) => [lerp(x, x + (i % 2 ? -500 : 500), (t - 6) / 4), lerp(rowY[i], xY[i], (t - 6) / 4)])));
}

test("save-this-moment on a recognised formation replaces that formation with this moment's positions, keeping names and colours", () => {
  const run = rowThenMoveThenTwoOneTwo();
  const target = run.formations[0];
  // 用户改过名字、颜色，还手动加了一个 6 号：替换只换位置。
  const edited = { ...target, dancers: [
    ...target.dancers.map((dancer) => dancer.id === 2 ? { ...dancer, name: "小雨", color: "#EB5757", x: 5, y: 5 } : { ...dancer, x: 5, y: 5 }),
    { id: 6, name: "6", x: 90, y: 90 },
  ] };
  const plan = planMomentSave(run, [edited, run.formations[1]], null, 3, 0.5);
  assert.ok("kind" in plan && plan.kind === "replace", JSON.stringify(plan).slice(0, 120));
  if (!("kind" in plan) || plan.kind !== "replace") return;
  assert.equal(plan.target.formationId, target.formationId);
  const byId = new Map(plan.dancers.map((dancer) => [dancer.id, dancer]));
  assert.deepEqual([...byId.keys()].sort(), [1, 2, 3, 4, 5, 6]);
  for (const original of target.dancers) {
    // 位置取 3 秒这一刻识别到的（这段一直站着，所以和识别出来的队形一致），不是被改坏的 (5, 5)。
    assert.deepEqual([byId.get(original.id)!.x, byId.get(original.id)!.y], [original.x, original.y], `${original.id} 号`);
  }
  assert.equal(byId.get(2)!.name, "小雨");
  assert.equal(byId.get(2)!.color, "#EB5757");
  assert.deepEqual([byId.get(6)!.x, byId.get(6)!.y], [90, 90], "this moment does not know the hand-added dancer: leave them where they are");

  // 预览里替换：只动这一个队形，形状和自动名字跟着站位走。
  const replaced = withFormationDancers(run, target.formationId, plan.dancers);
  assert.equal(replaced.formations[1], run.formations[1]);
  assert.equal(replaced.formations[0].dancers, plan.dancers);
  assert.equal(withFormationDancers(run, "missing", plan.dancers), run);
});

test("save-this-moment at a hand-added formation's time (no recognised hold) replaces it instead of being silently dropped", () => {
  // 真机 2026-11-22：作品里有一个用「存此刻」加的「新队形 0:13」（作品里的队形没有站定段），视频停在 0:13 再点「存此刻」，
  // 新建会被 reducer 以「同一时刻已有队形」拒绝，界面上什么也不发生。
  const run = rowThenMoveThenTwoOneTwo();
  const manual = { formationId: "form-1", name: "新队形 0:08", videoTime: 8, dancers: [{ id: 1, name: "1", x: 1, y: 1 }], isAIGenerated: false, isManuallyEdited: true };
  const formations = [run.formations[0], manual, run.formations[1]];
  assert.equal(formationOwningMoment(formations, run.segments, 8.2, 0.5), manual);
  const plan = planMomentSave(run, formations, null, 8.2, 0.5);
  assert.ok("kind" in plan && plan.kind === "replace");
  if (!("kind" in plan) || plan.kind !== "replace") return;
  assert.equal(plan.target, manual);
  assert.equal(plan.dancers.length, 5);
});

test("save-this-moment in a gap still inserts a new formation; an unrecognised moment still refuses with a reason", () => {
  const run = rowThenMoveThenTwoOneTwo();
  const plan = planMomentSave(run, run.formations, null, 8.2, 0.5);
  assert.ok("kind" in plan && plan.kind === "insert");
  if (!("kind" in plan) || plan.kind !== "insert") return;
  const added = withMomentInserted(run, plan);
  assert.deepEqual(added.run.formations.map((formation) => formation.videoTime), [run.formations[0].videoTime, 8, run.formations[1].videoTime]);
  assert.equal(added.formationId, plan.formation.formationId);

  // 一个队形被删掉以后，它的站定段不再挡着：这一刻可以新建。
  const freed = planMomentSave(run, [run.formations[1]], null, 3, 0.5);
  assert.ok("kind" in freed && freed.kind === "insert");

  const partial = { ...run, frames: run.frames.map((frame) => frame.timestamp === 3
    ? { ...frame, persons: frame.persons.filter((person) => person.targetDancerId !== 4) } : frame) };
  assert.deepEqual(planMomentSave(partial, run.formations, null, 3, 0.5), { failure: "not-everyone-visible" });
  assert.deepEqual(planMomentSave({ ...run, identity: undefined }, run.formations, null, 3, 0.5), { failure: "not-identity" });
});
