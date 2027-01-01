import test from "node:test";
import assert from "node:assert/strict";
import { assembleFormationRunFromFrames, buildAnchoredAnalysisRun } from "../src/cv/identityAnalysis";
import { buildFormationTimeline, stageAtTime } from "../src/cv/formationTimeline";
import { buildTrajectories, mirrorTrajectories, transitionKey } from "../src/cv/realTrajectories";
import { videoToStagePoint } from "../src/utils/stageCoords";
import { normalizeReviewReasons } from "../src/services/storedAnalysisNormalization";
import { addUnidentifiedHolds, reviewIdentityFrames } from "../src/cv/unidentifiedHolds";
import { continuityView } from "../src/cv/identityContinuity";
import { buildReviewVideoLabels } from "../src/components/workflow/reviewVideoOverlay";
import { mergeRebuiltKeepingEdits, rebuildWithSwap, swapDancersFrom, swapInFormation, withCorrection } from "../src/cv/runCorrections";
import { exportProjectJSON, importProjectJSON } from "../src/services/projectStorage";
import { dancerMoveText } from "../src/text/transitionText";
import { routeColorPicker, routeColorKey, ROUTE_COLOR_PALETTE } from "../src/utils/dancerAppearance";
import { choreographyReducer, initialChoreographyState } from "../src/state/ChoreographyContext";
import { refitAcrossFormations } from "../src/cv/formationRefit";
import { addOptions, refitWithVacancies } from "../src/cv/vacatedSpots";
import { planAddedFormation } from "../src/utils/addFormation";
import { summarizeCastChange, summarizeDancerMove, summarizeTransition } from "../src/cv/transitionSummary";
import type { AutoFormationAnalysisRun, IdentityRunMeta, NativePoseFrameDetection } from "../src/types/nativePose";

function replay(boxCount: number, labelled: number, enabled = true, stageWidth?: number, approach = false) {
  const frames: NativePoseFrameDetection[] = Array.from({ length: 36 }, (_, i) => {
    const boxes = Array.from({ length: boxCount }, (_, j) => ({
      confidence: 0.95, bbox: { x1: 25 + j * 100, y1: 10, x2: 75 + j * 100, y2: 190 },
      footPoint: { x: 50 + j * 100, y: 190 }, keypoints: [],
    }));
    if (approach) boxes.slice(0,2).forEach((box,j) => {
      const dx = (j ? -1 : 1) * i * 1.3;
      box.bbox.x1 += dx;
      box.bbox.x2 += dx;
      box.footPoint.x += dx;
    });
    return { timestamp: i / 10, needsReview: true, imageSize: { width: 500, height: 250 },
      rawDetectionCount: boxCount, detectionCount: boxCount, detectionCandidates: boxes,
      persons: boxes.slice(0, labelled).map((b,j) => ({ ...b, targetDancerId: j + 1,
        trackId: String(j+1), trackingState: "tracked", identityConfidence: 1, needsReview: false })) };
  });
  return assembleFormationRunFromFrames({ frames, expectedPeople: 4, sampleFps: 10, targetPoints: [],
    calibration: stageWidth === undefined ? null : { calibrated: true, sourceSize: { width: 500, height: 250 },
      corners: [{ x: 0, y: 0 }, { x: stageWidth, y: 0 }, { x: stageWidth, y: 250 }, { x: 0, y: 250 }] }, engine: "vision-2d", platform: "ios", model: "test", unidentifiedHolds: enabled });
}

function intermittent(runType = "observed", changeAnchor?: (frame: NativePoseFrameDetection) => void) {
  const frames: NativePoseFrameDetection[] = Array.from({length:36}, (_,i) => {
    const boxes = Array.from({length:6}, (_,j) => ({
      bbox:{x1:25+100*j, x2:75+100*j, y1:10,y2:190}, confidence:.95, footPoint:{x:50+100*j,y:190}, keypoints:[],
    }));
    const persons: NativePoseFrameDetection["persons"] = boxes.slice(0,5).map((b,k) => ({
      ...b,targetDancerId:k+1,trackId:String(k+1),trackingState:"tracked",identityConfidence:1,needsReview:false,
    }));
    if (runType==="swapped" && i%2) [persons[0].targetDancerId,persons[1].targetDancerId] = [2,1];
    if (i === 24 && runType === "unsure") persons[0].needsReview = true;
    if (i === 24 && runType === "weak") persons[0].identityConfidence = .5;
    if (i === 24 && runType === "conflict") persons[0].trackId = persons[1].trackId;
    if (i <= (runType==="one" ? 0 : 4) || i >= 21 && i <= 27) {
      const x = runType === "exposed" ? 650 : runType === "other" && i<5 ? 350 : 250;
      boxes.push({bbox:{x1:x-20,x2:x+20,y1:32,y2:145},confidence:i===24?.98:.9,footPoint:{x,y:145},keypoints:[]});
    }
    if (runType==="second" && i%6===1) boxes.pop();
    return {timestamp:i/10, imageSize:{width:750,height:250}, rawDetectionCount:boxes.length,detectionCount:boxes.length,
      detectionCandidates:boxes, persons,needsReview:true};
  });
  changeAnchor?.(frames[24]);
  const motion = new Map(frames.map(f => [f.timestamp,{hold:1,calmness:0,sway:runType!=="moving"}]));
  const base = replay(4,1);
  const later = runType === "insert" ? [false,true].map((nameEdited,i) => ({
    ...base.formations[0], formationId: "later-" + i, name: "队形 1 · 一排", videoTime: 7 + i, nameEdited: nameEdited ? true as const : undefined,
  })) : [];
  const run = {...base, frames, expectedPeople:7, segments:[], formations:later, formationTransitions:[]};
  const snapshot = structuredClone(frames);
  const out = addUnidentifiedHolds(run, null, 20, 1.5, motion);
  assert.deepEqual(frames,snapshot);
  return out;
}

test("已站定的后排被同一人间歇遮挡，两个独立全框片段支持一张匿名卡", () => {
  const out = intermittent();
  assert.equal(out.formations.length,1);
  const f = out.formations[0];
  assert.equal(f.videoTime,2.4);
  assert.equal(f.needsReview,true);
  assert.equal(f.dancers.filter(d=>d.unidentified).length,2);
  assert.deepEqual(f.reviewReasons,[{kind:"identity",dancerIds:[6,7],unidentifiedCount:2}]);
  assert.ok(f.rawDancers!.some(d=>d.unidentified && d.depthUncertain));
  assert.ok(out.frames.find(z=>z.timestamp===f.videoTime)!.detectionCandidates!.length===7);
});

test("旧档重算时不把偏离本人框的脚点投到别人的位置或舞台边缘", () => {
  const source = intermittent();
  const motion = new Map(source.frames.map(f => [f.timestamp, { hold: 1, calmness: 0, sway: true }]));
  const rebuild = (x: number) => {
    const frames = structuredClone(source.frames);
    frames[24].detectionCandidates![6].footPoint.x = x;
    const file = importProjectJSON(JSON.stringify({ version: 1, project: {}, formations: [],
      autoAnalysis: { ...source, applicationStatus: "applied", formations: [], segments: [], frames } }), "external");
    assert.ok(file && typeof file === "object" && file.autoAnalysis);
    return addUnidentifiedHolds(file.autoAnalysis, null, 20, 1.5, motion).formations;
  };
  assert.equal(rebuild(250).length, 1);
  for (const x of [-1, 700, 50000]) assert.equal(rebuild(x).length, 0, String(x));
});

test("匿名框缺失位置、不可见或坐标无效时跳过，不因损坏字段中断识别", () => {
  const invalid: Array<(f: NativePoseFrameDetection) => void> = [
    f => Reflect.deleteProperty(f.detectionCandidates![6], "footPoint"),
    f => Reflect.deleteProperty(f.detectionCandidates![6], "bbox"),
    f => Reflect.deleteProperty(f, "imageSize"),
    f => f.imageSize.width = Infinity,
    f => f.detectionCandidates![6].footPoint.x = NaN,
    f => f.detectionCandidates![6].bbox.y1 = NaN,
    f => f.detectionCandidates![6].footPoint.y = f.imageSize.height + 1,
  ];
  for (const change of invalid) assert.equal(intermittent("observed", change).formations.length, 0);
  const ordinary = replay(4, 1, false);
  for (const f of ordinary.frames) f.detectionCandidates![3].bbox = { x1: 325, x2: 375, y1: -50, y2: -5 };
  assert.equal(addUnidentifiedHolds(ordinary, null, 20, 1.5).formations.length, 0);
});

test("实测脚踝可略低于人框底边，仍在画面内就保留", () => {
  const seen = intermittent("observed", f => { f.detectionCandidates![6].footPoint.y += 2; });
  assert.equal(seen.formations[0].videoTime, 2.4);
  assert.equal(seen.formations[0].rawDancers!.filter(d => d.unidentified).length, 2);
});

for (const kind of ["weak","unsure","conflict"]) {
  test("间歇遮挡的代表帧编号不可信时跳过补卡，不跨过无效帧 " + kind, () => {
    assert.equal(intermittent(kind).formations.length,0);
  });
}

test("中间补出缺号卡时，后面的自动序号顺延，手改名称与关联 ID 保持不变", () => {
  const out = intermittent("insert");
  assert.equal(out.formations.length,3);
  assert.match(out.formations[0].name, /^队形 1 · /);
  assert.deepEqual(out.formations.slice(1).map(f => [f.name, f.formationId]), [
    ["队形 2 · 一排", "later-0"], ["队形 1 · 一排", "later-1"],
  ]);
});

