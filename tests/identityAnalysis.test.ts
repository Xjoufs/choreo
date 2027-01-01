import assert from "node:assert/strict";
import test from "node:test";

import type { IdentityLabel } from "../src/cv/identity";
import { buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { buildIdentityPoseFrames, fillUnlabelledByElimination, toIdentityFrames } from "../src/cv/identityFrames";
import { deriveIdentityHints, deriveIdentityPrecheckTier, isShortVideo } from "../src/cv/precheckVerdict";
import { rebuildWithSwap, swapDancersFrom, swapInFormation, identityDoubts } from "../src/cv/runCorrections";
import {
  createMockVideoDetection,
  decodeBase64,
  normalizeVideoDetectionResponse,
} from "../src/native/videoDetection";
import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";
import { HIST_BINS, HIST_REGIONS, type VideoDetectionResult } from "../src/types/videoDetection";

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

test("否决的伴舞框不能由排除法或邻帧借号补回", () => {
  const detection = twoPeople(2);
  const labels = labelsWhere(detection, (pos, dancer) => dancer === 1 || pos === 0);
  const denied = detection.frames.slice(1).map((_, i) => ({ pos: i + 1, det: 1 }));
  const frames = buildIdentityPoseFrames(detection, labels, 2, 10, denied);
  const filled = fillUnlabelledByElimination(frames, 2, 10);
  assert.ok(filled.slice(1).every(f => f.persons.length === 1 && f.detectionCandidates?.length === 1));
  const control = fillUnlabelledByElimination(buildIdentityPoseFrames(detection, labels, 2, 10), 2, 10);
  assert.ok(control[control.length - 1].persons.some(p => p.targetDancerId === 2));
});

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
  assert.deepEqual(deriveIdentityPrecheckTier(6, { ...base, S: -0.17 }), { tier: "poor", reason: "similarClothes" });
  assert.equal(describePrecheckReason("similarClothes"), "服装相近");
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

function interruptedBox(mode: "shift" | "truncated" | "steady") {
  const detection = twoPeople(3);
  for (const {detections} of detection.frames) {
    for (const b of detections) {
      b.keypoints = [
        {name:"left_hip", x:b.footPoint.x-10, y:220, score:.95},
        {name:"right_hip", x:b.footPoint.x+10, y:220, score:.95},
      ];
    }
  }
  const boxes = detection.frames[15].detections;
  const x = mode === "shift" ? 480 : 200, y = mode === "truncated" ? 255 : 400;
  boxes.push({ ...boxes[0], score:.36, bbox:{x1:x-40,x2:x+40,y1:100,y2:y}, footPoint:{x,y},
    keypoints: boxes[0].keypoints!.map(p => ({...p,x:p.x+x-200})) });
  const labels = labelsWhere(detection, () => true);
  labels.find(q => q.pos === 15 && q.dancer === 1)!.det = 2;
  return { sampleFps:10, detection, inputUri:"file:///dance.mov", expectedPeople:2, labels,
    anchorTimes:[0], usableClicks:[2], consistencyCuts:0, tracking:"auto" as const,
    precheck:{S:null,C:0,U:0,X:0,comparablePairs:0}, tier:"fair" as const,
    targetPoints:[{x:.2,y:.5},{x:.8,y:.5}], calibration:null };
}

test("单帧错绑偏框或半身框，两侧独占同一完整候选时仅校正本帧，保留原检测和点名", () => {
  for (const mode of ["shift","truncated"] as const) {
    const input = interruptedBox(mode), before = structuredClone(input);
    const raw = buildIdentityPoseFrames(input.detection,input.labels,2,10);
    const run = buildAnchoredAnalysisRun(input), f = run.frames[15];
    const original = raw[15].persons[0];
    assert.equal(original.identityConfidence,1);
    assert.equal(original.confidence,.36);
    assert.equal(f.persons[0].confidence,.9);
    assert.equal(f.persons[0].identityConfidence,.8);
    assert.deepEqual(f.persons[0],{...raw[14].persons[0],identityConfidence:.8});
    assert.deepEqual({...f,persons:[original,f.persons[1]]},raw[15]);
    assert.deepEqual(run.frames.map((p,i) => i === 15 ? raw[i] : p),raw);
    assert.deepEqual(input,before);
  }
});

test("单帧校正遇到点名、近似框、强竞争、断链或弱证据保留原绑定", () => {
  type Input = ReturnType<typeof interruptedBox>;
  const cases: Array<(x: Input) => void> = [
    x => { x.anchorTimes = [1.5]; },
    x => { x.detection.frames[15].detections.push(structuredClone(x.detection.frames[15].detections[0])); },
    x => { x.detection.frames[15].detections[2].score = .95; },
    x => { x.detection.frames[15].detections[0].score = .45; },
    x => { x.detection.frames[15].detections[0].keypoints![0].score = .2; },
    x => { x.detection.frames[15].detections[2].keypoints!.forEach(p => {p.score=.05; p.x=p.y=0;}); },
    x => { x.detection.frames[17].detections[0].score = .4; },
    x => { x.labels = x.labels.filter(p => p.pos !== 13 || p.dancer !== 1); x.detection.frames[13].detections[0].bbox.x1 -= 2; },
    x => { x.labels.find(p => p.pos === 16 && p.dancer === 1)!.mergeTime = 1.5; },
  ];
  for (const edit of cases) {
    const x = interruptedBox("shift");
    edit(x);
    const raw = buildIdentityPoseFrames(x.detection,x.labels,2,10);
    assert.deepEqual(buildAnchoredAnalysisRun(x).frames[15],raw[15]);
  }
  const x = interruptedBox("steady");
  assert.equal(buildAnchoredAnalysisRun(x).frames[15].persons[0].confidence,.36);
  const strong = interruptedBox("shift");
  for (const tracking of ["tracker","conservative"] as const)
    assert.equal(buildAnchoredAnalysisRun({...strong,tracking}).frames[15].persons[0].confidence,.36);
  assert.equal(buildAnchoredAnalysisRun({...strong,colourCues:false}).frames[15].persons[0].confidence,.36);
});

test("单帧校正不能抢走路人的框，双髋和落脚连续时只缩了框也不动", () => {
  const x = interruptedBox("steady");
  const [walker,,owned] = x.detection.frames[15].detections;
  owned.bbox = {x1:165,x2:235,y1:202,y2:400};
  for (let i = 13; i <= 17; i++) {
    const shift = 20 + 65 * (i-15);
    const b = {...walker, bbox:{...walker.bbox,x1:160+shift,x2:240+shift},
      footPoint:{x:200+shift,y:400},keypoints:walker.keypoints!.map(p => ({...p,x:p.x+shift}))};
    if (i === 15) x.detection.frames[i].detections[0] = b;
    else x.detection.frames[i].detections.push(b);
  }
  assert.equal(buildAnchoredAnalysisRun(x).frames[15].persons[0].footPoint.x,200);
  owned.bbox = {x1:165,x2:235,y1:100,y2:255};
  owned.footPoint.y = 255;
  assert.equal(buildAnchoredAnalysisRun(x).frames[15].persons[0].footPoint.x,200);
  for (const i of [13,14,16,17]) x.detection.frames[i].detections.pop();
  assert.equal(buildAnchoredAnalysisRun(x).frames[15].persons[0].footPoint.x,200);
});

test("单帧校正遇到一侧未编号的弱竞争者或过滤掉的候选也不能换人", () => {
  for (const excluded of [false,true]) {
    const x = interruptedBox("truncated");
    const b = structuredClone(x.detection.frames[14].detections[0]);
    b.score = .7;
    b.bbox.x1 -= 45; b.bbox.x2 -= 45;
    b.keypoints!.forEach(p => { p.x -= 45; });
    b.footPoint.x -= 45;
    x.detection.frames[14].detections.push(b);
    const out = buildAnchoredAnalysisRun({...x,excludedDetections:excluded?[{pos:14,det:2}]:[]});
    assert.equal(out.frames[15].persons[0].confidence,.36);
  }
});

test("单帧校正不把抽稀后只剩一帧的路人接到本人的截断框上", () => {
  const x = interruptedBox("truncated");
  x.detection.detectionFps = 20;
  x.detection.frames = x.detection.frames.flatMap((f,i) => [
    f, {...structuredClone(f),timestamp:i/10+.05},
  ]);
  x.labels = x.labels.flatMap(label => [{...label,pos:label.pos*2},{...label,pos:label.pos*2+1}]);
  x.detection.frames[31].detections = structuredClone(x.detection.frames[32].detections);
  x.labels.find(p => p.pos === 31 && p.dancer === 1)!.det = 0;
  assert.equal(buildAnchoredAnalysisRun(x).frames[15].persons[0].confidence,.36);
});

test("单帧校正按取证窗口真实的末帧保护点名", () => {
  const x = interruptedBox("shift");
  x.detection.frames[16].timestamp = 1.64;
  x.detection.frames[17].timestamp = 1.78;
  x.anchorTimes = [1.78];
  assert.equal(buildAnchoredAnalysisRun(x).frames[15].persons[0].confidence,.36);
});

test("补点名时已校正的实框须由当下重新独立证实，其他时段的手改不使它退回截断框", () => {
  const input = interruptedBox("truncated");
  const first = buildAnchoredAnalysisRun(input), previousFrames = first.frames, snapshot = structuredClone(first);
  const replay = { ...input, previousFrames, preserveBindings:true };
  const rebuilt = buildAnchoredAnalysisRun(replay);
  assert.deepEqual(rebuilt.frames,first.frames);
  assert.equal(rebuilt.frames[15].persons[0].identityConfidence,.8);
  assert.equal("previousFrames" in rebuilt,false);
  const prior = buildAnchoredAnalysisRun({...input,preserveBindings:true});
  const untouched = buildAnchoredAnalysisRun({...replay,previousFrames:prior.frames});
  assert.deepEqual(untouched.frames,prior.frames);
  const clicked = buildAnchoredAnalysisRun({...replay,anchorTimes:[0,1.5]});
  assert.equal(clicked.frames[15].persons[0].confidence,.36);
  const removed = input.labels.filter(l => l.pos!==14 || l.dancer!==1);
  assert.equal(buildAnchoredAnalysisRun({...replay,labels:removed}).frames[15].persons[0].confidence,.36);
  for (const change of ["image","time","owner","box","points","conflict"]) {
    const other = structuredClone(previousFrames),f = other[15],p=f.persons[0];
    if(change==="image") f.imageSize.width+=1;
    if(change==="time") f.timestamp+=.01;
    if(change==="owner") p.targetDancerId=2;
    if(change==="box") p.bbox.y2+=1;
    if(change==="points") p.keypoints[0].x+=1;
    if(change==="conflict") f.persons.push({...p});
    const second = buildAnchoredAnalysisRun({...replay,previousFrames:other});
    assert.equal(second.frames[15].persons[0].confidence,.36,change);
  }
  assert.deepEqual(first,snapshot);
});

test("单帧校正不能把相同的借框当独立证据，也不能在补点名时覆盖旧编辑", () => {
  const edited = buildAnchoredAnalysisRun({...interruptedBox("shift"),preserveBindings:true});
  assert.equal(edited.frames[15].persons[0].confidence,.36);
  assert.equal("borrowed" in edited,false);
  for (const pad of [13,14,16,17]) {
    const x = interruptedBox("shift");
    x.labels = x.labels.filter(p => p.pos !== pad || p.dancer !== 1);
    const actual = buildAnchoredAnalysisRun(x);
    assert.equal(actual.frames[15].persons[0].confidence,.36);
  }
});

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
      waveform: [], formations: [] },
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
  assert.equal(pickNextAnchorTime(video, 2, [0], [], labels), 25, "20 s is skipped; the next moment lands right after the missing segment");
  assert.equal(pickNextAnchorTime(video, 2, [0], [25], labels), 30, "a rejected moment is not offered again");
  assert.equal(pickNextAnchorTime(video, 2, [0, 25], [], labels), 45);
  // 2026-11-30：相邻点名最小间隔从 20s 降到 10s（ANCHOR_CHOICE_MIN_GAP_S），[0, 25, 45] 之间仍有间隔 ≥ 10s 的候选（10/15/35），
  // 只有在传入旧 20s 间隔（minGapS: 20）或把 10/15/35 也占满/拒绝时才返回 null。
  assert.equal(pickNextAnchorTime(video, 2, [0, 25, 45], [], labels, { minGapS: 20 }), null);
  assert.equal(pickNextAnchorTime(video, 2, [0, 10, 25, 35, 45], [], labels), null);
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
  // 2026-11-30 改（标准队形）：收到舞台边上的是原始站位 rawDancers；吸附后的标准站位居中，但「前后不确定」照样带着。
  for (const dancer of run.formations[0].rawDancers!) {
    assert.equal(dancer.y, 0);
    assert.ok(dancer.x >= 0 && dancer.x <= 100);
    assert.equal(dancer.depthUncertain, true);
  }
  for (const dancer of run.formations[0].dancers) assert.equal(dancer.depthUncertain, true);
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
  assert.equal(formation.templateId, "row-5");
  assert.equal(formation.name, "队形 1 · 一排");
  // D10m 改（清单 #9，A 类）：旧期望自动卡五人同一 y 且间距差 ≤ 0.011（模板拉平并强行等距）。
  // 与主人原则冲突：对称等距只留给手动「整理成标准」，自动分析保留实际站位关系、只做排内适度收拢与轻推。
  // 新期望：y 跨度 ≤ 原始的 0.4 倍，左右次序与原始一致，间距不均匀度 ≤ 原始的 0.7 倍；段站位与对调重算断言原样保留。
  const raw = formation.rawDancers!;
  const ySpan = (list: ReadonlyArray<{ y: number }>) => Math.max(...list.map(d => d.y)) - Math.min(...list.map(d => d.y));
  assert.ok(ySpan(formation.dancers) <= 0.4 * ySpan(raw) + 1e-6, "row depth tightened without flattening");
  const gapsOf = (list: ReadonlyArray<{ x: number }>) => list.slice(1).map((d, i) => d.x - list[i].x);
  const gaps = gapsOf(formation.dancers), rawGaps = gapsOf(raw);
  assert.ok(gaps.every(g => g > 0), "left-to-right order preserved");
  assert.ok(Math.max(...gaps) - Math.min(...gaps) <= 0.7 * (Math.max(...rawGaps) - Math.min(...rawGaps)) + 1e-6, "spacing irregularity reduced");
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
  // 2026-11-30 改（原断言第二个是「2-1-2」）：这个 2-1-2 是歪的（前排两人整体在后排右边，换成标准 2-1-2 会左右颠倒），
  // 新规格判不出标准队形 → 自由队形、标「形状待确认」，站位保持原样。
  assert.deepEqual(run.formations.map((formation) => formation.name), ["队形 1 · 一排", "队形 2 · 自由队形"]);
  assert.ok(run.formations[1].reviewReasons?.some((reason) => reason.kind === "shape"));
  assert.deepEqual(run.formationTransitions.map((item) => [item.startTime, item.endTime]), [[6, 10]],
    "the move between them is the transition");
});

