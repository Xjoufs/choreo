import test from "node:test";
import assert from "node:assert/strict";
import { assembleFormationRunFromFrames } from "../src/cv/identityAnalysis";
import { buildFormationTimeline, stageAtTime } from "../src/cv/formationTimeline";
import { buildTrajectories, transitionKey } from "../src/cv/realTrajectories";
import { normalizeReviewReasons } from "../src/services/storedAnalysisNormalization";
import { addUnidentifiedHolds } from "../src/cv/unidentifiedHolds";
import { mergeRebuiltKeepingEdits } from "../src/cv/runCorrections";
import { importProjectJSON } from "../src/services/projectStorage";
import { dancerMoveText } from "../src/text/transitionText";
import { routeColorPicker, routeColorKey, ROUTE_COLOR_PALETTE } from "../src/utils/dancerAppearance";
import { choreographyReducer, initialChoreographyState } from "../src/state/ChoreographyContext";
import { refitAcrossFormations } from "../src/cv/formationRefit";
import { summarizeCastChange, summarizeDancerMove, summarizeTransition } from "../src/cv/transitionSummary";
import type { NativePoseFrameDetection } from "../src/types/nativePose";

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