test("孤立单帧、前景换人、未受遮挡、二次缺框、串号、未站定均不能拼接成匿名卡", () => {
  for (const type of ["one","other","exposed","second","swapped","moving"]) assert.equal(intermittent(type).formations.length,0,type);
});

test("站定的真实框够数可出匿名队形；缺框、多框或关闭开关均不新增", () => {
  const run = replay(4, 1);
  assert.equal(run.formations.length, 1);
  const card = run.formations[0];
  assert.equal(card.needsReview, true);
  assert.equal(card.dancers.find(d => !d.unidentified)?.trackId, "1");
  assert.deepEqual(normalizeReviewReasons(card.reviewReasons), [{ kind: "identity", dancerIds: [2,3,4], unidentifiedCount: 3 }]);
  for (const dancers of [card.dancers, card.rawDancers!]) {
    const unknown = dancers.filter(p => p.unidentified);
    assert.equal(unknown.length, 3);
    assert.ok(unknown.every(p => p.name === "?" && p.identityConfidence === 0 && !p.trackId));
  }
  assert.ok(run.frames.every(f => f.persons.length === 1));
  assert.equal(replay(3, 1).formations.length, 0);
  assert.equal(replay(5, 1).formations.length, 0);
  assert.equal(replay(4, 1, true, 300).formations.length, 0, "匿名框落在标定舞台外");
  assert.equal(replay(4, 1, true, 500).formations.length, 1);
  // 盲审第九轮 4.7：名字只有形状时，标题上没有第几个，英文界面照原样显示成「方阵」。
  assert.match(card.name, /^队形 1 · ./);
  assert.equal(replay(4, 1, false).formations.length, 0);
  assert.equal(replay(4, 0).formations[0].dancers.filter(p => p.unidentified).length, 4);
});

test("已编号框与匿名框持续相向移动时拒绝补卡", () => {
  assert.equal(replay(4, 1, true, undefined, true).formations.length, 0);
});

function missingAfterClick(): AutoFormationAnalysisRun {
  const base = replay(4, 1, false);
  const identity: IdentityRunMeta = {
    method: "anchored-offline-colour-v1", detectionSource: "native", detectionFps: 10,
    anchorTimes: [0.1], usableClicks: [1], clicks: [{ pts: 0.1, points: [{ dancer: 2, x: 0.3, y: 0.5 }] }],
    precheck: { S: null, C: 0, U: 0, X: 0, comparablePairs: 0, tier: "good" }, labelsBySource: {}, consistencyCuts: 0, corrections: [],
  };
  const frames = Array.from({ length: 41 }, (_, i) => {
    const frame = base.frames[0];
    const boxes = frame.detectionCandidates!.map(d => ({
      ...d, bbox: { ...d.bbox }, footPoint: { ...d.footPoint },
      keypoints: ["left_hip","right_hip","left_knee","right_knee","left_ankle","right_ankle"].map((name,k) => ({
        name, x: d.footPoint.x + (k % 2 ? 10 : -10) + (k >= 4 ? i % 3 : 0), y: 90 + 50 * Math.floor(k/2), score: 0.98,
      })),
    }));
    const persons = boxes.slice(0,i < 8 ? 2 : 1).map((d,j) => ({
      ...d, targetDancerId: j+1, trackId: "dancer-" + (j+1), trackingState: "tracked" as const,
      needsReview: false, identityConfidence: 1,
    }));
    return { ...frame, timestamp: i/10, detectionCandidates: boxes, persons };
  });
  return { ...base, identity, frames };
}

function continuousMissing() {
  const run = missingAfterClick();
  Object.assign(run.identity!, { tracking: "auto", anchorTimes: [9], clicks: [] });
  for (const [i,f] of run.frames.entries()) {
    f.persons = f.detectionCandidates!.flatMap((b,j) => {
      if (i >= 8 && j === 1 || i >= 16 && j === 3) return [];
      return [{ ...b, trackId: "dancer-" + (j+1), targetDancerId: j+1,
        identityConfidence: 1, trackingState: "tracked" as const, needsReview: false }];
    });
    f.needsReview = f.persons.length < 4;
  }
  return run;
}

function bracketedMissing(leftEnd = 13, rightStart = 28, rightEnd = 31) {
  const run = missingAfterClick();
  Object.assign(run.identity!, { tracking: "auto", colourCues: true,
    clicks: [{ pts: .1, points: [{ dancer: 1, x: .1, y: .5 }] }] });
  for (const [i, f] of run.frames.entries()) {
    f.persons = f.detectionCandidates!.flatMap((box, j) => {
      if (j === 1 && i < 34 || j === 3 && (i < 7 || i >= leftEnd && i < rightStart || i >= rightEnd)) return [];
      return [{ ...box, trackId: "dancer-" + (j + 1), targetDancerId: j + 1, trackingState: "tracked" as const,
        identityConfidence: j === 1 ? .8 : 1, needsReview: false }];
    });
    f.needsReview = true;
  }
  Object.assign(run.identity!, { reviewedExclusions: run.frames.slice(34).map(f => ({ time:f.timestamp, dancer:2, det:1 })) });
  return run;
}

test("两次独占实测夹住的缺号有另一段同号支撑，只在原卡原位给待核建议", () => {
  const run = bracketedMissing(), before = structuredClone(run);
  const prior = addUnidentifiedHolds({ ...run, identity: undefined }, null, 20, 1.5);
  const result = addUnidentifiedHolds(run, null, 20, 1.5);
  assert.equal(prior.formations.length, 1);
  assert.equal(result.formations.length, 1);
  const card = result.formations[0];
  assert.equal(card.videoTime, prior.formations[0].videoTime);
  assert.deepEqual(result.segments[0].sourceFrameTimestamps, prior.segments[0].sourceFrameTimestamps);
  for (const key of ["dancers", "rawDancers"] as const) {
    const actual = card[key]!;
    assert.deepEqual(actual.map(p => [p.x, p.y]), prior.formations[0][key]!.map(p => [p.x, p.y]));
    assert.deepEqual(actual.map(p => p.unidentified ? "?" : p.id), [1, 2, 3, "?"]);
    assert.equal(actual[1].identityConfidence, .6);
    assert.equal(actual[1].trackId, "dancer-2");
  }
  assert.equal(card.needsReview, true);
  const view = reviewIdentityFrames(result);
  const added = view[20].persons.find(p => p.targetDancerId === 2);
  assert.equal(added?.needsReview, true);
  assert.equal(added?.identityConfidence, .6);
  assert.deepEqual(added?.bbox, run.frames[20].detectionCandidates![1].bbox);
  assert.equal(view[20].persons.some(p => p.targetDancerId === 4), false);
  for (const i of [0, 6, 12, 28, 31, 33, 36]) assert.deepEqual(view[i], run.frames[i]);
  assert.deepEqual(run, before);
});

test("首次出卡就用经过清洗的合框边界，和存档重建用同一条待核证据", () => {
  // 左边不足排除法连续补号的长度，确保代表帧在两人同时缺号处。
  const run = bracketedMissing(10,27,32), { frames } = run;
  const detection = {
    source:"native" as const, engine:"coreml" as const, model:"pose", platform:"ios",
    detectionFps:10, durationSeconds:4.1, imageSize:frames[0].imageSize,
    frames:frames.map(f => ({ timestamp:f.timestamp, detections:f.detectionCandidates!.map(b =>
      ({ ...b, score:b.confidence, hist:null, valid:null })) })),
  };
  const labels = frames.flatMap((f,pos) => f.persons.map(p => {
    const det = p.targetDancerId! - 1;
    const ref = det === 1 && pos < 40;
    return { pos, det, dancer:det === 1 && pos === 40 ? 4 : det+1,
      source:ref ? "appearance" as const : "hard" as const, frameOnly:true as const,
      ...(ref ? { mergeTime:3.4, exclusionCore:true as const } : {}) };
  }));
  const input = { detection, expectedPeople:4, inputUri:"", labels, anchorTimes:[.1], usableClicks:[1],
    consistencyCuts:0, clicks:run.identity!.clicks, tracking:"auto" as const, tier:"good" as const,
    precheck:run.identity!.precheck, targetPoints:[], calibration:null,
    mergeEvents:[{time:4,dancers:[4,3,3]},{time:2,dancers:[2]}] };
  const direct = buildAnchoredAnalysisRun(input);
  assert.deepEqual(direct.identity?.mergeEvents,[{time:4,dancers:[3,4]}]);
  assert.equal(direct.identity?.reviewedExclusions?.length,6);
  const rebuilt = assembleFormationRunFromFrames({ ...direct, expectedPeople:4, targetPoints:[], calibration:null });
  assert.deepEqual(direct.formations,rebuilt.formations);
  assert.equal(direct.formations.length,1);
  assert.equal(direct.formations[0].videoTime,2);
  assert.equal(direct.formations[0].dancers.find(d => d.id === 2)?.identityConfidence,.6);
  assert.equal(direct.frames[20].persons.some(p => p.targetDancerId === 2),false);
  const unrelated = { ...input, mergeEvents:[{time:4,dancers:[1,3]}] };
  const wrongEvent = buildAnchoredAnalysisRun(unrelated);
  assert.equal(wrongEvent.formations[0]?.dancers.some(d => d.id === 2),false);
  // 仅改一帧，3 号仍有实框。以显示号向前借就会凭空多借一个 3 号，占用应留给缺号候选的位置。
  const sourceLabels = labels.map(({frameOnly,...label}) => label.det === 1 ? { ...label,frameOnly } : label);
  const renamed = sourceLabels.map(p => p.pos===20 && p.dancer===3 ? { ...p,dancer:2 } : p);
  const corrections = [{ time:2,a:2,b:3,endTime:2.1 }];
  const after = buildAnchoredAnalysisRun({ ...input, labels:renamed, corrections, sourceLabels });
  assert.deepEqual(after.identity?.numberingBasis,{labels:0,clicks:1});
  assert.deepEqual(after.frames[20].persons.map(p => p.targetDancerId),[1,2]);
  assert.equal(after.formations[0]?.dancers.find(d => d.id===3)?.identityConfidence,.6);
  assert.equal(continuityView(after).proposals.get(after.frames[20].detectionCandidates![1])?.targetDancerId,3);
  assert.equal(sourceLabels.find(p => p.pos===20 && p.det===2)?.dancer,3);
  const usedAsClick = buildAnchoredAnalysisRun({ ...input, labels:sourceLabels, corrections });
  assert.deepEqual(usedAsClick.identity?.numberingBasis,{labels:1,clicks:1});
  assert.deepEqual(usedAsClick.frames[20].persons.map(p => p.targetDancerId),[1,3]);
  assert.equal(continuityView(usedAsClick).proposals.get(usedAsClick.frames[20].detectionCandidates![1])?.targetDancerId,2);
});