test("two formations that differ only by who stands in front are not merged, even with a 1-second switch", () => {
  // 0–6 秒 1、5 在前；6–7 秒互换前后（脚下只挪 40 像素）；7–13 秒 3、4 在前。
  const a = [880, 840, 840, 840, 880];
  const b = [840, 840, 880, 880, 840];
  const detection = scene(13, (t) => XS.map((x, i) => [x, lerp(a[i], b[i], t - 6)]));
  const run = fiveRun(detection);
  // 2026-11-30 改（原断言两个都是 [2, 3]）：第二个的前排两人（3、4 号）不在后排空隙里，摆成标准前 2 后 3 会左右颠倒 →
  // 自由队形（形状待确认）。这条测的是「不合并」，前后看原始站位。
  assert.deepEqual(run.formations.map((formation) => formation.shapeRows), [[2, 3], []]);
  const front = (index: number) => [...run.formations[index].rawDancers!].sort((p, q) => q.y - p.y).slice(0, 2).map((d) => d.id).sort();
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
// sampleFps 缺省 1（快）。排除法按采样间隔折算（审查第 2 轮 S19 改正注释）：每秒 1 帧时中断上限 1.5 秒、一条至少 2 帧，
// 连着 2 帧以上有同一个没编号的强框就补；只有 1 帧的不补。10 帧 / 秒（App）时中断上限 0.3 秒、至少 5 帧。
const runWith = (detection: VideoDetectionResult, labels: IdentityLabel[], sampleFps = 1) => buildAnchoredAnalysisRun({ sampleFps,
  detection, inputUri: "file:///a.mov", expectedPeople: 5, labels, anchorTimes: [0], usableClicks: [5],
  consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
  targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })), calibration: null,
});

test("five clear boxes with one number missing: the unnumbered box gets the missing number along its whole track (C1), but never for a single frame; a guess never counts as a known place", () => {
  const detection = rowScene(6);
  // 每秒抽 1 帧。2 号在 0..1.9s 和 4.1..5.9s 有编号（抽样帧 t=0,1,2,4,5 已知；只有 t=3 缺 1 人）。
  // 审查第 1 轮必须改 2（2026-12-14）：一条补号链至少约 0.5 秒（10 帧 / 秒时 5 帧；每秒 1 帧时至少 2 帧），只缺一帧的不补。
  const labels = everyone(detection).filter((label) => {
    const t = detection.frames[label.pos].timestamp;
    return label.dancer !== 2 || t < 1.95 || t >= 3.95;
  });
  const run = runWith(detection, labels);
  assert.deepEqual(run.segments.map((segment) => [segment.startTime, segment.endTime]), [[0, 5]]);
  assert.equal(run.frames[3].persons.find((person) => person.targetDancerId === 2), undefined, "a single frame is not a chain");
  assert.ok(run.formations[0].dancers.every((dancer) => dancer.trackingState !== "lost"), "nobody is held at a stale place");
  assert.equal(run.formations[0].needsReview, true, "a number missing inside the hold still has to be checked");
  assert.deepEqual([run.targetCoverage?.usableFrameCount, run.targetCoverage?.completeFrameCount], [6, 5],
    "only the frames where identity itself numbered everyone count as complete");

  // 若 2 号从 t=2 起永久失联：派活单 C1（2026-12-14）起整段补号，那个没编号的框一直在、前后没有矛盾的真实编号，t=3/4/5 都补上
  // （原来只补到最后一个真实编号后 1 秒，t=4/5 不补）。补出来的号不当已知位置。
  const lostForever = everyone(detection).filter((label) => label.dancer !== 2 || detection.frames[label.pos].timestamp < 1.95);
  const runLost = runWith(detection, lostForever);
  for (const k of [3, 4, 5]) {
    const two = runLost.frames[k].persons.find((p) => p.targetDancerId === 2);
    assert.equal(two?.identityConfidence, GUESSED_IDENTITY_CONFIDENCE, `t=${k}`);
    assert.ok(Math.abs((two!.bbox.x1 + two!.bbox.x2) / 2 - XS[1]) < 1, "it is the box the real dancer 2 stands in");
  }
  assert.equal(runLost.formations[0].needsReview, true, "a number given by elimination must be checked by the user");
});

// 收尾 F3（审查第 2 轮 B 块核实建议 3）：App（buildAnchoredAnalysisRun）把 sampleFps 传给排除法。帧有空档时，不传就按
// 总时长 ÷ (帧数 − 1) 估间隔，估大了最少帧数跟着变少，短链就补上了。
test("the app passes its sample rate to elimination: with a gap in the frames, a 4-frame track is not filled at 10 frames / second", () => {
  // 0–2.9 秒和 9.0–11.9 秒两段（中间 6 秒没检测帧），10 帧 / 秒。2 号 1.0–1.7 秒没编号：前后各借 0.25 秒内的旧框，
  // 中间剩 3–4 帧有他自己的框、没编号。传 10：间隔 0.1 秒，一条至少 5 帧，不补；不传：间隔估成 0.2 秒，至少 3 帧，补上。
  const whole = rowScene(12);
  const detection = { ...whole, frames: whole.frames.filter((frame) => frame.timestamp < 2.95 || frame.timestamp > 8.95) };
  const labels = everyone(detection).filter((label) => {
    const t = detection.frames[label.pos].timestamp;
    return label.dancer !== 2 || t < 0.95 || t > 1.75;
  });
  const sampled = buildIdentityPoseFrames(detection, labels, 5, 10);
  const missing = sampled.filter((frame) => !frame.persons.some((person) => person.targetDancerId === 2)).length;
  assert.ok(missing >= 3 && missing <= 4, `前提：2 号没编号、也借不到旧框的帧 ${missing} 个`);
  const guessedTwo = (frames: typeof sampled) =>
    frames.filter((frame) => frame.persons.some((person) => person.targetDancerId === 2 && person.identityConfidence === GUESSED_IDENTITY_CONFIDENCE)).length;
  assert.equal(guessedTwo(fillUnlabelledByElimination(sampled, 5)), missing, "前提：不传采样率就补上");
  assert.equal(guessedTwo(fillUnlabelledByElimination(sampled, 5, 10)), 0);
  assert.equal(guessedTwo(runWith(detection, labels, 10).frames), 0, "App 按 10 帧 / 秒补：不补");
});