test("待核缺号核实整段邻接证据，不把同源提示、远端争号或队友可排除的弱号当作佐证", () => {
  const cases: Record<string, (r: AutoFormationAnalysisRun) => void> = {
    noOrigin: r => { Object.assign(r.identity!, { reviewedExclusions: undefined }); },
    wrongBox: r => { Object.assign(r.identity!, { reviewedExclusions:
      r.frames.slice(34).map(f => ({ time:f.timestamp, dancer:2, det:0 })) }); },
    wrongID: r => { Object.assign(r.identity!, { reviewedExclusions:
      r.frames.slice(34).map(f => ({ time:f.timestamp, dancer:3, det:1 })) }); },
    rounding: r => { r.identity!.referenceTime = 1.95; },
    irregular: r => {
      for (const f of r.frames.slice(21,34)) f.timestamp += .03;
      r.identity!.clicks!.push({ pts: 2.065, points: [{ dancer: 2, x: .4, y: .5 }] });
    },
    hinted: r => { r.identity!.routeEvidence = r.frames.slice(34).map(f => ({ dancer: 2, time: f.timestamp, det: 1 })); },
    competing: r => {
      const end = r.frames[40];
      end.persons.push({ ...end.detectionCandidates![3], targetDancerId: 2, trackId: "dancer-2",
        trackingState: "tracked", identityConfidence: 1, needsReview: false });
    },
    beyond: r => { Object.assign(r.frames[40].persons.find(p => p.targetDancerId === 2)!,
      { targetDancerId: 4, trackId: "dancer-4" }); },
    notIndependent: r => {
      for (const f of r.frames.slice(34)) f.persons.push({ ...f.detectionCandidates![3],
        targetDancerId: 4, trackId: "dancer-4", trackingState: "tracked", identityConfidence: 1, needsReview: false });
    },
    differentSize: r => { r.frames[40].imageSize = { ...r.frames[40].imageSize, width: r.frames[40].imageSize.width + 10 }; },
  };
  for (const [name, alter] of Object.entries(cases)) {
    const r = bracketedMissing();
    alter(r);
    assert.equal(continuityView(r).proposals.has(r.frames[20].detectionCandidates![1]),false,name);
  }
  const r = bracketedMissing();
  cases.beyond(r);
  // 最后一帧在另一人合框处结束这段跟踪，不得借用合框后的证据，也不让合框后的冲突倒推回去。
  r.identity!.mergeEvents = [{ time:4, dancers:[3,4] }];
  assert.equal(continuityView(r).proposals.get(r.frames[20].detectionCandidates![1])?.targetDancerId,2);
});

test("无关对调和已经换回的区间不抹掉第三人的待核号，仍生效的相关对调隔断证据", () => {
  const before = bracketedMissing(), snapshot = structuredClone(before);
  const allowed = (r: AutoFormationAnalysisRun) =>
    continuityView(r).proposals.get(r.frames[20].detectionCandidates![1])?.targetDancerId;
  const swap = (r: AutoFormationAnalysisRun, a:number, b:number, start:number, end?:number) =>
    ({ ...r, identity:withCorrection(r.identity!, start,a,b,end), frames:swapDancersFrom(r.frames, start,a,b,end) });
  const other = swap(before,1,3,1.4,2.4);
  assert.equal(allowed(other),2);
  const active = swap(other,2,4,1.8,2.2);
  assert.equal(allowed(active),undefined);
  const pending = swap(active,1,3,2.1,2.8);
  const restored = swap(pending,4,2,1.8,2.2);
  assert.equal(allowed(restored),2);
  assert.equal(allowed(swap(restored,2,4,1.81,1.84)),undefined);
  const scoped = structuredClone(before);
  scoped.identity!.scopedSwaps = [{time:1.9,a:1,b:3,endTime:2.1}];
  assert.equal(allowed(scoped),2);
  assert.deepEqual(before,snapshot);
});

test("有实框的逐帧对调只改变待核候选的显示号，不能改早于起点的帧或拿改过的号作证", () => {
  const run = bracketedMissing(), snapshot = structuredClone(run);
  const swap = (r: AutoFormationAnalysisRun, a:number, b:number, start:number, end?:number) =>
    rebuildWithSwap(r,null,start,a,b,{endTime:end});
  const one = swap(run,2,3,2,2.1);
  const later = swap(run,2,4,2.8);
  const stacked = swap(one,1,3,1.9,2.1);
  const id = (r: AutoFormationAnalysisRun, i:number) =>
    continuityView(r).proposals.get(r.frames[i].detectionCandidates![1])?.targetDancerId;
  assert.deepEqual([19,20,21].map(i => id(one,i)),[2,3,2]);
  assert.deepEqual([19,20,21].map(i => id(stacked,i)),[2,1,2]);
  assert.equal(id(later,20),2);
  for (const r of [one,later,stacked]) {
    const frames = reviewIdentityFrames(r);
    for (let i=13; i<28; i++) {
      const ids = frames[i].persons.map(p => p.targetDancerId);
      assert.equal(new Set(ids).size,ids.length);
      const hint = frames[i].persons.find(p => p.targetDancerId === id(r,i));
      assert.equal(hint?.identityConfidence,.6);
      assert.equal(hint?.needsReview,true);
      assert.deepEqual(hint?.bbox,run.frames[i].detectionCandidates![1].bbox);
    }
  }
  assert.deepEqual(run,snapshot);
});

test("单卡对调保留原框建议，互换只在卡内生效，跨越该卡的全段对调遵守各自起止", () => {
  const run = addUnidentifiedHolds(bracketedMissing(),null,20,1.5);
  const card = run.formations[0], result = swapInFormation(run,card.formationId,2,3);
  const scope = result.identity?.scopedSwaps?.[0];
  assert.ok(scope);
  assert.deepEqual(scope,{time:0, a:2, b:3}); // 这张卡到最后一帧，记录无右端点。
  const hint = (r: AutoFormationAnalysisRun) => continuityView(r).proposals.get(r.frames[20].detectionCandidates![1]);
  assert.equal(hint(result)?.targetDancerId,3);
  assert.equal(hint(result)?.identityConfidence,.6);
  const next = { ...result, identity:withCorrection(result.identity!,1.9,1,3,2.5),
    frames:swapDancersFrom(result.frames,1.9,1,3,2.5) };
  assert.equal(hint(next)?.targetDancerId,1);
  assert.equal(hint(swapInFormation(result,card.formationId,3,2))?.targetDancerId,2);
  const conflict = structuredClone(result);
  conflict.identity!.mergeEvents = [{time:1.9,dancers:[2,4]}];
  assert.equal(hint(conflict),undefined);
  assert.equal(hint(run)?.targetDancerId,2);
});

test("从实名延伸的旧建议在用户实际对调后按原框换号，换回不丢号", () => {
  const run = continuousMissing();
  const brief = (r: AutoFormationAnalysisRun) => [...continuityView(r).proposals].map(([b,p]) =>
    [r.frames.findIndex(f => f.detectionCandidates!.includes(b)),p.targetDancerId,p.identityConfidence]);
  const prior = brief(run);
  assert.ok(prior.length>10);
  const change = rebuildWithSwap(run,null,1.7,2,3,{endTime:2.1});
  assert.notEqual(change,run);
  assert.deepEqual(brief(change),prior.map(([i,id,c]) => [i,i!>=17&&i!<21?3:id,c]));
  const reverse = rebuildWithSwap(change,null,1.7,3,2,{endTime:2.1});
  assert.deepEqual(brief(reverse),prior);
  assert.deepEqual(brief(run),prior);
});