test("two numbers missing with two unnumbered boxes: neither is filled by elimination (2026-11-30 tightened rule)", () => {
  const detection = rowScene(6);
  const run = runWith(detection, everyone(detection).filter((label) => label.dancer !== 2 && label.dancer !== 4));
  assert.equal(run.formations.length, 1);
  const placeholders = run.formations[0].dancers.filter((dancer) => dancer.unidentified);
  assert.equal(placeholders.length, 2);
  assert.ok(placeholders.every(dancer => dancer.id < 0));
  assert.deepEqual(run.formations[0].reviewReasons?.find(r => r.kind === "identity")?.dancerIds, [2, 4]);
  assert.ok(placeholders.every((dancer) => dancer.identityConfidence === 0 && dancer.name === "?"));
  assert.ok(run.frames.every((frame) =>
    !frame.persons.some((p) => p.targetDancerId === 2 || p.targetDancerId === 4)));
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
import { acceptRebuiltHolds, withoutFormation, withoutRemovedSpans } from "../src/cv/runCorrections";
import { choreographyReducer, initialChoreographyState, type ChoreographyState } from "../src/state/ChoreographyContext";

function twoFormationRun() {
  // 0–6 秒一排；6–10 秒走位；10–16 秒 2-1-2。2 号在前 3 秒没有编号（排除法补上），所以队形 1 待确认。
  const rowY = [860, 860, 860, 860, 860];
  const xY = [880, 840, 860, 840, 880];
  const detection = scene(16, (t) => XS.map((x, i) => [lerp(x, x + (i % 2 ? -500 : 500), (t - 6) / 4), lerp(rowY[i], xY[i], (t - 6) / 4)]));
  return runWith(detection, everyone(detection).filter((label) => label.dancer !== 2 || detection.frames[label.pos].timestamp >= 2.95));
}

test("相接两段同时被采用，后一段代表恰在接点时也恢复整段，顺序无关", () => {
  const run = twoFormationRun();
  const times = [9.5, 10];
  const formations = run.formations.map((card, i) => ({ ...card, videoTime: times[i] }));
  const segments = run.segments.map((segment, i) => ({
    ...segment, startTime: 9 + i, endTime: i ? 11.9 : 10, representativeTime: times[i],
  }));
  const removedSpans = [{ start: 7.9, end: 14.1 }];
  const original = { ...run, formations, segments, identity: { ...run.identity!, removedSpans } };
  const accepted = acceptRebuiltHolds(original, formations);
  const remaining = accepted.identity!.removedSpans!;
  assert.deepEqual(acceptRebuiltHolds({ ...original, segments: [...segments].reverse() }, formations).identity, accepted.identity);
  assert.deepEqual(original.identity.removedSpans, [{ start: 7.9, end: 14.1 }]);
  assert.equal(withoutRemovedSpans(accepted, remaining).formations.length, 2);
  const excluded = (t: number) => remaining.some(s => s.start - 0.02 <= t && t <= s.end + 0.02);
  assert.deepEqual([8.5, 9, 9.5, 10, 11.5, 11.9, 12].map(excluded), [true, false, false, false, false, false, true]);
});

test("自动套用、过期预览、手摆卡和旧档的不可靠时间都不能清除删除记录", () => {
  const base = twoFormationRun();
  const removedSpans = [{ start: 0, end: 6 }];
  const preview = { ...base, applicationStatus: "preview" as const, identity: { ...base.identity!, removedSpans } };
  const state = { ...initialChoreographyState, analysisPreview: preview };
  const apply = { type: "APPLY_AUTO_FORMATION_ANALYSIS" as const, payload: preview, expectedPreview: preview };
  const automatic = choreographyReducer(state, apply);
  assert.equal(automatic.autoAnalysis?.applicationStatus, "applied");
  assert.deepEqual(automatic.autoAnalysis?.identity?.removedSpans, removedSpans);
  assert.equal(choreographyReducer(state, { ...apply, expectedPreview: { ...preview }, replaceExisting: true }), state);
  const [first] = preview.formations;
  assert.equal(acceptRebuiltHolds(preview, [{ ...first, isManuallyEdited: true }]), preview);
  assert.equal(acceptRebuiltHolds(preview, [{ ...first, videoTime: 12 }]), preview);
  const damaged = { ...preview, segments: [{ ...preview.segments[0], representativeTime: NaN }] };
  assert.equal(acceptRebuiltHolds(damaged, [first]), damaged);
});

test("a swap keeps what the user confirmed and deleted before the swap time", () => {
  const run = twoFormationRun();
  // 2026-11-30 改（原 [true, false]）：第二个队形是歪的 2-1-2，判不出标准队形，标「形状待确认」。
  assert.deepEqual(run.formations.map((formation) => formation.needsReview), [true, true]);
  const confirmed = { ...run, formations: run.formations.map((formation, index) => index === 0 ? { ...formation, needsReview: false } : formation) };
  const swapped = rebuildWithSwap(confirmed, null, 12, 1, 5);
  assert.equal(swapped.formations.length, 2);
  assert.equal(swapped.formations[0].needsReview, false, "confirmed before the swap time: stays confirmed");
  assert.equal(swapped.identity?.corrections.length, 1);

  const deleted = withoutFormation(run, run.formations[0].formationId);
  // 2 号在 0..2.9s 缺号。派活单 C1（2026-12-14）起整段排除法把 t=0..2 都补上（原来只补 t=2，跨度 [2, 6]），
  // 因此队形 1 跨度为 [0, 6]。
  assert.deepEqual(deleted.identity?.removedSpans, [{ start: 0, end: 6 }]);
  const afterSwap = rebuildWithSwap(deleted, null, 12, 1, 5);
  // 12 秒起 1、5 对调，第二个队形从 12 秒重新开始；被删的第一个队形（0–6 秒）不再回来。
  assert.deepEqual(afterSwap.segments.map((segment) => segment.startTime), [12], "the deleted formation does not come back");
  assert.equal(afterSwap.formations[0].name.startsWith("队形 1 · "), true);
  // 对调时刻之后被删的队形会重新生成（对调可能正好把它改对了）。
  const lateDelete = rebuildWithSwap(withoutFormation(run, run.formations[1].formationId), null, 1, 1, 5);
  assert.equal(lateDelete.formations.length, 2);
});

test("deleting an adopted formation also removes its transitions, and renumbers the names", () => {
  const run = { ...twoFormationRun(), applicationStatus: "applied" as const };
  const base = initialChoreographyState;
  const adopted: ChoreographyState = {
    ...base,
    choreography: { ...base.choreography, formations: run.formations },
    autoAnalysis: run,
    formationTransitions: run.formationTransitions.map((transition) => ({ ...transition, needsReview: true })),
  };
  assert.equal(adopted.formationTransitions.length, 1);
  const next = choreographyReducer(adopted, { type: "DELETE_FORMATION", payload: run.formations[0].formationId });
  // 2026-11-30 改（原「队形 1 · 2-1-2」）：剩下的是歪的 2-1-2，判不出标准队形 → 自由队形；重排编号照旧。
  assert.deepEqual(next.choreography.formations.map((formation) => formation.name), ["队形 1 · 自由队形"]);
  assert.equal(next.formationTransitions.length, 0, "no transition is left pointing at a formation that is gone");
  assert.equal(next.autoAnalysis?.formations.length, 1);
  assert.equal(choreographyReducer(next, { type: "UNDO_FORMATION_EDIT" }).formationTransitions.length, 1, "undo brings all of it back");
});

// ---- 2026-11-13：点歪了当场提示；覆盖数字怎么说；报错说中文 ----
import { countIdentityCoverage } from "../src/cv/precheckVerdict";
import { describeAnalysisError } from "../src/text/analysisErrorText";
import { describeClickProblems, describeIdentityCoverage, describePrecheckReason } from "../src/text/identityText";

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
  const coverage = { totalFrameCount: 167, usableFrameCount: 148, heldFrameCount: 20, completeFrameCount: 81 };
  const told = describeIdentityCoverage(coverage);
  assert.equal(told.headline, "81/167 个抽样画面里每个人都认出来了");
  assert.deepEqual(countIdentityCoverage(coverage), { complete: 81, patched: 67, blank: 19 });
  assert.match(told.detail, /另有 67 个画面.*待确认；19 个画面没有把握，留空了/);
  // 旧结果没有 completeFrameCount：按 usable − held 估。
  assert.equal(countIdentityCoverage({ totalFrameCount: 133, usableFrameCount: 110, heldFrameCount: 43 }).complete, 67);
  assert.equal(describeIdentityCoverage({ totalFrameCount: 10, usableFrameCount: 10, completeFrameCount: 10 }).detail, "");
});