test("只改当前卡后补点名，代表帧两人都不在逐帧名单也要提示核对，保留摆位并撤下已确认", () => {
  const r = addUnidentifiedHolds(bracketedMissing(),null,20,1.5);
  const original = r.formations[0];
  // 两人都在画面里，但此时一个低置信，另一个仅有匿名站位。手工给另一个位置定号。
  const fill = (d: typeof original.dancers[number]) => d.unidentified ?
    { ...d,id:4,trackId:"dancer-4",unidentified:undefined,identityConfidence:.6 } : d;
  const card = { ...original, dancers:original.dancers.map(fill),rawDancers:original.rawDancers!.map(fill) };
  const base = { ...r, formations:[card] };
  const edited = swapInFormation(base,card.formationId,2,4);
  const confirmed = { ...edited.formations[0],confirmed:true,isManuallyEdited:true,needsReview:false };
  const current = { formations:[confirmed],transitions:edited.formationTransitions };
  const rebuilt = mergeRebuiltKeepingEdits(edited,base,current,0,{countChangedConfirmed:true});
  const after = rebuilt.formations[0];
  assert.deepEqual(after.dancers,confirmed.dancers);
  assert.notEqual(after.confirmed,true);
  assert.equal(after.needsReview,true);
  assert.equal(rebuilt.keptManual,1);
  assert.deepEqual(after.reviewReasons?.find(r => r.kind==="renumbered")?.dancerIds,[2,4]);
  assert.equal(rebuilt.analysis.identity?.scopedSwaps,undefined);
  const unchanged = mergeRebuiltKeepingEdits(edited,edited,current,0,{countChangedConfirmed:true});
  assert.equal(unchanged.formations[0].confirmed,true);
  assert.equal(unchanged.keptManual,0);
  // 旧项目没有来源记录，不能为它猜测原实名。但重做后已有视频建议，必须提醒检查原手改。
  const legacy = structuredClone(edited);
  delete legacy.identity!.numberingBasis;
  const prior = mergeRebuiltKeepingEdits(legacy,base,current,0,{countChangedConfirmed:true});
  assert.notEqual(prior.formations[0].confirmed,true);
  assert.equal(prior.formations[0].needsReview,true);
  assert.deepEqual(prior.formations[0].dancers,confirmed.dancers);
  assert.ok(prior.formations[0].reviewReasons?.some(e => e.kind==="renumbered" && e.dancerIds?.includes(2)));
  const silent = { ...base, identity:{ ...base.identity!,reviewedExclusions:undefined } };
  assert.equal(mergeRebuiltKeepingEdits(legacy,silent,current,0,{countChangedConfirmed:true}).keptManual,0);
});

test("改号同步复核框的显示编号，区间右端不动，反向对调后还原", () => {
  const r = bracketedMissing(), meta = r.identity!, snapshot = structuredClone(meta);
  const changed = withCorrection(meta,3.5,2,4,3.8);
  assert.deepEqual(changed.reviewedExclusions!.map(e => e.dancer),[2,4,4,4,2,2,2]);
  assert.deepEqual(withCorrection(changed,3.5,2,4,3.8).reviewedExclusions,meta.reviewedExclusions);
  assert.deepEqual(meta,snapshot);
});

test("队友连续认错、只有旧猜号或两边任一证据断开，都不靠空位递推", () => {
  const cases: Record<string, (r: AutoFormationAnalysisRun) => void> = {
    guessed: r => { for (const f of r.frames.slice(34)) f.persons.find(p => p.targetDancerId === 2)!.identityConfidence = .6; },
    borrowed: r => { for (const f of r.frames.slice(34)) f.persons.find(p => p.targetDancerId === 2)!.confidence = .9; },
    wrong: r => { for (const f of r.frames.slice(34)) Object.assign(f.persons.find(p => p.targetDancerId === 2)!,
      { targetDancerId: 4, trackId: "dancer-4" }); },
    extra: r => { r.frames[29].rawDetectionCount = 5; },
    weak: r => { r.frames[29].persons[0].identityConfidence = .6; },
    absent: r => { r.frames[18].detectionCandidates!.splice(1, 1); },
    duplicate: r => { const f = r.frames[18]; f.detectionCandidates!.push(structuredClone(f.detectionCandidates![1])); },
    cut: r => { r.frames.splice(24, 1); },
    manual: r => { r.identity!.corrections = [{ time: 1.5, a: 2, b: 4 }]; },
    scoped: r => { r.identity!.scopedSwaps = [{ time: 3.1, a: 1, b: 2, endTime: 3.2 }]; },
    merged: r => { r.identity!.mergeEvents = [{ time: 1.7, dancers: [2, 3] }]; },
    clicked: r => { r.identity!.clicks!.push({ pts: 2.1, points: [{ dancer: 2, x: .8, y: .5 }] }); },
    removed: r => { r.identity!.removedSpans = [{ start: 1.7, end: 1.8 }]; },
    legacy: r => { delete r.identity!.clicks; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    const run = bracketedMissing();
    mutate(run);
    const f = run.frames.find(frame => frame.timestamp === 2)!;
    assert.equal(continuityView(run).proposals.has(f.detectionCandidates![1]), false, name);
  }
});

test("强实名之后整组能独立排除同一人，连续髋轨迹只补待核候选，保持切段与其余编号", () => {
  const run = continuousMissing(), snapshot = structuredClone(run);
  const old = addUnidentifiedHolds({ ...run, identity: undefined }, null, 20, 1.5);
  const result = addUnidentifiedHolds(run, null, 20, 1.5);
  const card = result.formations[0];
  assert.ok(card);
  assert.equal(card.videoTime, old.formations[0].videoTime);
  assert.deepEqual(result.segments[0].sourceFrameTimestamps, old.segments[0].sourceFrameTimestamps);
  assert.deepEqual(card.dancers.map(p => [p.x, p.y]), old.formations[0].dancers.map(p => [p.x, p.y]));
  assert.deepEqual(card.dancers.map(p => p.unidentified ? "?" : p.id), [1,2,3,"?"]);
  assert.equal(card.dancers[1].identityConfidence, .6);
  assert.equal(card.dancers[1].trackId, "dancer-2");
  assert.equal(card.needsReview, true);
  assert.deepEqual(card.reviewReasons, [{ kind: "identity", dancerIds: [2,4], unidentifiedCount: 1 }]);
  assert.equal(result.frames, run.frames);
  assert.deepEqual(run,snapshot);
});

test("已有同号推断只在对照层提示待核，保留本人实测支撑脚", () => {
  const run = continuousMissing();
  const f = run.frames[9], box = f.detectionCandidates![1];
  const person = { ...box, targetDancerId: 2, trackId: "dancer-2", identityConfidence: .6,
    footPoint: { x: 140, y: 184 }, trackingState: "tracked" as const, needsReview: false };
  f.persons.push(person);
  const { frames, proposals } = continuityView(run);
  assert.deepEqual(proposals.get(box), { ...person, needsReview: true });
  assert.deepEqual(frames[9].persons.find(p => p.targetDancerId === 2)?.footPoint, person.footPoint);
  assert.equal(person.needsReview, false);
});

test("连续轨迹不能拿弱号、额外人或借框当作全员独立见证，也不接过竞争、删段和点名", () => {
  const cases: Record<string,(run: AutoFormationAnalysisRun) => void> = {
    competitor: r => {
      const f = r.frames[18];
      f.detectionCandidates!.push(structuredClone(f.detectionCandidates![1]));
    },
    weak: r => { for (const f of r.frames.slice(8,16)) f.persons[1].identityConfidence = .6; },
    borrowed: r => { for (const f of r.frames.slice(8,16)) f.persons[1].confidence = .94; },
    extra: r => { for (const f of r.frames.slice(8,16)) f.rawDetectionCount = 5; },
    missing: r => { r.frames.splice(18,1); },
    first: r => { for (const f of r.frames.slice(0,4)) f.persons[1].identityConfidence = .6; },
    conflicting: r => { r.frames[35].persons.push({ ...r.frames[35].detectionCandidates![1],
      targetDancerId: 4, trackId: "dancer-4", trackingState: "tracked", identityConfidence: 1, needsReview: false }); },
    clicked: r => { r.identity!.clicks = [{ pts: .3, points: [{ dancer: 2, x: .9, y: .5 }] }]; },
    borrowedClick: r => {
      r.frames[18].persons.push({ ...r.frames[0].persons[1], confidence: .92 });
      r.identity!.clicks = [{ pts: 1.8, points: [{ dancer: 2, x: .7, y: .5 }] }];
    },
    manual: r => { r.identity!.corrections = [{ time: 1.7, a: 2, b: 3 }]; },
    scoped: r => { r.identity!.scopedSwaps = [{ time: 2.3, endTime: 2.5, a: 2, b: 3 }]; },
    removed: r => { r.identity!.removedSpans = [{ start: .6, end: .9 }]; },
    conservative: r => { r.identity!.tracking = "conservative"; },
  };
  for (const [name,change] of Object.entries(cases)) {
    const run = continuousMissing();
    change(run);
    assert.equal(continuityView(run).proposals.get(run.frames[22].detectionCandidates![1]), undefined, name);
  }
});

test("两个独立名单窗口夹住的孤立弱号仍要核对邻帧原框、属主改号和并框", () => {
  const setup = () => {
    const run = continuousMissing();
    const f = run.frames[20];
    f.persons.push({ ...f.detectionCandidates![1], targetDancerId: 4, trackId: "dancer-4",
      identityConfidence: .8, trackingState: "tracked", needsReview: false });
    f.detectionCandidates!.pop();
    f.rawDetectionCount = f.detectionCount = 3;
    for (const g of run.frames.slice(21,27)) g.persons.push({ ...g.detectionCandidates![3],
      targetDancerId: 4, trackId: "dancer-4", identityConfidence: 1, trackingState: "tracked", needsReview: false });
    return run;
  };
  const run = setup();
  const candidate = continuityView(run).frames[20].persons.find(p => p.targetDancerId === 2);
  assert.equal(candidate?.identityConfidence,.6);
  assert.equal(candidate?.needsReview,true);
  assert.equal(run.frames[20].persons[2].targetDancerId,4);
  for (const change of [
    (r: AutoFormationAnalysisRun) => { r.identity!.corrections = [{ time: 1.9, a: 4, b: 3 }]; },
    (r: AutoFormationAnalysisRun) => { r.identity!.scopedSwaps = [{ time: 1.9, a: 4, b: 3, endTime: 2.1 }]; },
    (r: AutoFormationAnalysisRun) => { r.identity!.mergeEvents = [{ time: 2, dancers: [4,3] }]; },
    (r: AutoFormationAnalysisRun) => { r.frames[20].persons[2].identityConfidence = 1; },
    (r: AutoFormationAnalysisRun) => { r.frames[21].detectionCandidates![1].bbox.x2 += 25; },
    (r: AutoFormationAnalysisRun) => { for (const f of r.frames.slice(23,27)) f.persons.pop(); },
  ]) {
    const changed = setup();
    change(changed);
    assert.equal(continuityView(changed).frames[20].persons.some(p => p.targetDancerId === 2), false);
  }
});

test("复用同一候选对象的两帧不能串用建议，另一段的强实名必须保留", () => {
  const run = continuousMissing();
  run.frames[28].detectionCandidates![1].keypoints[0].score = .1;
  const box = run.frames[20].detectionCandidates![1], later = run.frames[37];
  later.detectionCandidates![1] = box;
  later.persons.push({ ...box, targetDancerId: 4, trackId: "dancer-4",
    trackingState: "tracked", identityConfidence: 1, needsReview: false });
  const view = continuityView(run);
  assert.equal(view.frames[37],later);
  assert.equal(view.proposals.has(box),false);
  assert.equal(view.proposals.get(run.frames[19].detectionCandidates![1])?.targetDancerId,2);
});

function crossingGap() {
  const run = continuousMissing();
  run.frames = run.frames.slice(0,16);
  for (const [i,f] of run.frames.entries()) {
    const b = f.detectionCandidates![1], dx = (i-7)*5;
    b.bbox.x1 += dx; b.bbox.x2 += dx; b.footPoint.x += dx;
    for (const p of b.keypoints) p.x += dx;
    if (i >= 6) f.persons = f.persons.filter(p => p.targetDancerId !== 2 && p.targetDancerId !== 4);
    if (i === 6 || i === 7) {
      f.detectionCandidates!.splice(1,1);
      f.rawDetectionCount = f.detectionCount = 3;
    }
  }
  return run;
}

function interruptedTrack() {
  const run = crossingGap();
  // 末次完整实名在 .3。接着实框仍向右，画面保留了 .3 的借框，再遮挡。
  for (const f of run.frames.slice(4,6)) f.persons[1] = structuredClone(run.frames[3].persons[1]);
  // 重现第一帧框本身较弱，两髋仍清晰。不得给这帧或前面的空档编号。
  run.frames[8].detectionCandidates![1].confidence = .7;
  return run;
}

test("短遮挡两侧用实框的运动核验，借框和较弱的过渡框都不能自己获号", () => {
  for (const keepBorrowed of [false,true]) {
    const run = interruptedTrack();
    if (!keepBorrowed) for (const f of run.frames.slice(4,6)) f.persons.splice(1,1);
    const saved = structuredClone(run);
    const view = continuityView(run);
    assert.equal(view.proposals.size,7);
    for (const [i, frame] of run.frames.entries()) {
      if (i < 9) { assert.equal(view.frames[i],frame); continue; }
      const p = view.proposals.get(frame.detectionCandidates![1]);
      assert.equal(p?.targetDancerId,2);
      assert.equal(p?.identityConfidence,.6);
      assert.equal(p?.needsReview,true);
    }
    assert.deepEqual(run,saved);
  }
});

test("短遮挡不能用来源不明的借框、弱髋、重叠竞争或手改跨过去", () => {
  const cases: Record<string,(r: AutoFormationAnalysisRun) => void> = {
    shifted: r => { r.frames[4].persons[1].bbox.x1 += 1; },
    changedFoot: r => { r.frames[4].persons[1].footPoint.x += 1; },
    weakPrior: r => { r.frames[1].persons[1].needsReview = true; },
    occupied: r => { r.frames[4].persons.push({ ...r.frames[4].detectionCandidates![1], targetDancerId: 4,
      trackId: "dancer-4", identityConfidence: 1, trackingState: "tracked", needsReview: false }); },
    weakHip: r => { r.frames[8].detectionCandidates![1].keypoints.find(p => p.name === "left_hip")!.score = .5; },
    another: r => { r.frames[8].detectionCandidates!.push(structuredClone(r.frames[8].detectionCandidates![1])); },
    missing: r => { r.frames[8].rawDetectionCount = 5; },
    manual: r => { r.identity!.corrections = [{ time: .4, a: 2, b: 3 }]; },
    clicked: r => { r.identity!.anchorTimes = [.4]; },
    secondWeak: r => { r.frames[9].detectionCandidates![1].confidence = .7; },
  };
  for (const [name,edit] of Object.entries(cases)) {
    const run = interruptedTrack();
    edit(run);
    assert.equal(continuityView(run).proposals.size,0,name);
  }
});

test("前后两侧各自运动方向和速度都指向同一实框，只在露出后给待核建议", () => {
  const run = crossingGap(), snapshot = structuredClone(run);
  const view = continuityView(run);
  assert.equal(view.proposals.size,8);
  for (const [i,f] of view.frames.entries()) {
    if (i < 8) { assert.equal(f,run.frames[i]); continue; }
    const p = f.persons.find(d => d.targetDancerId === 2)!;
    assert.equal(p.identityConfidence,.6);
    assert.equal(p.needsReview,true);
    assert.equal(p.bbox,run.frames[i].detectionCandidates![1].bbox);
  }
  assert.deepEqual(run,snapshot);
});

test("短遮挡后再次两框并成一框时停在合并之前，旁人单独离开不影响建议", () => {
  for (const close of [false,true]) {
    const run = crossingGap();
    const other = run.frames[11].detectionCandidates![3];
    if (close) {
      other.bbox.x1 -= 158; other.bbox.x2 -= 158; other.footPoint.x -= 158;
      for (const p of other.keypoints) p.x -= 158;
    }
    for (const f of run.frames.slice(12)) {
      f.detectionCandidates!.pop();
      f.detectionCount = f.rawDetectionCount = 3;
    }
    const view = continuityView(run);
    assert.equal(view.proposals.size,close ? 4 : 8);
    assert.equal(view.proposals.get(run.frames[11].detectionCandidates![1])?.targetDancerId,2);
    assert.equal(view.proposals.has(run.frames[12].detectionCandidates![1]),!close);
  }
});

test("短洞补号拒绝反向、竞争、点名、手改、原框不足、借用的起点和后续异号", () => {
  const cases: Record<string,(r: AutoFormationAnalysisRun) => void> = {
    reversal: r => { const f = r.frames[11]; f.detectionCandidates![1] = structuredClone(r.frames[8].detectionCandidates![1]); },
    dirty: r => { r.frames[4].persons[1].needsReview = true; },
    borrow: r => { r.frames[5].persons[1].confidence -= .01; },
    click: r => { r.identity!.clicks = [{ pts: .7, points: [{ dancer: 4, x: .3, y: .3 }] }]; },
    manual: r => { r.identity!.corrections = [{ time: .6, a: 2, b: 4 }]; },
    shorter: r => { r.frames.splice(11); },
    blank: r => { r.frames[6].detectionCandidates = []; },
    extra: r => { const f = r.frames[8]; f.detectionCandidates!.push(structuredClone(f.detectionCandidates![1])); },
    sparse: r => { for (const f of r.frames.slice(8)) f.detectionCandidates!.pop(); },
    late: r => { for (const f of r.frames.slice(8,11)) {
      f.detectionCandidates!.pop();
      f.detectionCount = f.rawDetectionCount = 3;
    } },
    dispute: r => { r.frames[14].persons.push({ ...r.frames[14].detectionCandidates![1], targetDancerId: 4, trackId: "dancer-4",
      identityConfidence: 1, trackingState: "tracked", needsReview: false }); },
  };
  for (const [name,edit] of Object.entries(cases)) {
    const run = crossingGap();
    edit(run);
    assert.equal(continuityView(run).proposals.size,0,name);
  }
});

test("失跟卡上有独立连续实框支持本人位置时才亮起候选号，镜像同步，卡片和原始站位不改", () => {
  const run = continuousMissing(), example = replay(4,2);
  const point = videoToStagePoint(150,190,500,250,null);
  const dancers = example.formations[0].dancers.map(p => p.id !== 2 ? p : {
    ...p, ...point, trackId: "dancer-2", identityConfidence: 0, trackingState: "lost" as const,
  });
  const card = { ...example.formations[0], videoTime: 2, dancers, rawDancers: dancers };
  run.formations = [card];
  run.segments = [{ ...example.segments[0], startTime: .4, endTime: 3.5, representativeTime: 2, dancers }];
  const saved = structuredClone(run);
  const timeline = buildFormationTimeline([card],run.segments);
  const paths = buildTrajectories(run,[card],null,{ followVideo: true, ground: null });
  const at = (t: number, map = paths) => stageAtTime(timeline,t,map).dancers.find(p => p.id === 2)!;
  assert.equal(at(.6).trackingState,"lost");
  assert.equal(at(2).trackingState,"tracked");
  assert.equal(at(2).identityConfidence,.6);
  assert.equal(at(2).x,point.x);
  assert.equal(at(2,mirrorTrajectories(paths,true)).identityConfidence,.6);
  assert.equal(at(2,buildTrajectories(run,[card],null,{ ground: null })).trackingState,"lost");
  assert.equal(at(2,buildTrajectories(run,[{ ...card, isManuallyEdited:true }],null,{ followVideo: true, ground: null })).trackingState,"lost");
  assert.deepEqual(run,saved);
});

test("点名后实测框一直独占且只有编号中断，代表帧可标待核候选，不回写视频也不挪其他匿名位", () => {
  const run = missingAfterClick();
  const before = JSON.stringify(run);
  const old = addUnidentifiedHolds({ ...run, identity: undefined }, null, 20, 1.5).formations[0];
  const result = addUnidentifiedHolds(run, null, 20, 1.5);
  const card = result.formations[0], segment = result.segments[0];
  assert.equal(card.videoTime, 2);
  assert.equal(card.dancers[1].id, 2);
  assert.equal(result.frames, run.frames);
  assert.equal(JSON.stringify(run), before);
  assert.equal(card.needsReview, true);
  assert.ok(segment.needsReview && segment.lowConfidence);
  assert.deepEqual(card.reviewReasons, [{ kind: "identity", dancerIds: [2,3,4], unidentifiedCount: 2 }]);
  assert.deepEqual(segment.reviewReasons, card.reviewReasons);
  for (const points of [card.rawDancers!, card.dancers, segment.dancers]) {
    assert.deepEqual(points.map(d => d.id), [1,2,...old.dancers.slice(2).map(d => d.id)]);
    assert.equal(points[1].name, "2");
    assert.equal(points[1].identityConfidence, 0.6);
    assert.equal(points[1].trackId, "dancer-2");
    assert.ok(!points[1].unidentified);
    assert.ok(points.slice(2).every(d => d.unidentified && d.name === "?"));
  }
  assert.deepEqual(card.dancers.map(d=>[d.x,d.y]), old.dancers.map(d=>[d.x,d.y]));
  const opened = importProjectJSON(JSON.stringify({ version: 1, project: {}, formations: [card],
    autoAnalysis: { ...result, applicationStatus: "applied" } }))!;
  assert.deepEqual(opened.formations[0].dancers.map(d=>d.id), card.dancers.map(d=>d.id));
  assert.deepEqual(opened.autoAnalysis!.segments[0].reviewReasons, card.reviewReasons);
});

test("卡片沿用点名的待核号只在同一个人持续有实框的站定段贴牌，不写回原轨", () => {
  const raw = missingAfterClick();
  raw.identity!.tracking = "auto";
  const run = addUnidentifiedHolds(raw,null,20,1.5);
  const card = run.formations[0];
  const before = structuredClone(run);
  const frames = reviewIdentityFrames(run);
  const at = (currentTime: number) => buildReviewVideoLabels({ frames, currentTime, dancers: card.dancers,
    sampleFps: run.sampleFps }).filter(p => p.dancerId === 2);
  for (const time of [1.9,2,2.1]) {
    assert.equal(at(time).length,1);
    assert.equal(at(time)[0].normalizedX,.3);
    assert.equal(at(time)[0].suggested,true);
  }
  assert.deepEqual(at(4),[]);
  assert.equal(at(.1)[0].suggested,undefined);
  assert.deepEqual(run,before);
  assert.equal(continuityView(run).proposals.size,0);
});

test("人工修改、时段改变、独占证据消失和已有编号不能被点名候选覆盖", () => {
  const raw = missingAfterClick();
  raw.identity!.tracking = "auto";
  const run = addUnidentifiedHolds(raw,null,20,1.5);
  const card = run.formations[0], original = continuityView(run).frames;
  assert.equal(reviewIdentityFrames(run,[]),original);
  for (const edit of [{ isManuallyEdited:true },{ needsReview:false },{ startTime:1.1 },
    { dancers:card.dancers.map(p => p.id === 2 ? { ...p,trackId:"changed" } : p) }]) {
    assert.equal(reviewIdentityFrames(run,[{ ...card,...edit }]),original);
  }
  for (const mutate of [
    (r: AutoFormationAnalysisRun) => r.identity!.removedSpans = [{ start:.3,end:.8 }],
    (r: AutoFormationAnalysisRun) => r.frames[15].detectionCandidates![1].confidence = .3,
    (r: AutoFormationAnalysisRun) => r.frames[18].persons[0].targetDancerId = 2,
    (r: AutoFormationAnalysisRun) => r.identity!.clicks![0].points[0].x = .9,
  ]) {
    const changed = structuredClone(run);
    mutate(changed);
    assert.equal(reviewIdentityFrames(changed),continuityView(changed).frames);
  }
  const after = structuredClone(run);
  after.frames[22].detectionCandidates![1].confidence = .3;
  const display = reviewIdentityFrames(after);
  assert.equal(display[20].persons.length,2);
  assert.equal(display[22].persons.length,1);
  assert.equal(display[23].persons.length,1);
});

test("删除无关段落不让其余卡漏牌，删除点名至卡片间的证据则不能跨段贴牌", () => {
  const raw = missingAfterClick();
  raw.identity!.tracking = "auto";
  const run = addUnidentifiedHolds(raw,null,20,1.5);
  // 原样本覆盖 0–4 秒，另取只从 0.8 秒起站定的情况，单独验证点名到站定之前的缺口。
  for (const [hold, start, end, show] of [[0,0,.04,false], [.8,0,.04,true], [0,7,8,true],
    [.8,.15,.19,false], [.8,2.2,2.3,false]] as const) {
    const changed = structuredClone(run);
    changed.segments[0].startTime = hold;
    changed.identity!.removedSpans = [{ start,end }];
    const people = reviewIdentityFrames(changed)[20].persons;
    assert.equal(people.some(p => p.targetDancerId === 2 && p.needsReview),show,String(start));
  }
});

test("同号在另一条静止轨迹上出现，不能让前一帧的点名建议瞬移", () => {
  for (const kind of ["future", "before", "other", "same-time", "reversed", "measured", "offset"]) {
    const raw = missingAfterClick();
    raw.identity!.tracking = "auto";
    const points = [{ dancer:kind === "other" ? 3 : 2,x:kind === "other" ? .3 : .5,y:.5 }];
    if (kind === "measured") {
      raw.frames[21].persons.push({ ...raw.frames[1].persons[1],...raw.frames[21].detectionCandidates![2] });
    } else if (kind === "reversed") raw.identity!.clicks!.unshift({ pts:.1,points });
    else raw.identity!.clicks!.push({ pts:kind === "before" ? 0 : kind === "same-time" ? .1 : kind === "offset" ? 2.003 : 2.1,points });
    const updated = addUnidentifiedHolds(raw,null,20,1.5);
    assert.equal(updated.formations.length,1);
    assert.equal(updated.formations[0].dancers.some(d => d.id === 2),false,kind);
    assert.equal(reviewIdentityFrames(updated)[20].persons.length,1,kind);
  }
});

test("旧工程、借框、断链、假框、矛盾点名和人工改号不把匿名位当真人", () => {
  const cases: [string, (run: AutoFormationAnalysisRun) => void][] = [
    ["旧档无点名", r => delete r.identity!.clicks],
    ["点名不在自己的框", r => r.identity!.clicks![0].points[0].x = 0.5],
    ["另一个编号也点在同一个框", r => r.identity!.clicks![0].points.push({ dancer: 3, x: 0.3, y: 0.5 })],
    ["点名在弱编号上", r => r.frames[1].persons[1].identityConfidence = 0.8],
    ["另一个人已用这个号", r => r.frames[18].persons[0].targetDancerId = 2],
    ["点名前相同轨迹已经有别的编号", r => r.frames[0].persons[1].targetDancerId = 4],
    ["卡点其他编号恰好借到同坐标旧框", r => r.frames[20].persons[0] = r.frames[19].persons[0]],
    ["后续框已有其他编号", r => r.frames[26].persons.push({ ...r.frames[2].persons[1], ...r.frames[26].detectionCandidates![1], targetDancerId: 4 })],
    ["借自别处", r => r.frames[9].persons.push({ ...r.frames[7].persons[1], bbox: { x1: 155, y1: 10, x2: 205, y2: 191 } })],
    ["中间少一帧", r => r.frames.splice(9,1)],
    ["另一框突然挤进来", r => r.frames[12].detectionCandidates![2] = r.frames[12].detectionCandidates![1]],
    ["失号时被邻居大幅遮挡", r => {
      const box = r.frames[15].detectionCandidates![2];
      box.bbox.x1 = 145;
      box.bbox.x2 = 195;
      box.footPoint.x = 170;
    }],
    ["只有弱框", r => r.frames[14].detectionCandidates![1].confidence = 0.7],
    ["脚踝不可靠", r => r.frames[14].detectionCandidates![1].keypoints[4].score = 0.2],
    ["合并", r => r.identity!.mergeEvents = [{ time: 1.4, dancers: [2,3] }]],
    ["旧检测加刚性抖动", r => r.frames.slice(8).forEach((f,i) => {
      const b = f.detectionCandidates![1], shift = Math.sin(i);
      // 框宽略有抖动而中心稳定，保证选中的代表帧仍在断号之后。
      b.bbox.x1 += shift; b.bbox.x2 -= shift; b.footPoint.x += shift;
      b.keypoints = r.frames[7].detectionCandidates![1].keypoints.map(p => ({ ...p, x: p.x+shift }));
    })],
    ["从此处对调", r => r.identity!.corrections.push({ time: 0.5, a: 2, b: 4 })],
    ["只改这张", r => r.identity!.scopedSwaps = [{ time: 1, endTime: 3, a: 2, b: 4 }]],
    ["旧删除时段", r => r.identity!.removedSpans = [{ start: 1, end: 3 }]],
  ];
  for (const [why,change] of cases) {
    const run = missingAfterClick();
    change(run);
    const result = addUnidentifiedHolds(run, null, 20, 1.5);
    assert.equal(result.formations.length, 1, why);
    assert.equal(result.formations[0].dancers[1].unidentified, true, why);
    assert.equal(result.formations[0].reviewReasons![0].unidentifiedCount, 3, why);
  }
});

test("只剩一个待核候选时仍要复核，原链短暂借框及无关改号不影响候选", () => {
  const run = missingAfterClick();
  run.identity!.corrections = [{ time: 0.7, a: 3, b: 4 }];
  for (const [i,f] of run.frames.entries()) {
    for (const j of [2,3]) f.persons.push({ ...f.persons[0], ...f.detectionCandidates![j], targetDancerId: j+1, trackId: "dancer-"+(j+1) });
    if (i === 8 || i === 9) f.persons.push(run.frames[7].persons[1]);
    if (i % 2) f.detectionCandidates!.reverse();
  }
  const result = addUnidentifiedHolds(run, null, 20, 1.5);
  const card = result.formations[0];
  assert.equal(card.needsReview, true);
  assert.deepEqual(card.reviewReasons, [{ kind: "identity", dancerIds: [2] }]);
  assert.deepEqual(card.dancers.map(d => d.id).sort(), [1,2,3,4]);
  assert.equal(card.dancers.find(d=>d.id===2)?.identityConfidence, 0.6);
});

test("旧档读入、加人和复制共用匿名编号，原始站位和分析段一致", () => {
  const run = replay(4,1);
  const card = run.formations[0];
  const points = card.dancers.map((d,i)=>({...d,id:i+1}));
  const old = {...card,dancers:points,rawDancers:points.map(d=>({...d,x:d.x+1}))};
  const file = importProjectJSON(JSON.stringify({version:1,project:{title:"old"},formations:[old],
    autoAnalysis:{...run,applicationStatus:"applied",formations:[old],segments:[{...run.segments[0],dancers:points}]}}))!;
  const current = file.formations[0], ids = current.dancers.map(d=>d.id);
  assert.ok(ids.slice(1).every(id=>id<0));
  assert.deepEqual(current.rawDancers!.map(d=>d.id),ids);
  assert.deepEqual(file.autoAnalysis!.segments[0].dancers.map(d=>d.id),ids);
  const partial = {...current,rawDancers:old.rawDancers};
  const repaired = importProjectJSON(JSON.stringify({version:1,project:{title:"partial"},formations:[partial]}))!;
  assert.deepEqual(repaired.formations[0].rawDancers!.map(d=>d.id),ids);
  const added = refitAcrossFormations([current],current.formationId,"this",{kind:"add",dancer:{id:2,name:"2"}}).patches[0];
  assert.equal(new Set(added.dancers.map(d=>d.id)).size,5);
  assert.ok(!current.rawDancers!.some(d=>d.id===2));
  const state = {...initialChoreographyState,choreography:{...initialChoreographyState.choreography,formations:[current]}};
  const copy = choreographyReducer(state,{type:"ADD_FORMATION",payload:{...current,formationId:"copy"}}).choreography.formations[1];
  assert.ok(copy.dancers.filter(d=>d.unidentified).every(d=>d.id<0 && !ids.includes(d.id)));
  assert.deepEqual(copy.dancers.map(d=>d.id),copy.rawDancers!.map(d=>d.id));
});

test("同卡匿名位重号或缺号时，去掉一个只少一个，原始站位、站定段和重开仍能分别对应", () => {
  const named = { id: 1, x: 10, y: 40, name: "小雨", trackId: "one" };
  const place = (id: number | null | undefined, x: number) => ({ id, x, y: 50, name: "?", unidentified: true });
  for (const repeated of [-1, 1, undefined, null]) {
    const points = [named, place(repeated, 30), place(repeated, 55), place(-2, 80)];
    const card = { formationId: "a", name: "副歌", videoTime: 3, dancers: points,
      rawDancers: points.map(d => ({ ...d, x: d.x + 1 })).reverse() };
    const next = { ...card, formationId: "b", videoTime: 9 };
    const run = { expectedPeople: 4, formations: [card], segments: [{ linkedFormationId: "a", dancers: points }] };
    const file = importProjectJSON(JSON.stringify({ version: 1, project: {}, formations: [card, next],
      autoAnalysis: run, analysisPreview: run, replacedWork: { formations: [card], autoAnalysis: run } }))!;
    const main = file.formations[0];
    const leaving = main.dancers[2].id;
    const batch = refitWithVacancies(file.formations, "a", "all", { kind: "remove", ids: [leaving] });
    assert.equal(batch.patches.length, 1);
    assert.deepEqual(batch.patches[0].dancers, [main.dancers[0], main.dancers[1], main.dancers[3]].map(d => ({ ...d, depthLayer: "middle" })));
    assert.deepEqual(main.dancers[0], named);
    assert.equal(main.dancers[3].id, -2, "没有重号的匿名位不让号");
    const ids = main.dancers.map(d => d.id);
    const anonymous = file.formations.flatMap(f => f.dancers.filter(d => d.unidentified).map(d => d.id));
    assert.ok(anonymous.every(id => Number.isSafeInteger(id) && id < 0));
    assert.equal(new Set(anonymous).size, 6);
    const state = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: file.formations },
      autoAnalysis: file.autoAnalysis!, analysisPreview: file.analysisPreview! };
    const shared = importProjectJSON(exportProjectJSON(state, { currentTime: 0, playbackSpeed: 1, isPlaying: false }))!;
    for (const open of [file, importProjectJSON(JSON.stringify(file))!, shared]) {
      assert.deepEqual(open.formations, file.formations);
      for (const layer of [open, open.autoAnalysis!, open.analysisPreview!, open.replacedWork, open.replacedWork?.autoAnalysis]) {
        if (!layer) continue;
        const first = layer.formations[0];
        assert.deepEqual(first.dancers.map(d => d.id), ids);
        assert.deepEqual(first.rawDancers!.map(d => d.id).reverse(), ids);
        if ("segments" in layer) assert.deepEqual(layer.segments[0].dancers.map(d => d.id), ids);
      }
    }
  }
});