test("native failures are told in Chinese with a next step; Chinese messages pass through", () => {
  assert.match(describeAnalysisError(new Error("The video could not be read for detection.")), /读不了这段视频/);
  assert.match(describeAnalysisError(new Error("Video decoding stopped before completion.")), /解码到一半停了/);
  assert.match(describeAnalysisError(new Error("pose-960.mlmodelc is missing from the ChoreoPose resource bundle. Add modules/...")), /缺少识别模型/);
  assert.equal(describeAnalysisError(new Error("整段视频里没有检测到人，无法识别队形。")), "整段视频里没有检测到人，无法识别队形。");
  const unknown = describeAnalysisError({ code: 7 });
  assert.match(unknown, /识别没有完成。请重试一次/);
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

test("the who-is-who reference gives each dancer a picture from a naming moment, as normalised boxes", () => {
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
  // 2026-11-30 起每人各取最清楚的一刻：4、5 号只在 8 秒那次有编号，就取 8 秒。
  assert.deepEqual(reference.dancerTimes.slice(3), [8, 8], "dancers missing at one naming come from another");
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
import { dancersInDance, doubtsAmong, formationOwningMoment, planMomentSave, withFormationDancers, withMomentInserted } from "../src/cv/runCorrections";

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

// 2026-12-23 盲审 2.4：改过名字的舞者，在「存此刻」新建的队形里名字没了。名字和颜色是跟人走的，新建和替换按同一条带。
test("save-this-moment in a gap gives the new formation each dancer's name and colour from the piece", () => {
  const run = rowThenMoveThenTwoOneTwo();
  const named = run.formations.map((formation) => ({
    ...formation,
    dancers: formation.dancers.map((dancer) => dancer.id === 1 ? { ...dancer, name: "欧阳娜娜小美", color: "#EB5757" } : dancer),
  }));
  const plan = planMomentSave(run, named, null, 8.2, 0.5);
  assert.ok("kind" in plan && plan.kind === "insert");
  if (!("kind" in plan) || plan.kind !== "insert") return;
  for (const dancers of [plan.formation.dancers, plan.formation.rawDancers ?? []]) {
    for (const dancer of dancers.filter((item) => item.id === 1)) {
      assert.equal(dancer.name, "欧阳娜娜小美");
      assert.equal(dancer.color, "#EB5757");
    }
  }
  const untouched = named[0].dancers.find((dancer) => dancer.id === 3)!;
  const fresh = plan.formation.dancers.find((dancer) => dancer.id === 3)!;
  assert.deepEqual([fresh.name, fresh.color], [untouched.name, untouched.color], "a dancer nobody renamed looks as in the other formations");
  // 预览里插入用的是同一个 plan，名字一起进去。
  const inserted = withMomentInserted({ ...run, formations: named }, plan).run.formations[1];
  assert.equal(inserted.dancers.find((dancer) => dancer.id === 1)!.name, "欧阳娜娜小美");

  // 替换：被替换的那个队形里的名字优先（弹窗写着「名字和颜色不变」），它没有的人按作品里别的队形带。
  //（这里的 target 是手工建的队形：没有识别名单，1 号不算被用户去掉的人。去掉的人不加回来见下一条测试。）
  const target = { formationId: "form-hand", name: "开场", videoTime: 3, isAIGenerated: false, isManuallyEdited: true,
    dancers: named[0].dancers.filter((dancer) => dancer.id !== 1).map((dancer) => dancer.id === 2 ? { ...dancer, name: "小雨" } : dancer) };
  const elsewhere = { ...named[1], dancers: named[1].dancers.map((dancer) => dancer.id === 2 ? { ...dancer, name: "别处的名字" } : dancer) };
  const replace = planMomentSave(run, [target, elsewhere], null, 3, 0.5);
  assert.ok("kind" in replace && replace.kind === "replace");
  if (!("kind" in replace) || replace.kind !== "replace") return;
  assert.equal(replace.dancers.find((dancer) => dancer.id === 2)!.name, "小雨");
  assert.equal(replace.dancers.find((dancer) => dancer.id === 1)!.name, "欧阳娜娜小美");
});

// 盲审第六轮 3.2：「整支舞都去掉」3 号以后，检查页「存此刻 → 替换」又把 3 号带回这个队形（舞台和视频上的编号都回来了），
// 弹窗里没说。用户去掉的人，「存此刻」不替他加回来；被留在外面的人在结果里报出来，弹窗好说清楚。
test("save-this-moment does not bring back a dancer the user took out, of the whole dance or of this formation", () => {
  const run = rowThenMoveThenTwoOneTwo();
  const without = (formation: typeof run.formations[number], id: number) =>
    ({ ...formation, isManuallyEdited: true, dancers: formation.dancers.filter((dancer) => dancer.id !== id) });
  const ids = (dancers: Array<{ id: number }>) => dancers.map((dancer) => dancer.id).sort();

  // 整支舞都去掉 3 号：每个队形里都没有他了（识别到的原始站位里还有）。
  const everywhere = run.formations.map((formation) => without(formation, 3));
  assert.ok(everywhere.every((formation) => formation.rawDancers?.some((dancer) => dancer.id === 3)), "the recognised line-up still knows 3");
  const replace = planMomentSave(run, everywhere, null, 3, 0.5);
  assert.ok("kind" in replace && replace.kind === "replace");
  if (!("kind" in replace) || replace.kind !== "replace") return;
  assert.deepEqual(ids(replace.dancers), [1, 2, 4, 5]);
  assert.deepEqual(replace.omitted, [3]);
  // 两个队形之间新存一个：也没有 3 号，形状、名字按四个人算。
  const insert = planMomentSave(run, everywhere, null, 8.2, 0.5);
  assert.ok("kind" in insert && insert.kind === "insert");
  if (!("kind" in insert) || insert.kind !== "insert") return;
  assert.deepEqual(ids(insert.formation.dancers), [1, 2, 4, 5]);
  assert.deepEqual(ids(insert.formation.rawDancers ?? []), [1, 2, 4, 5]);
  assert.deepEqual(ids(insert.segment.dancers), [1, 2, 4, 5]);
  assert.deepEqual(insert.omitted, [3]);
  assert.equal(insert.formation.isManuallyEdited, false, "a freshly saved moment is not a hand-edited formation");
  const five = planMomentSave(run, run.formations, null, 8.2, 0.5);
  assert.ok("kind" in five && five.kind === "insert");
  if (!("kind" in five) || five.kind !== "insert") return;
  assert.deepEqual(five.omitted, []);
  const headcount = (rows?: number[]) => (rows ?? []).reduce((sum, row) => sum + row, 0);
  assert.deepEqual([headcount(five.formation.shapeRows), headcount(insert.formation.shapeRows)], [5, 4], "the shape is the shape of the four who are left");

  // 只从这个队形里去掉 3 号：别的队形里还有他。替换不把他加回这个队形；在别处新存的一刻里他照常在。
  const here = [without(run.formations[0], 3), run.formations[1]];
  const kept = planMomentSave(run, here, null, 3, 0.5);
  assert.ok("kind" in kept && kept.kind === "replace");
  if (!("kind" in kept) || kept.kind !== "replace") return;
  assert.deepEqual([ids(kept.dancers), kept.omitted], [[1, 2, 4, 5], [3]]);
  const gap = planMomentSave(run, here, null, 8.2, 0.5);
  assert.ok("kind" in gap && gap.kind === "insert" && gap.formation.dancers.length === 5 && gap.omitted.length === 0);

  // 手工建的队形没有识别名单可比：谁也不算被去掉，这一刻认出的人都进来（2026-11-22 真机那条）。
  const manual = { formationId: "form-1", name: "新队形 0:03", videoTime: 3, dancers: [{ id: 1, name: "1", x: 1, y: 1 }], isAIGenerated: false, isManuallyEdited: true };
  const all = planMomentSave(run, [manual, run.formations[1]], null, 3, 0.5);
  assert.ok("kind" in all && all.kind === "replace" && all.dancers.length === 5 && all.omitted.length === 0);
  // 老作品没存原始站位：按识别结果里的同一个队形比。
  const old = run.formations.map((formation) => { const { rawDancers: _raw, ...rest } = without(formation, 3); return rest; });
  const legacy = planMomentSave(run, old, null, 3, 0.5);
  assert.ok("kind" in legacy && legacy.kind === "replace");
  if (!("kind" in legacy) || legacy.kind !== "replace") return;
  assert.deepEqual([ids(legacy.dancers), legacy.omitted], [[1, 2, 4, 5], [3]]);
});

// 盲审第六轮 3.3：整支舞去掉的人，检查页「几号是谁」的小图里还列着，点他对调只得到「这个队形里没有这两个人」；
// 没把握的提示里也还提他。小图只列这支舞里还有的人，提示只对眼下这个队形里还在的人说。
test("the who-is-who strip lists only the dancers still in the dance; doubt hints only name people still in the formation", () => {
  const run = rowThenMoveThenTwoOneTwo();
  assert.deepEqual(dancersInDance(run, run.formations), [1, 2, 3, 4, 5]);
  const everywhere = run.formations.map((formation) => ({ ...formation, dancers: formation.dancers.filter((dancer) => dancer.id !== 3) }));
  assert.deepEqual(dancersInDance(run, everywhere), [1, 2, 4, 5]);
  // 只从一个队形里去掉的人还在这支舞里。
  assert.deepEqual(dancersInDance(run, [everywhere[0], run.formations[1]]), [1, 2, 3, 4, 5]);
  // 手工建的队形没有识别名单可比：谁也不算被去掉。
  const manual = { formationId: "form-1", name: "新队形 0:03", videoTime: 3, dancers: [{ id: 1, name: "1", x: 1, y: 1 }], isAIGenerated: false, isManuallyEdited: true };
  assert.deepEqual(dancersInDance(run, [manual]), [1, 2, 3, 4, 5]);
  assert.deepEqual(dancersInDance(run, []), [1, 2, 3, 4, 5]);

  const events = [{ time: 12, dancers: [1, 3, 4] }, { time: 20, dancers: [3] }];
  assert.deepEqual(doubtsAmong([1, 2, 4, 5], [1, 3], events), { doubtful: [1], events: [{ time: 12, dancers: [1, 4] }] });
  assert.deepEqual(doubtsAmong([1, 2, 3, 4, 5], [1, 3], events), { doubtful: [1, 3], events });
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

// ---- 2026-11-29：队形准确度第 1 批（切点速度门限、短定格、宽松段、纵队、稳态中位站位、遮挡/姿态、reviewReasons） ----

function fiveRunAt(detection: VideoDetectionResult, sampleFps: number) {
  return buildAnchoredAnalysisRun({
    sampleFps,
    detection,
    inputUri: "file:///a.mov",
    expectedPeople: 5,
    labels: everyone(detection),
    anchorTimes: [0],
    usableClicks: [5],
    consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
    calibration: null,
  });
}

test("five dancers walking steadily sideways for 6 seconds produce no formation (10 fps and 1 fps)", () => {
  // 每秒横移 0.30 个人高（120 px/s，人高 400 px）：6 秒共走 720 px，始终在移动。
  const detection = scene(6, (t) => XS.map((x) => [x - 200 + t * 120, 860]));
  for (const fps of [10, 1]) {
    const run = fiveRunAt(detection, fps);
    assert.equal(run.formations.length, 0, `steady sideways walk at ${fps} fps should yield 0 formations, got ${run.formations.length}`);
  }
});

test("in-place rhythmic bouncing at 10 fps still yields one formation", () => {
  // 0–6 秒原地按 1 Hz 节拍上下左右轻跳：净位移为 0，谁在谁旁边不变。
  const detection = scene(6, (t) => {
    const phase = Math.sin(2 * Math.PI * t);
    return XS.map((x, i) => [x + 40 * phase, 860 + (i % 2 ? 8 : -8) * phase]);
  });
  const run = fiveRunAt(detection, 10);
  assert.equal(run.formations.length, 1, `in-place bouncing at 10 fps should keep 1 formation, got ${run.formations.length}`);
  assert.ok(run.segments[0].startTime <= 0.5 && run.segments[0].endTime >= 5.5);
});

test("10 fps short hold of 1.7 seconds between walks still produces a core formation", () => {
  // 0–2s 走入位；2.0–3.7s 站定 1.7 秒；3.7–6.0s 走开。半窗进段必须保住短定格。
  const detection = scene(6, (t) => {
    const shift = t < 2 ? (t - 2) * 160 : t > 3.7 ? (t - 3.7) * 160 : 0;
    return XS.map((x) => [x + shift, 860]);
  });
  const run = fiveRunAt(detection, 10);
  assert.equal(run.formations.length, 1, `expected 1 short hold, got ${run.formations.length}`);
  assert.ok(run.segments[0].startTime <= 2.2, `startTime=${run.segments[0].startTime}`);
  assert.ok(run.segments[0].endTime >= 3.5, `endTime=${run.segments[0].endTime}`);
  assert.equal(run.segments[0].holdSource, "core");
});

test("两翼舞者消失而中央留有双框时，拒绝纵队", () => {
  const detect = (left: number, right: number) => scene(6, (t) => {
    const core: Array<[number, number]> = [[985, 860], [1015, 850]];
    return t >= 2 && t <= 4 ? core : [...core, [left, 860], [right, 860], [1200, 870]];
  });
  assert.ok(fiveRunAt(detect(730, 1270), 10).segments.some((s) => s.stacked));
  assert.ok(!fiveRunAt(detect(250, 1750), 10).segments.some((s) => s.stacked));
});

test("single-box stack without midline emergence is rejected, while true single-box and >=0.5s multi-box stacks are kept", () => {
  // 1) 假纵队：0–1.5s 只见 1 个人在中间（x=1000），1.5–4.0s 其他 4 人从最左侧/右侧走上来（离中线 > 0.6*400=240px）。
  const fakeDet = scene(5, (t) => [
    [1000, 860],
    [200, 860],
    [400, 860],
    [1600, 860],
    [1800, 860],
  ]);
  fakeDet.frames.forEach((f) => {
    if (f.timestamp <= 1.5) f.detections = f.detections.slice(0, 1);
  });
  const fakeRun = buildAnchoredAnalysisRun({
    sampleFps: 10,
    detection: fakeDet,
    inputUri: "file:///a.mov",
    expectedPeople: 5,
    labels: fakeDet.frames.flatMap((f, pos) =>
      f.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })),
    ),
    anchorTimes: [3],
    usableClicks: [5],
    consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
    calibration: null,
  });
  assert.equal(fakeRun.segments.filter((s) => s.stacked).length, 0, "single box with side-entering dancers must not be a stack");

  // 2) 真单框纵队：2.0–3.0s 只有 1 号一个框在 x=1000；3.1s 起 2、3、4、5 号贴着中线（x≈1000±50）走出来。
  const trueSingleDet = scene(6, (t) => {
    if (t >= 2.0 && t <= 3.0) return [[1000, 860]];
    const spread = t < 2.0 ? Math.max(0, (2.0 - t) / 1.0) : Math.max(0, (t - 3.0) / 1.5);
    return [0, -1, 1, -2, 2].map((k, i) => [1000 + k * 250 * Math.min(1, spread), 860 - i * 4]);
  });
  const trueSingleRun = buildAnchoredAnalysisRun({
    sampleFps: 10,
    detection: trueSingleDet,
    inputUri: "file:///a.mov",
    expectedPeople: 5,
    labels: trueSingleDet.frames.flatMap((f, pos) =>
      f.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })),
    ),
    anchorTimes: [0],
    usableClicks: [5],
    consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
    calibration: null,
  });
  const stackedSeg = trueSingleRun.segments.find((s) => s.stacked);
  assert.ok(stackedSeg, "true single-box stack with >=2 dancers emerging from midline must be kept");
  assert.equal(stackedSeg.holdSource, "stack");

  // 3) 10 fps 下仅持续 0.2s 的多框重叠不够 0.5s，不算纵队。
  const briefDet = scene(6, (t) => {
    const k = t >= 2.9 && t <= 3.1 ? 1 : 0;
    return XS.map((x, i) => [lerp(x, 1000 + (i - 2) * 10, k), 860 - k * i * 4]);
  });
  briefDet.frames.forEach((f) => {
    if (f.timestamp >= 2.9 && f.timestamp <= 3.1) f.detections = f.detections.slice(0, 3);
  });
  const briefRun = buildAnchoredAnalysisRun({
    sampleFps: 10,
    detection: briefDet,
    inputUri: "file:///a.mov",
    expectedPeople: 5,
    labels: briefDet.frames.flatMap((f, pos) =>
      f.detections.map((_d, det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })),
    ),
    anchorTimes: [0],
    usableClicks: [5],
    consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
    calibration: null,
  });
  assert.equal(briefRun.segments.filter((s) => s.stacked).length, 0, "0.2s stack at 10 fps is shorter than 0.5s minimum");
});