test("匿名位只在一份站位里重号时，原始站位照旧一一对应，实名编号不动", () => {
  for (const [shown, raw] of [
    [[1, -1, -2, -3], [1, -1, -1, -3]],
    [[1, -1, -1, -2], [1, -1, 1, -2]],
    [[-1, -1, -1, -2], [-1, -1, -1, -2]],
  ]) {
    const dancers = shown.map((id, i) => ({ id, x: 10 + i * 20, y: 50, name: i ? "?" : "小雨", unidentified: i > 0 }));
    const rawDancers = dancers.map((d, i) => ({ ...d, id: raw[i], x: d.x + 1 })).reverse();
    const card = { formationId: "a", videoTime: 0, dancers, rawDancers };
    const current = importProjectJSON(JSON.stringify({ version: 1, project: {}, formations: [card] }))!.formations[0];
    assert.deepEqual(current.dancers[0], dancers[0]);
    const ids = current.dancers.map(d => d.id);
    assert.equal(new Set(ids).size, dancers.length);
    assert.deepEqual(current.rawDancers!.map(d => d.id).reverse(), ids);
  }
});

test("空位记录跟随本卡匿名编号：去掉 2 号再往前插入复制，2 号仍能顶回原位", () => {
  const dancers = [
    { id: 1, x: 12, y: 50, name: "1" }, { id: -1, x: 31, y: 50, name: "?", unidentified: true },
    { id: 2, x: 52, y: 50, name: "2", trackId: "two" }, { id: 3, x: 80, y: 50, name: "3" },
  ];
  const card = { formationId: "main", name: "原卡", videoTime: 12, dancers, isAIGenerated: true, isManuallyEdited: false };
  const start = { ...initialChoreographyState, choreography: { ...initialChoreographyState.choreography, formations: [card] } };
  const { patches } = refitWithVacancies([card], "main", "this", { kind: "remove", ids: [2] });
  const removed = choreographyReducer(start, { type: "REFIT_FORMATIONS", payload: { patches } });
  const formations = removed.choreography.formations;
  const plan = planAddedFormation({ formations, ranges: buildFormationTimeline(formations, [], 20),
    videoUri: "file:///video.mov", videoTime: 1, videoDuration: 20, formationId: "insert" });
  assert.ok(plan.kind === "add" && plan.placement === "insert");
  const inserted = choreographyReducer(removed, { type: "INSERT_FORMATION", payload: plan.formation });
  const [copy, original] = inserted.choreography.formations;
  const id = original.dancers[1].id;
  assert.ok(id < 0 && id !== copy.dancers[1].id);
  const option = addOptions(original, { id: 2, name: "2" })[0];
  assert.equal(option.key, "fill-gap");
  assert.deepEqual(option.dancers.map(d => [d.id, d.x, d.y]), [[1, 12, 50], [id, 31, 50], [3, 80, 50], [2, 52, 50]]);
  assert.equal(option.dancers[3].trackId, "two");
  assert.deepEqual(original.vacated!.before.map(d => d.id), [1, id, 2, 3]);
  assert.deepEqual(original.vacated!.after.map(d => d.id), [1, id, 3]);
  assert.deepEqual(formations[0].vacated!.before.map(d => d.id), [1, -1, 2, 3], "撤销快照不随新卡改变");
  assert.deepEqual(formations[0].vacated!.after.map(d => d.id), [1, -1, 3]);
});