test("slow entry in first half followed by standing hold places representativeTime and positions in the standing half", () => {
  // 0–2.5s 慢慢入位（每人移动约 70 px，低于 SAME_FORMATION_DISTANCE 0.22*400=88px，旧逻辑会把整段平均），2.5–6.0s 完全站定。
  const detection = scene(6, (t) => {
    const k = Math.min(1, t / 2.5);
    return XS.map((x) => [x - 70 * (1 - k), 860]);
  });
  for (const fps of [10, 1]) {
    const run = fiveRunAt(detection, fps);
    assert.equal(run.formations.length, 1, `fps=${fps}`);
    const seg = run.segments[0];
    assert.ok(seg.representativeTime >= 2.5, `fps=${fps}: rep=${seg.representativeTime} should be in standing half >= 2.5s`);
    assert.ok(Array.isArray(seg.positionFrameTimestamps) && seg.positionFrameTimestamps.length > 0, `fps=${fps}: positionFrameTimestamps must be populated`);
    assert.ok(seg.positionFrameTimestamps!.every((ts) => ts >= 2.0), `fps=${fps}: position frames should be near standing half`);
  }
});

test("dancer occluded during position window uses unoccluded frames elsewhere in the segment and records occluded reviewReason", () => {
  // 0–5s 站定（10 fps）。1 号在 2.0–3.2s 微微晃动变大，其余时间完全静止，
  // 而在静止最稳的 0.0–1.8s 里，有一个未编号高分框（伴舞）站在 2 号正前方完全盖住 2 号，
  // 而在 3.5–5.0s 里 2 号没有被挡。
  // 为确保代表时刻落在 0.5–1.5s（被挡期间），我们在 3.5–5.0s 给 5 号加一点小框抖动，使 0.8s 附近仍然最稳但 2 号在该处被挡、在 3.5–5.0s 未被挡；
  // 或者更直接：0–5s 站定，让 2 号在 0.0–3.8s 都被伴舞框挡住，只在 3.9–5.0s 露出来，代表时刻挑在 1.5s 附近，2 号被挡期间框偏左 80px，露出来时在真实位置 XS[1]。
  const base = scene(5, (t) => XS.map((x, i) => [i === 1 && t < 3.9 ? x - 80 : x, 860]), (t, i) => (i === 4 && t >= 3.8 ? ((Math.round(t * 10) % 2) ? 18 : -18) : 0));
  // 0.0–3.8s 在 2 号前面加一个前景框（y2 = 880 > 860 + 0.01*400，交叠 > 0.6）。
  base.frames.forEach((f) => {
    if (f.timestamp < 3.9) {
      const two = f.detections[1];
      f.detections.push({
        bbox: { x1: two.bbox.x1 - 5, y1: two.bbox.y1 + 10, x2: two.bbox.x2 + 5, y2: two.bbox.y2 + 20 },
        score: 0.9,
        footPoint: { x: two.footPoint.x, y: two.bbox.y2 + 20 },
        hist: null,
        valid: null,
      });
    }
  });
  // 只给前 5 个框编 1..5 号，第 6 个框是未编号遮挡框。
  const labels: IdentityLabel[] = base.frames.flatMap((f, pos) =>
    [0, 1, 2, 3, 4].map((det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })),
  );
  const run = buildAnchoredAnalysisRun({
    sampleFps: 10,
    detection: base,
    inputUri: "file:///a.mov",
    expectedPeople: 5,
    labels,
    anchorTimes: [4.5],
    usableClicks: [5],
    consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
    calibration: null,
  });
  assert.equal(run.formations.length, 1);
  const seg = run.segments[0];
  const form = run.formations[0];
  assert.equal(seg.needsReview, true);
  assert.equal(form.needsReview, true);
  assert.ok(
    seg.reviewReasons?.some((r) => r.kind === "occluded" && r.dancerIds.includes(2)),
    `expected occluded reason for dancer 2, got ${JSON.stringify(seg.reviewReasons)}`,
  );
  assert.deepEqual(form.reviewReasons, seg.reviewReasons);
});

test("dancer occluded for the entire segment falls back to detected median (never placeholder) and marks occluded", () => {
  // 2 号整段（0–4s）站在最右侧 x=1500，一直被前面一个框挡住；占位坐标是 (2/6)*100=33.3, y=84。
  const detection = scene(4, () => [
    [400, 860],
    [1500, 860], // 2 号在右侧
    [700, 860],
    [1000, 860],
    [1250, 860],
  ]);
  detection.frames.forEach((f) => {
    const two = f.detections[1];
    f.detections.push({
      bbox: { x1: two.bbox.x1 - 5, y1: two.bbox.y1 + 10, x2: two.bbox.x2 + 5, y2: two.bbox.y2 + 20 },
      score: 0.9,
      footPoint: { x: two.footPoint.x, y: two.bbox.y2 + 20 },
      hist: null,
      valid: null,
    });
  });
  const labels: IdentityLabel[] = detection.frames.flatMap((f, pos) =>
    [0, 1, 2, 3, 4].map((det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })),
  );
  const run = buildAnchoredAnalysisRun({
    sampleFps: 10,
    detection,
    inputUri: "file:///a.mov",
    expectedPeople: 5,
    labels,
    anchorTimes: [0],
    usableClicks: [5],
    consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
    calibration: null,
  });
  assert.equal(run.formations.length, 1);
  const seg = run.segments[0];
  const two = run.formations[0].dancers.find((d) => d.id === 2)!;
  assert.ok(two.x > 65, `dancer 2 must stay near right side (not placeholder 33.3), got x=${two.x}`);
  assert.equal(seg.needsReview, true);
  assert.ok(seg.reviewReasons?.some((r) => r.kind === "occluded" && r.dancerIds.includes(2)));
});

test("static crouched hold still forms a formation with posture reviewReason, while moving crouch is rejected", () => {
  // 0–3s 全员直立（建立参考身高 400）；3–4s 走位换队形；4–7s 全员静止蹲姿定格（框高 240 = 0.6 * 400，脚不动）。
  const frames = [];
  for (let step = 0; step < 70; step += 1) {
    const t = step / 10;
    const crouched = t >= 4.0;
    const h = crouched ? 240 : 400;
    const k = t < 3 ? 0 : t < 4 ? (t - 3) : 1;
    frames.push({
      timestamp: t,
      detections: XS.map((x, i) => {
        const cx = lerp(x, x + (i % 2 ? -180 : 180), k);
        return {
          bbox: { x1: cx - 60, y1: 860 - h, x2: cx + 60, y2: 860 },
          score: 0.9,
          footPoint: { x: cx, y: 860 },
          hist: null,
          valid: null,
        };
      }),
    });
  }
  const detection: VideoDetectionResult = {
    source: "native", engine: "coreml", platform: "ios", model: "pose-960-coreml",
    detectionFps: 10, durationSeconds: 7, imageSize: { width: 1920, height: 1080 }, frames,
  };
  const run = fiveRunAt(detection, 10);
  const crouchSeg = run.segments.find((s) => s.representativeTime >= 4.0);
  assert.ok(crouchSeg, `static crouch pose should still produce a formation; segments=${JSON.stringify(run.segments.map((s) => [s.startTime, s.endTime]))}`);
  assert.equal(crouchSeg!.needsReview, true);
  assert.ok(
    crouchSeg!.reviewReasons?.some((r) => r.kind === "posture" && r.dancerIds.length === 5),
    `expected posture reason for all 5 dancers, got ${JSON.stringify(crouchSeg!.reviewReasons)}`,
  );
});

test("save and reopen preserves reviewReasons on formations and segments while still stripping legacy reviewIssues", () => {
  const detection = twoPeople(6);
  const run = anchoredRun(detection, labelsWhere(detection, () => true));
  const reasons = [{ kind: "occluded" as const, dancerIds: [2] }];
  const taggedRun = {
    ...run,
    formations: run.formations.map((f) => ({ ...f, needsReview: true, reviewReasons: reasons, reviewIssues: ["legacy"] })),
    segments: run.segments.map((s) => ({ ...s, needsReview: true, reviewReasons: reasons, reviewIssues: ["legacy"] })),
  };
  const state = {
    choreography: {
      title: "t", bpm: 120, timeSignature: "4/4", dancers: [], beatMarkers: [], waveform: [],
      formations: taggedRun.formations,
    },
    confirmedIds: [], correctionPointsMap: {}, correctedPathsMap: {}, videoInfo: null, calibration: null,
    autoAnalysis: { ...taggedRun, applicationStatus: "applied" as const },
    analysisPreview: taggedRun,
    reviewSource: "preview",
    formationTransitions: [],
  } as never;
  const editor = {
    beat: 0, segment: "Video", selectedId: 1, editMode: "Select", pathStrength: 50,
    visible: true, solo: false, currentTime: 0, playbackSpeed: 1,
  } as never;
  const reopened = importProjectJSON(exportProjectJSON(state, editor));
  assert.ok(reopened);
  assert.deepEqual(reopened.formations[0].reviewReasons, reasons);
  assert.equal("reviewIssues" in reopened.formations[0], false);
  assert.deepEqual(reopened.analysisPreview?.segments[0].reviewReasons, reasons);
  assert.deepEqual(reopened.analysisPreview?.formations[0].reviewReasons, reasons);
  assert.deepEqual(reopened.autoAnalysis?.segments[0].reviewReasons, reasons);
});

test("rebuildWithSwap uses the same step 4-5 pipeline as buildAnchoredAnalysisRun and clears reviewReasons on confirmed prior formations", () => {
  // 0–3s 一排；3–5s 走位；5–8s 2-1-2（10 fps）。
  const rowY = [860, 860, 860, 860, 860];
  const xY = [880, 840, 860, 840, 880];
  const detection = scene(8, (t) => XS.map((x, i) => [lerp(x, x + (i % 2 ? -400 : 400), (t - 3) / 2), lerp(rowY[i], xY[i], (t - 3) / 2)]));
  const run = fiveRunAt(detection, 10);
  assert.equal(run.segments.length, 2);
  const rebuilt = rebuildWithSwap(run, null, 5.5, 1, 5);
  assert.equal(rebuilt.segments.length, run.segments.length);
  assert.equal(rebuilt.segments[0].holdSource, run.segments[0].holdSource);
  assert.ok(Array.isArray(rebuilt.segments[0].positionFrameTimestamps));

  // 确认队形 1 后，对调时刻在队形 2 期间：队形 1 保持已确认且 reviewReasons 被清空。
  const withReason = {
    ...run,
    formations: run.formations.map((f, idx) => idx === 0
      ? { ...f, needsReview: false }
      : f),
    segments: run.segments.map((s, idx) => idx === 0
      ? { ...s, needsReview: true, reviewReasons: [{ kind: "posture" as const, dancerIds: [1] }] }
      : s),
  };
  const afterConfirmedSwap = rebuildWithSwap(withReason, null, 5.5, 1, 5);
  assert.equal(afterConfirmedSwap.formations[0].needsReview, false);
  assert.equal(afterConfirmedSwap.formations[0].reviewReasons, undefined);
});


// ---- 2026-11-29：队形准确度第 2 批（合并相邻几乎相同的队形 R-04 / R-11，测试 R-13） ----
import { neighbourMergeLocks } from "../src/cv/autoFormationAnalysis";

/** 0–3 秒站定；3–4.5 秒单号右、双号左各快步走开 160 px 再回来（不经任何站定）；4.5–8 秒再站定。changeAt 之后用 after 的站位。 */
function stepOutAndBack(before: number[], after: number[], afterXs: number[] = XS) {
  return scene(8, (t) => {
    const k = t > 3 && t < 4.5 ? Math.sin(Math.PI * (t - 3) / 1.5) : 0;
    const xs = t >= 3.75 ? afterXs : XS;
    const ys = t >= 3.75 ? after : before;
    return xs.map((x, i) => [x + (i % 2 ? -160 : 160) * k, ys[i]]);
  });
}

test("two adjacent nearly identical holds split by a quick step out and back are merged into one formation (R-04 / R-11)", () => {
  const row = [860, 860, 860, 860, 860];
  const run = fiveRunAt(stepOutAndBack(row, row), 10);
  assert.equal(run.segments.length, 1, `segments=${JSON.stringify(run.segments.map((s) => [s.startTime, s.endTime]))}`);
  assert.equal(run.formations.length, 1);
  assert.equal(run.formationTransitions.length, 0, "the merged pair leaves no transition between them");
  const seg = run.segments[0];
  assert.equal(seg.segmentId, "auto-segment-1");
  assert.equal(seg.linkedFormationId, "auto-form-1");
  assert.equal(run.formations[0].formationId, "auto-form-1");
  assert.ok(seg.startTime <= 0.1 && seg.endTime >= 7.8, `merged span ${seg.startTime}-${seg.endTime}`);
  assert.ok(seg.sourceFrameTimestamps.every((ts) => ts <= 3.3 || ts >= 4.2),
    "sourceFrameTimestamps is the union of both holds and leaves out the walk between them");
  assert.ok(seg.sourceFrameTimestamps.some((ts) => ts < 3) && seg.sourceFrameTimestamps.some((ts) => ts > 4.5));
  assert.ok((seg.positionFrameTimestamps ?? []).every((ts) => Math.abs(ts - seg.representativeTime) <= 0.6),
    "positions come from the steadier hold's own window, never averaged across the gap");
  assert.equal(run.formations[0].videoTime, seg.representativeTime);
  assert.equal(run.formations[0].name, "队形 1 · 一排");
});

test("a single row that turns into front-2 back-3 with nobody swapping order is not merged (row-structure lock)", () => {
  const row = [860, 860, 860, 860, 860];
  const twoThree = [860, 840, 840, 840, 860];
  const run = fiveRunAt(stepOutAndBack(row, twoThree), 10);
  assert.equal(run.segments.length, 2, `segments=${JSON.stringify(run.segments.map((s) => [s.startTime, s.endTime]))}`);
  assert.deepEqual(run.formations.map((formation) => formation.shapeRows), [[5], [2, 3]]);
  const locks = neighbourMergeLocks(run.segments[0], run.segments[1], run.frames);
  assert.ok(locks.includes("rows"), `locks=${locks.join(",")}`);
  assert.ok(!locks.includes("order"), `no dancer swapped left/right or front/back: locks=${locks.join(",")}`);
});

test("two holds whose front and back rows trade dancers are not merged (order lock)", () => {
  // 前排 1、5 → 前排 3、5：1 号退到后排、3 号走到前排（前后各 25 px，超过 DEPTH_MARGIN × 人高）。
  const before = [885, 860, 860, 860, 885];
  const after = [860, 860, 885, 860, 885];
  const run = fiveRunAt(stepOutAndBack(before, after), 10);
  assert.equal(run.segments.length, 2, `segments=${JSON.stringify(run.segments.map((s) => [s.startTime, s.endTime]))}`);
  // 2026-11-30 改（原两个都是 [2, 3]）：换人以后前排 3、5 号不在后排空隙里，摆成标准队形会左右颠倒或把靠后的人拉到前排 →
  // 自由队形（形状待确认）。这条测的是顺序锁。
  assert.deepEqual(run.formations.map((formation) => formation.shapeRows), [[2, 3], []]);
  const locks = neighbourMergeLocks(run.segments[0], run.segments[1], run.frames);
  assert.ok(locks.includes("order"), `locks=${locks.join(",")}`);
});

test("rebuildWithSwap after a merge yields the same merged formation (one assembly for both, R-06 / R-13)", () => {
  const row = [860, 860, 860, 860, 860];
  const run = fiveRunAt(stepOutAndBack(row, row), 10);
  const rebuilt = rebuildWithSwap(run, null, 0, 1, 5);
  assert.equal(rebuilt.segments.length, 1);
  assert.equal(rebuilt.formationTransitions.length, 0);
  assert.deepEqual(
    [rebuilt.segments[0].startTime, rebuilt.segments[0].endTime, rebuilt.segments[0].representativeTime],
    [run.segments[0].startTime, run.segments[0].endTime, run.segments[0].representativeTime],
  );
  assert.deepEqual(rebuilt.segments[0].sourceFrameTimestamps, run.segments[0].sourceFrameTimestamps);
  const before = new Map(run.formations[0].dancers.map((dancer) => [dancer.id, dancer]));
  const after = new Map(rebuilt.formations[0].dancers.map((dancer) => [dancer.id, dancer]));
  assert.deepEqual([after.get(1)!.x, after.get(5)!.x], [before.get(5)!.x, before.get(1)!.x], "only the numbers are swapped");

  // 从第 1 段中途对调时，后半两段仍经同一合并逻辑合成一段。
  const midSwap = rebuildWithSwap(run, null, 0.5, 1, 5);
  assert.equal(midSwap.segments.length, 1);
  assert.equal(midSwap.formationTransitions.length, 0);
});

test("mergeSimilarNeighbours skips stacks and merges before maxFormations truncation (R-04 / R-11)", () => {
  // 0–3s 一排；3–4.5s 快步出去再回来；4.5–7.5s 同一排（应与第 1 段合并）；7.5–9s 走到前 2 后 3；9–12s 站定前 2 后 3。
  const rowY = [860, 860, 860, 860, 860];
  const twoThreeY = [890, 830, 830, 830, 890];
  const detection = scene(12, (t) => {
    if (t < 7.5) {
      const k = t > 3 && t < 4.5 ? Math.sin(Math.PI * (t - 3) / 1.5) : 0;
      return XS.map((x, i) => [x + (i % 2 ? -160 : 160) * k, rowY[i]]);
    }
    const move = (t - 7.5) / 1.5;
    return XS.map((x, i) => [lerp(x, x + (i % 2 ? -120 : 120), move), lerp(rowY[i], twoThreeY[i], move)]);
  });
  // maxFormations = 2：合并发生在截断之前，因此前两段合为 1 段后仍保留第 3 段（共 2 个队形）。
  const run = buildAnchoredAnalysisRun({
    sampleFps: 10,
    maxFormations: 2,
    detection,
    inputUri: "file:///a.mov",
    expectedPeople: 5,
    labels: everyone(detection),
    anchorTimes: [0],
    usableClicks: [5],
    consistencyCuts: 0,
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
    tier: "fair",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
    calibration: null,
  });
  assert.equal(run.segments.length, 2, `segments=${JSON.stringify(run.segments.map((s) => [s.startTime, s.endTime]))}`);
  // 2026-12-02 恢复原断言 [[5], [2, 3]]（2026-11-30 曾改为 [[5], []]）：第二段后排 2 号被前排 1 号中度前景交叠（42.5%），
  // 第 3 步将中度交叠舞者纳入 SHAKY_WEIGHT (0.6) 降权后，第二段重新吸附为前 2 后 3（rows-2-3-wide）。这条测的是合并发生在截断之前。
  assert.deepEqual(run.formations.map((f) => f.shapeRows), [[5], [2, 3]]);
  assert.equal(run.formationTransitions.length, 1);

  // 纵队锁：任一段为纵队时必含 stack 锁。
  const stackLocks = neighbourMergeLocks(
    { ...run.segments[0], stacked: true, holdSource: "stack" },
    run.segments[1],
    run.frames,
  );
  assert.ok(stackLocks.includes("stack"), `expected stack lock, got ${stackLocks.join(",")}`);
});