test("空位记录里的旧匿名正号随当前卡改号，原始站位借用的编号不影响真人", () => {
  const unknown = { id: 2, x: 31, y: 50, name: "?", unidentified: true };
  const known = { id: 1, x: 12, y: 50, name: "1" };
  const gone = { id: 3, x: 52, y: 50, name: "3", trackId: "three" };
  const realTwo = { id: 2, x: 80, y: 50, name: "2" };
  const card = (formationId: string, dancers: typeof known[]) => ({ formationId, name: formationId, videoTime: 10,
    dancers, rawDancers: [known, unknown], vacated: { before: [...dancers, gone], after: dancers } });
  const read = (formations: unknown[]) => importProjectJSON(JSON.stringify({ version: 1, project: { title: "old" }, formations }))!.formations;
  const cards = read([card("legacy", [known, unknown]), card("partial", [known, { ...unknown, id: -1 }, realTwo])]);
  for (const item of cards) {
    assert.ok(item.dancers[1].unidentified && item.dancers[1].id < 0);
    assert.deepEqual(item.vacated!.after.map(d => d.id), item.dancers.map(d => d.id));
    assert.deepEqual(item.vacated!.before.map(d => d.id), [...item.dancers.map(d => d.id), 3]);
    assert.equal(addOptions(item, { id: 3, name: "3" })[0].key, "fill-gap");
  }
  assert.equal(cards[1].vacated!.after[2].id, 2);
  assert.deepEqual(read(cards).map(c => c.vacated), cards.map(c => c.vacated));
});