test("graded shape skip: 1 occluded dancer stays regular via uncertain, while 2+ occluded dancers fall back to free (R-12)", () => {
  const buildWithOccluded = (occludedIndices: number[]) => {
    const detection = scene(4, () => XS.map((x) => [x, 860]));
    detection.frames.forEach((f) => {
      for (const idx of occludedIndices) {
        const target = f.detections[idx];
        f.detections.push({
          bbox: { x1: target.bbox.x1 - 5, y1: target.bbox.y1 + 10, x2: target.bbox.x2 + 5, y2: target.bbox.y2 + 20 },
          score: 0.9,
          footPoint: { x: target.footPoint.x, y: target.bbox.y2 + 20 },
          hist: null,
          valid: null,
        });
      }
    });
    const labels: IdentityLabel[] = detection.frames.flatMap((_f, pos) =>
      [0, 1, 2, 3, 4].map((det) => ({ pos, det, dancer: det + 1, source: "appearance" as const })),
    );
    return buildAnchoredAnalysisRun({
      sampleFps: 10,
      detection,
      inputUri: "file:///a.mov",
      expectedPeople: 5,
      labels,
      anchorTimes: [0],
      usableClicks: [5],
      consistencyCuts: 0,
      precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 },
      tier: "fair",
      targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })),
      calibration: null,
    });
  };
  // 5 人中仅 1 人被挡（确定 4 人 >= max(3, 4)）：仍归整为一排。
  const oneOccluded = buildWithOccluded([1]);
  assert.equal(oneOccluded.formations.length, 1);
  assert.equal(oneOccluded.formations[0].shape, "row");
  assert.ok(oneOccluded.formations[0].reviewReasons?.some((r) => r.kind === "occluded" && r.dancerIds.length === 1));

  // 2026-11-30 改（原：确定 3 人 < max(3, 4) 跳过归整、退回自由队形）：主人要求不再因为有把握的人少就整段不归整，
  // 被挡的人降权后照样吸附成一排。
  const twoOccluded = buildWithOccluded([1, 3]);
  assert.equal(twoOccluded.formations.length, 1);
  assert.equal(twoOccluded.formations[0].shape, "row");
  assert.equal(twoOccluded.formations[0].name, "队形 1 · 一排");
  assert.ok(twoOccluded.formations[0].reviewReasons?.some((r) => r.kind === "occluded" && r.dancerIds.length === 2));
});


// 主人 2026-11-30：小图要取「分得最开」的那一刻，不是最早的那一刻。
test("each dancer's picture comes from the naming moment where nobody overlaps them", () => {
  const detection = rowScene(12);
  const run = buildAnchoredAnalysisRun({ sampleFps: 1,
    detection, inputUri: "file:///a.mov", expectedPeople: 5, labels: everyone(detection), anchorTimes: [2, 8], usableClicks: [5, 5],
    consistencyCuts: 0, precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0 }, tier: "fair",
    targetPoints: [1, 2, 3, 4, 5].map((n) => ({ x: n / 6, y: 0.5 })), calibration: null,
  });
  // 2 秒那一刻 2 号贴到 3 号身上（框重叠）；8 秒大家分得开。
  const frames = run.frames.map((frame) => Math.abs(frame.timestamp - 2) >= 0.01 ? frame : {
    ...frame,
    persons: frame.persons.map((person) => {
      if (person.targetDancerId !== 2) return person;
      const three = frame.persons.find((item) => item.targetDancerId === 3)!;
      const shift = (three.bbox.x1 - person.bbox.x1) * 0.6;
      return { ...person, bbox: { ...person.bbox, x1: person.bbox.x1 + shift, x2: person.bbox.x2 + shift } };
    }),
  });
  const reference = buildDancerReference({ ...run, frames });
  assert.ok(reference);
  assert.equal(reference.dancerTimes[1], 8, "No. 2 is overlapped at 2 s, so 8 s is used");
  assert.equal(reference.dancerTimes[2], 8, "No. 3 is overlapped at 2 s too");
  assert.deepEqual(reference.times, [...new Set(reference.dancerTimes)].filter((t) => t !== null).sort((a, b) => (a as number) - (b as number)));
});

// ---- 盲审第九轮 1.1 / 1.4：改过号、加过人以后再「存此刻」 ----
import { buildReviewVideoLabels } from "../src/components/workflow/reviewVideoOverlay";
import { reviewIdentityFrames } from "../src/cv/unidentifiedHolds";

function borrowedDuringCrossing(variant: "clean" | "hidden" | "rival" | "same" | "anchor" | "third" | "weak") {
  const { detection, ...config } = interruptedBox("steady");
  const labels: IdentityLabel[] = [];
  for (const [pos, frame] of detection.frames.entries()) {
    const inside = pos === 15 || pos === 16;
    const x = 200 + 4 * pos;
    const box = (cx: number) => ({
      ...frame.detections[0], bbox: { x1:cx-40, x2:cx+40, y1:100, y2:400 }, footPoint:{ x:cx, y:400 },
      keypoints:["left_hip", "right_hip"].map((name,k) => ({ name, x:cx + (k ? 10 : -10), y:220,
        score:variant === "weak" && inside ? .2 : .98 })),
    });
    const id = inside && variant !== "clean" ? 2 : 1;
    frame.detections = [box(x),box(900 - pos)];
    labels.push({pos,det:0,dancer:id,source:"appearance"},{pos,det:1,dancer:3,source:"appearance"});
    if (inside && variant === "rival") frame.detections.push(box(x + 3));
    if (pos < 13 || pos > 18 || (variant === "same" && !inside)) {
      frame.detections.push(box(variant === "same" && pos <= 14 ? 260 : 670 + pos));
      labels.push({pos,det:2,dancer:2,source:"appearance"});
    }
  }
  const run = buildAnchoredAnalysisRun({ ...config, detection, labels, expectedPeople:3, usableClicks:[3],
    anchorTimes:variant === "anchor" ? [0,1.55] : [0], targetPoints:[{x:.2,y:.5},{x:.67,y:.5},{x:.9,y:.5}] });
  if (variant === "third") {
    const f = run.frames[15];
    const borrowed = f.persons.find(p => p.targetDancerId === 1)!;
    f.persons = f.persons.map(p => p === borrowed ? { ...p, ...f.detectionCandidates![1] } : p);
  }
  return run;
}

test("复核短时串号时，两侧本人正好只借到邻帧，只在当帧实框上给待核编号", () => {
  const run = borrowedDuringCrossing("hidden");
  const initial = structuredClone(run);
  const frames = reviewIdentityFrames(run);
  const dancers = [1,2,3].map(id => ({ id, name:String(id), trackId:"dancer-"+id, x:30*id, y:50 }));
  for (const i of [15,16]) {
    const original = run.frames[i].persons.find(p => p.targetDancerId === 2)!;
    assert.equal(original.identityConfidence,1);
    const video = buildReviewVideoLabels({frames, dancers, currentTime:run.frames[i].timestamp, sampleFps:10});
    assert.deepEqual(video.map(l=>l.dancerId),[1,3]);
    assert.equal(video[0].normalizedX,(200+4*i)/1000);
    assert.equal(video[0].suggested,true);
    assert.equal(video[1].suggested,undefined);
    assert.equal(frames[i].detectionCandidates,run.frames[i].detectionCandidates);
    assert.equal(frames[i].persons.find(p=>p.targetDancerId===3),run.frames[i].persons.find(p=>p.targetDancerId===3));
  }
  for (const [i,source] of [[13,12],[14,15],[17,16],[18,19]]) {
    const original = run.frames[i].persons.find(p=>p.targetDancerId===2)!;
    const sourcePerson = run.frames[source].persons.find(p=>p.targetDancerId===2)!;
    assert.equal(original.boxSource,"borrowed");
    assert.equal(sourcePerson.boxSource,"own");
    assert.deepEqual({ ...original, boxSource: "own" },sourcePerson);
    const remaining = frames[i].persons.find(p=>p.targetDancerId===2);
    if (source===15 || source===16) assert.equal(remaining,undefined,"相邻帧不应继续借出已否决的错号");
    else assert.equal(remaining,original,"从别的实框借来的同号应保留");
  }
  assert.deepEqual(run,initial);
  assert.deepEqual(reviewIdentityFrames(JSON.parse(JSON.stringify(run))),JSON.parse(JSON.stringify(frames)));
});

test("复核短时串号保留双方的真实框，空框被抢占、位置打平或只能单侧推断时不指派第二人", () => {
  for (const kind of ["free","contest","taken","oneSide","weakBox","missingThird","chain","chainRival"] as const) {
    const run = borrowedDuringCrossing("hidden");
    for (const i of [15,16]) {
      const f = run.frames[i];
      const other = run.frames[12].detectionCandidates![2];
      function shifted(dx: number) {
        return { ...other, bbox:{...other.bbox,x1:other.bbox.x1+dx,x2:other.bbox.x2+dx},
          keypoints:other.keypoints.map(k=>({...k,x:k.x+dx})), footPoint:{...other.footPoint,x:other.footPoint.x+dx} };
      }
      const candidate=shifted(i-12);
      if (kind==="weakBox") candidate.confidence=.31;
      f.detectionCandidates!.push(candidate);
      if (kind==="missingThird" || kind==="chain" || kind==="chainRival") {
        f.persons=f.persons.filter(p=>p.targetDancerId!==3);
        f.detectionCandidates!.splice(1,1);
      }
      if (i===15 && (kind==="chain" || kind==="chainRival")) {
        // 多人同时消失。只有两端之间连续可追溯到同一实框时，才足以补回第二人。
        for (const j of [13,14,17,18]) run.frames[j].detectionCandidates!.push(shifted(j-12));
        if (kind==="chainRival") run.frames[17].detectionCandidates!.push(shifted(6));
      }
      if (kind==="contest") f.detectionCandidates!.push(shifted(i-11));
      if (kind==="taken") {
        const otherPerson = f.persons.find(p=>p.targetDancerId===3)!;
        Object.assign(otherPerson,shifted(i-12));
      }
    }
    if (kind==="oneSide") {
      for (const f of run.frames.slice(19)) f.persons=f.persons.filter(p=>p.targetDancerId!==2);
    }
    const initial = structuredClone(run);
    const frames = reviewIdentityFrames(run);
    for (const i of [15,16]) {
      const people = frames[i].persons;
      const who = people.find(p=>p.targetDancerId===2);
      if (kind==="free" || kind==="chain") {
        assert.equal(who?.footPoint.x,670+i);
        assert.equal(who?.identityConfidence,.6);
        assert.equal(who?.needsReview,true);
        assert.equal(people.find(p=>p.targetDancerId===1)?.footPoint.x,200+4*i);
      } else if (kind==="oneSide") {
        assert.deepEqual(people,run.frames[i].persons);
      } else {
        assert.equal(who,undefined);
        assert.equal(people.find(p=>p.targetDancerId===3),run.frames[i].persons.find(p=>p.targetDancerId===3));
      }
      assert.equal(new Set(people.map(p=>p.trackId)).size,people.length);
    }
    assert.deepEqual(run,initial);
  }
});

test("复核短时串号按原始实框判断后套用手改，远处换号也不能撤掉本次纠错", () => {
  const original=borrowedDuringCrossing("hidden");
  const shown=reviewIdentityFrames(original);
  for (const time of [0,1.6,2.2]) {
    const run=structuredClone(original);
    const swap=(frames:typeof run.frames)=>frames.map(f=>({
      ...f, persons:f.persons.map(p=>{
        const id=p.targetDancerId!;
        if (f.timestamp<time || id===2) return p;
        const changed=id===1 ? 3 : 1;
        return {...p,targetDancerId:changed,trackId:"dancer-"+changed};
      }).sort((a,b)=>a.targetDancerId!-b.targetDancerId!),
    }));
    run.identity!.numberingBasis={labels:0,clicks:0};
    run.identity!.corrections=[{time,a:1,b:3}];
    run.frames=swap(run.frames);
    const saved=structuredClone(run);
    const fixed=reviewIdentityFrames(run);
    const expected=swap(shown);
    for (let i=14;i<=17;i++) assert.deepEqual(fixed[i].persons,expected[i].persons,"范围起点 "+time+" 第 "+i+" 帧");
    assert.deepEqual(run,saved);
  }
});

test("复核短时串号遇到第三人刚被挡住，单侧虽有互选也不能抢走更贴近第三人的实框", () => {
  for (const [end,inside] of [[14,15],[17,16]]) {
    const run = borrowedDuringCrossing("hidden");
    const f = run.frames[end];
    const third = f.persons.find(p=>p.targetDancerId===3)!;
    const incoming = run.frames[inside].detectionCandidates![0];
    const other = { ...incoming, confidence:.99 };
    f.detectionCandidates![1]=other;
    f.persons=f.persons.map(p=>p===third ? { ...p, ...other } : p);
    for (const i of [15,16]) {
      const frame=run.frames[i];
      frame.persons=frame.persons.filter(p=>p.targetDancerId!==3);
      frame.detectionCandidates!.splice(1,1);
    }
    const shown=reviewIdentityFrames(run);
    assert.deepEqual(shown.slice(14,18),run.frames.slice(14,18),"端点 "+end);
  }
});

test("复核短时串号不覆盖原人停留、真实竞争、人工点名、异人借框或弱髋", () => {
  for (const kind of ["clean","rival","same","anchor","third","weak"] as const) {
    const run = borrowedDuringCrossing(kind);
    const original = structuredClone(run.frames);
    const shown = reviewIdentityFrames(run);
    assert.deepEqual(shown.slice(13,19),original.slice(13,19),kind);
  }
});


/** 采用后的作品：队形、识别结果都在。 */
function adopted(run: ReturnType<typeof rowThenMoveThenTwoOneTwo>): ChoreographyState {
  return { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: run.formations }, autoAnalysis: { ...run, applicationStatus: "applied" } };
}

test("用全员已编号的此刻替换匿名卡，原问号不算额外舞者，手工增减和撤销都保留", () => {
  const run = rowThenMoveThenTwoOneTwo();
  const first = run.formations[0];
  const people = first.dancers.map(p => p.id >= 4
    ? { x: p.x, y: p.y, id: -p.id, name: "?", unidentified: true, identityConfidence: 0 }
    : p);
  const extra = { id: 6, name: "新人", x: 40, y: 30 };
  const target = { ...first, confirmed: true, needsReview: false, rawDancers: people,
    dancers: [...people.filter(p => p.id !== 3), extra] };
  const before = adopted({ ...run, formations: [target, run.formations[1]] });
  const plan = planMomentSave(before.autoAnalysis!, before.choreography.formations, null, 3, 0.5);
  assert.ok("kind" in plan && plan.kind === "replace");
  assert.deepEqual(plan.omitted, [3]);
  assert.deepEqual(plan.dancers.map(d => d.id).sort(), [1, 2, 4, 5, 6]);
  assert.deepEqual(plan.dancers.find(d => d.id === 6), extra);
  const preview = withFormationDancers(before.autoAnalysis!, first.formationId, plan.dancers);
  const applied = choreographyReducer(before, { type: "REFIT_FORMATIONS", payload: {
    patches: [{ formationId: first.formationId, dancers: plan.dancers }],
  } });
  const reopened = importProjectJSON(exportProjectJSON(applied, {} as never));
  assert.ok(reopened);
  for (const card of [preview.formations[0], applied.choreography.formations[0], reopened.formations[0]]) {
    assert.deepEqual(card.dancers.map(d => d.id).sort(), [1, 2, 4, 5, 6]);
    assert.equal(card.confirmed, undefined);
  }
  assert.deepEqual(reopened.formations[0].rawDancers, people);
  assert.deepEqual(choreographyReducer(applied, { type: "UNDO_FORMATION_EDIT" }).choreography.formations, before.choreography.formations);
});

test("编辑页「从此起对调编号」以后，删掉那个队形、再「存此刻」，编号还是对调过的；撤销一起回来", () => {
  const run = rowThenMoveThenTwoOneTwo();
  const last = run.formations[1];
  const swapped = choreographyReducer(adopted(run), { type: "SWAP_DANCERS_FROM", payload: { time: last.videoTime, a: 1, b: 5 } });
  const placeOf = (state: ChoreographyState, index: number, id: number) => state.choreography.formations[index].dancers.find((dancer) => dancer.id === id)!;
  assert.deepEqual([placeOf(swapped, 1, 1).x, placeOf(swapped, 1, 5).x], [last.dancers.find((d) => d.id === 5)!.x, last.dancers.find((d) => d.id === 1)!.x]);
  assert.equal(swapped.choreography.formations[0], run.formations[0], "前面的队形不动");
  assert.equal(swapped.autoAnalysis!.identity!.corrections.length, 1, "识别结果记下了这次对调");

  // 视频上的号：换之前的画面不变，换之后的 1、5 号对调。
  const labelled = (state: ChoreographyState, time: number, dancers = state.choreography.formations[state.choreography.formations.length - 1].dancers) =>
    Object.fromEntries(buildReviewVideoLabels({ frames: state.autoAnalysis!.frames, dancers, currentTime: time, sampleFps: run.sampleFps }).map((label) => [label.dancerId, Math.round(label.normalizedX * 100)]));
  const before = labelled(adopted(run), 14);
  const after = labelled(swapped, 14);
  assert.deepEqual([after[1], after[5], after[2]], [before[5], before[1], before[2]]);
  assert.deepEqual(labelled(swapped, 3, swapped.choreography.formations[0].dancers), labelled(adopted(run), 3, run.formations[0].dancers));

  // 删掉那个队形，视频上和新存的一刻里都还是对调过的号。
  const deleted = choreographyReducer(swapped, { type: "DELETE_FORMATION", payload: last.formationId });
  assert.deepEqual(labelled(deleted, 14, deleted.choreography.formations[0].dancers), after);
  const plan = planMomentSave(deleted.autoAnalysis!, deleted.choreography.formations, null, 14, 0.5);
  assert.ok("kind" in plan && plan.kind === "insert");
  if (!("kind" in plan) || plan.kind !== "insert") return;
  const x = (id: number) => plan.formation.dancers.find((dancer) => dancer.id === id)!.x;
  assert.ok(x(1) > 50 && x(5) < 50, `1 号在右、5 号在左，得到 ${x(1)} / ${x(5)}`);

  const undone = choreographyReducer(swapped, { type: "UNDO_FORMATION_EDIT" });
  assert.equal(undone.autoAnalysis!.identity!.corrections.length, 0);
  assert.deepEqual(labelled(undone, 14), before);
});

test("「从此起对调」以后只把一个队形换回来：这个队形的视频编号也回来，别的队形照旧", () => {
  const run = rowThenMoveThenTwoOneTwo();
  const last = run.formations[1];
  const swapped = choreographyReducer(adopted(run), { type: "SWAP_DANCERS_FROM", payload: { time: run.formations[0].videoTime, a: 1, b: 5 } });
  const back = choreographyReducer(swapped, { type: "SWAP_DANCERS_FROM", payload: { time: last.videoTime, a: 1, b: 5, formationId: last.formationId } });
  const placed = (dancers: Array<{ id: number; x: number; trackId?: string }>) => dancers.map((dancer) => [dancer.id, dancer.x, dancer.trackId]);
  assert.deepEqual(placed(back.choreography.formations[1].dancers), placed(last.dancers));
  assert.equal(back.choreography.formations[0], swapped.choreography.formations[0]);
  const idAt = (state: ChoreographyState, time: number) => state.autoAnalysis!.frames.find((frame) => Math.abs(frame.timestamp - time) < 0.06)!.persons
    .slice().sort((p, q) => p.bbox.x1 - q.bbox.x1).map((person) => person.targetDancerId);
  const swappedIds = (ids: Array<number | undefined>) => ids.map((id) => id === 1 ? 5 : id === 5 ? 1 : id);
  const [early, late] = [3, 14].map((time) => idAt(adopted(run), time));
  assert.deepEqual([idAt(swapped, 3), idAt(swapped, 14)], [swappedIds(early), swappedIds(late)]);
  assert.deepEqual([idAt(back, 3), idAt(back, 14)], [swappedIds(early), late]);
});

test("只有一个队形里「交换位置」：视频里谁是几号不变；其中一个是后来加的人时，识别结果不动", () => {
  const run = rowThenMoveThenTwoOneTwo();
  const last = run.formations[1];
  const moved = choreographyReducer(adopted(run), { type: "SWAP_DANCERS_FROM", payload: { time: last.videoTime, a: 1, b: 5, formationId: last.formationId } });
  assert.deepEqual(moved.autoAnalysis!.frames, run.frames);
  assert.deepEqual(moved.choreography.formations[1].dancers.map((dancer) => dancer.trackId), last.dancers.map((dancer) => dancer.trackId));
  const seven = { id: 7, name: "7", color: "#123456", x: 50, y: 20 };
  const withSeven = { ...run, formations: run.formations.map((formation) => ({ ...formation, dancers: [...formation.dancers, seven] })) };
  const other = choreographyReducer(adopted(withSeven), { type: "SWAP_DANCERS_FROM", payload: { time: last.videoTime, a: 1, b: 7 } });
  assert.deepEqual(other.autoAnalysis!.frames, run.frames);
  assert.equal(other.choreography.formations[1].dancers.find((dancer) => dancer.id === 7)!.x, last.dancers.find((dancer) => dancer.id === 1)!.x);
});

test("整支舞加过的人视频里没有，新存的一刻照旁边队形把他放进来，并报出来；只在一个队形里加的不带", () => {
  const run = rowThenMoveThenTwoOneTwo();
  const seven = (x: number, y: number) => ({ id: 7, name: "小七", color: "#123456", x, y });
  const [first, second] = run.formations;
  const everywhere = [{ ...first, dancers: [...first.dancers, seven(50, 20)] }, { ...second, dancers: [...second.dancers, seven(60, 25)] }];
  const plan = planMomentSave(run, everywhere, null, 8.2, 0.5);
  assert.ok("kind" in plan && plan.kind === "insert");
  if (!("kind" in plan) || plan.kind !== "insert") return;
  assert.deepEqual(plan.carried, [7]);
  assert.deepEqual(plan.formation.dancers.find((dancer) => dancer.id === 7), seven(50, 20));
  assert.equal(plan.formation.dancers.length, 6);
  assert.equal(plan.segment.dancers.length, 5, "识别到的站定段里没有他");
  // 前一个队形里他的位置这一刻站着别人：照后一个队形放。
  const taken = plan.formation.dancers[0];
  const crowded = planMomentSave(run, [{ ...first, dancers: [...first.dancers, seven(taken.x, taken.y)] }, everywhere[1]], null, 8.2, 0.5);
  assert.ok("kind" in crowded && crowded.kind === "insert" && crowded.formation.dancers.find((dancer) => dancer.id === 7)?.x === 60);
  const one = planMomentSave(run, [everywhere[0], second], null, 8.2, 0.5);
  assert.ok("kind" in one && one.kind === "insert" && one.carried.length === 0 && one.formation.dancers.length === 5);
});