test("空位记录里已离场的匿名位只在撞号时让位，不占用其他卡在场舞者的编号", () => {
  const unknown = (id: number, x: number) => ({ id, x, y: 50, name: "?", unidentified: true });
  const active = unknown(-1, 20);
  const two = { id: 2, x: 40, y: 50, name: "2", trackId: "two" };
  const before = [active, two, unknown(-2, 60), unknown(-9, 80)];
  const main = { formationId: "main", name: "原卡", videoTime: 12, dancers: [active],
    vacated: { before, after: [active] } };
  const file = importProjectJSON(JSON.stringify({ version: 1, project: { title: "old" }, formations: [
    { formationId: "early", dancers: [active] }, main, { formationId: "later", dancers: [unknown(-3, 50)] },
  ] }))!;
  assert.deepEqual(file.formations.map(f => f.dancers[0].id), [-1, -2, -3]);
  const original = file.formations[1];
  const vacant = original.vacated!.before;
  assert.equal(new Set(vacant.map(d => d.id)).size, 4);
  assert.deepEqual(vacant[3], before[3]);
  assert.ok(vacant[2].id < 0 && vacant[2].unidentified && !vacant[2].trackId);
  const first = refitWithVacancies([original], "main", "this", { kind: "add", dancer: { id: 2, name: "2" } }).patches[0];
  assert.equal(first.option.key, "fill-gap");
  assert.equal(first.dancers[1].trackId, "two");
  const second = addOptions(first, { id: 3, name: "3" })[0];
  assert.equal(second.key, "fill-gap");
  assert.deepEqual(second.dancers.map(d => [d.id, d.x, d.trackId]), [[-2, 20, undefined], [2, 40, "two"], [3, 60, undefined]]);
  assert.deepEqual(importProjectJSON(JSON.stringify(file))!.formations[1].vacated, original.vacated);
});

test("仅匿名位编号变动保留已确认状态，匿名颜色不影响路线", () => {
  const run = replay(4,1), card = run.formations[0];
  const old = {...card,needsReview:false,dancers:card.dancers.map(d=>d.unidentified ? {...d,id:d.id-100} : d)};
  const merged = mergeRebuiltKeepingEdits(run,run,{formations:[old],transitions:[]},0,{countChangedConfirmed:true});
  assert.equal(merged.formations[0].needsReview,false);
  assert.ok(!merged.formations[0].reviewReasons?.some(r=>r.kind==="renumbered"));
  const unknown = {...old.dancers.find(d=>d.unidentified)!,color:ROUTE_COLOR_PALETTE[0]};
  assert.equal(routeColorKey([unknown]),"");
  assert.equal(routeColorPicker([unknown])({id:1}),ROUTE_COLOR_PALETTE[0]);
  assert.equal(routeColorPicker([unknown])(unknown),"#6B7280");
  assert.equal(dancerMoveText({kind:"unconfirmed"}),"这时没认出来");
});

test("补点名合并保留手改卡，冲突匿名编号在新卡全部站位中一起换", () => {
  const run = replay(4,1), card = run.formations[0];
  const manual = {...card,formationId:"manual",videoTime:-2,isManuallyEdited:true};
  const merged = mergeRebuiltKeepingEdits(run,run,{formations:[manual,card],transitions:[]},0);
  const [kept,fresh] = merged.formations;
  const ids = fresh.dancers.filter(d=>d.unidentified).map(d=>d.id);
  assert.ok(ids.every(id=>!kept.dancers.some(d=>d.id===id)));
  for(const points of [fresh.rawDancers!,merged.analysis.formations[0].dancers,merged.analysis.segments[0].dancers]) {
    assert.deepEqual(points.filter(d=>d.unidentified).map(d=>d.id),ids);
  }
});

test("超员截断窗口；漏检仍容忍；两段匿名编号互异", () => {
  const base = replay(1,0,false);
  const frame = base.frames[0];
  const run = { ...base, expectedPeople: 1, formations: [], segments: [], formationTransitions: [] };
  const sample = (counts: number[]) => addUnidentifiedHolds({ ...run, frames: counts.map((n,i) => ({
    ...frame, timestamp: i/10, detectionCount: n, rawDetectionCount: n,
    detectionCandidates: Array.from({length:n}, () => frame.detectionCandidates![0]),
  })) }, null, 20, 1.5);
  const counts = Array.from({length:31},(_,i) => i%5 === 2 ? 2 : 1);
  assert.equal(sample(counts).formations.length,0);
  assert.equal(sample(counts.map(n => n===2 ? 0 : 1)).formations.length,1);
  const split = sample(Array.from({length:41},(_,i) => i===20 ? 2 : 1));
  assert.equal(split.formations.length,2);
  const ids = split.formations.map(f => f.dancers[0].id);
  assert.equal(new Set(ids).size,2);
  assert.ok(ids.every(id => Number.isInteger(id) && id<0));
  assert.deepEqual(ids,split.formations.map(f => f.rawDancers![0].id));
  const laterOnly = sample(Array.from({length:41},(_,i) => i<=20 ? 2 : 1));
  assert.equal(laterOnly.formations[0].dancers[0].id,ids[1]);
});

test("插入补卡后按段端点重建两条待复核过渡", () => {
  const base = replay(4,1);
  const card = base.formations[0], segment = base.segments[0];
  const result = addUnidentifiedHolds({ ...base,
    formations: [-4,-2,5].map(t=>({...card,formationId:String(t),videoTime:t})),
    segments: [-4,-2,5].map(t=>({...segment,linkedFormationId:String(t),startTime:t,endTime:t+0.1})),
    formationTransitions: [{transitionId:"old",fromFormationId:"-2",toFormationId:"5",startTime:-1.9,endTime:5,duration:6.9,confidence:0.5,needsReview:true}],
  },null,20,1.5);
  const ids = result.formations.map(f=>f.formationId);
  assert.equal(ids.length,4);
  assert.deepEqual(result.formationTransitions.map(t=>[t.fromFormationId,t.toFormationId,t.needsReview]),
    [[ids[1],ids[2],true],[ids[2],ids[3],true]]);
});

test("旧档借号匿名位不参与跨卡删人、走位和上下场；添加同号真人时保留匿名位", () => {
  const base = replay(4,1).formations[0];
  const known = {...base.dancers[0],id:2,unidentified:false,x:10};
  const unknown = {...known,unidentified:true,x:80};
  const cards = [{...base,formationId:"A",dancers:[known]},{...base,formationId:"B",dancers:[unknown]}];
  assert.deepEqual(refitAcrossFormations(cards,"A","all",{kind:"remove",ids:[2]}).patches.map(p=>p.formationId),["A"]);
  const added = refitAcrossFormations(cards,"A","all",{kind:"add",dancer:known}).patches[0];
  assert.ok(added.dancers.some(d=>d.id<0 && d.unidentified));
  assert.ok(added.dancers.some(d=>d.id===2 && !d.unidentified));
  assert.deepEqual(summarizeTransition([known],[unknown]),{kind:"none"});
  assert.deepEqual(summarizeDancerMove([known],[unknown],2),{kind:"unconfirmed"});
  assert.deepEqual(summarizeDancerMove([unknown],[known],2),{kind:"unconfirmed"});
  assert.deepEqual(summarizeCastChange([],[unknown]),{entered:[],exited:[]});
});

test("过渡两端任一是匿名占位，则线性与真实路线均不使用该编号", () => {
  const run = replay(4, 2);
  const first = run.formations[0];
  const next = { ...first, formationId: "next", videoTime: 6, rawDancers: undefined,
    dancers: first.dancers.map(d => ({ ...d, x: d.x + 12, unidentified: d.id === 1 })) };
  const segments = [{ ...run.segments[0], startTime: 0, endTime: 2, representativeTime: 1 },
    { ...run.segments[0], linkedFormationId: next.formationId, startTime: 5, endTime: 7, representativeTime: 6 }];
  const timeline = buildFormationTimeline([first,next], segments);
  assert.deepEqual(stageAtTime(timeline,4.5).moves.map(m => m.id), [2]);
  const paths = buildTrajectories({ ...run, segments }, [first,next], null);
  assert.deepEqual([...(paths.get(transitionKey(first.formationId,next.formationId))?.keys() ?? [])], [2]);
});
