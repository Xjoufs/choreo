import assert from "node:assert/strict";
import test from "node:test";

import { buildFormationTimeline, stageAtTime, timelineSegments, phaseTotals } from "../src/cv/formationTimeline";
import { nextStepFor, routesFrom } from "../src/cv/nextStep";
import { withMotionStops } from "../src/cv/motion/stops";
import { withPoseMoments } from "../src/cv/motion/poses";
import type { Motion } from "../src/cv/motion/playback";
import { shapeChanges } from "../src/cv/motion/shapeChange";
import { groundToStage } from "../src/cv/groundPlane";
import { measureRest } from "../src/cv/motion/rest";
import type { Pose } from "../src/cv/motion/stance";
import { buildFormationTransitions } from "../src/cv/autoFormationAnalysis";
import { assembleFormationRunFromFrames } from "../src/cv/identityAnalysis";
import { formationWithSwap, rebuildWithSwap, runRenumberedFrom, swapDancersFrom, swapKeepingEdits } from "../src/cv/runCorrections";
import { motionVideoFrames } from "../src/cv/motion/playback";
import { videoCards, videoStage } from "../src/cv/motion/camera";
import { continuityView, routeObservations } from "../src/cv/identityContinuity";
import { applyDancerDepthLayer, canRevertDepthLayer, revertDancerDepthLayer } from "../src/utils/depthUncertainty";
import { mirrorTimeline } from "../src/cv/mirrorView";
import { defaultVideoToStage } from "../src/utils/stageCoords";
import {
  buildTrajectories, dancerTrajectory, measuredTrajectory, mirrorTrajectories, samplePath, transitionActiveSpans, transitionKey, type TrajectoryPath,
} from "../src/cv/realTrajectories";
import type { Formation, FormationDancer } from "../src/types/formation";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection, NativePosePerson } from "../src/types/nativePose";
import { normalizeStoredRemovedSpans } from "../src/services/storedAnalysisNormalization";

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
    keypoints: [], footPoint: { x, y }, bbox: { x1: x - 40, y1: y - H, x2: x + 40, y2: y }, needsReview: false, boxSource: "own",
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

function addVisibleJoints(f: NativePoseFrameDetection) {
  for (const p of f.persons) {
    const { x, y } = p.footPoint;
    p.keypoints = ["left_hip","right_hip","left_ankle","right_ankle"].map((name,i) =>
      ({ name, x: x + (i%2 ? 10 : -10), y: i < 2 ? y-90 : y, score: .98 }));
  }
  f.detectionCandidates = structuredClone(f.persons);
  f.rawDetectionCount = f.detectionCount = f.persons.length;
}

// 两张卡排法相同。中间有一次真实换边再回位，第一张卡内还向镜头走了一步。
function roundTripScene() {
  const plane = { source: "fitted" as const, horizonY: 300, centreX: 500, slope: 1,
    focal: 800, unitsPerBody: 10, middleDepth: 4 };
  const actors = [1,2,3].map(id => ({ id, at(t:number) {
    const stride = Math.max(0,Math.min(1,(t-3)/1.6,(7-t)/1.6));
    const step = Math.max(0,Math.min(1,(t-.1)/.5,(1.9-t)/.5));
    return { x: id===3 ? 85 : id===1 ? 32+36*stride : 68-36*stride, y:id===1 ? 50+6*step : 50 };
  }}));
  const card = [32,68,85].map((x,i)=>({ ...dancer(i+1,50+(x-50)/2,50),
    trackId:"dancer-"+(i+1), identityConfidence:1, trackingState:"tracked" as const }));
  const {run,formations}=scene(actors,{a:card,b:structuredClone(card)});
  for (const f of run.frames) {
    addVisibleJoints(f);
    if (f.timestamp>=4.7 && f.timestamp<=5.3) f.persons=f.persons.filter(p=>p.targetDancerId!==1);
  }
  const identity: NonNullable<AutoFormationAnalysisRun["identity"]>={
    method:"anchored-offline-colour-v1", detectionSource:"mock", detectionFps:FPS, tracking:"auto",
    anchorTimes:[0], usableClicks:[3], clicks:[{ pts:0, points:actors.map(a=>({dancer:a.id,x:a.at(0).x/100,y:.5})) }],
    precheck:{ S:.8,C:0,U:0,X:0,comparablePairs:3,tier:"good" },labelsBySource:{},consistencyCuts:0,corrections:[],
  };
  const source={ ...run,identity,formations,expectedPeople:3 };
  return { source,forms:structuredClone(formations),plane };
}

test("孤立漏采留作空槽，保留其余走位，不把缺口当实测或挪动其后的帧",()=>{
  const {source,forms,plane}=roundTripScene();
  const visible=(frames:NativePoseFrameDetection[])=>{
    const map=buildTrajectories({...source,frames},forms,null,{followVideo:true,ground:plane});
    const line=buildFormationTimeline(forms,source.segments,10);
    return {motion:map.motion,stage:(t:number)=>stageAtTime(line,t,map).dancers};
  };
  const holes=new Set([1.2,6.2]);
  const clean=source.frames.filter(f=>!holes.has(f.timestamp));
  const saved=structuredClone(clean);
  const blank=visible(source.frames.map(f=>holes.has(f.timestamp)?
    {timestamp:f.timestamp,imageSize:f.imageSize,persons:[],detectionCandidates:[],needsReview:true}:f));
  const live=visible(clean);
  assert.ok(blank.motion);
  assert.ok(live.motion,"漏采后仍应有全曲轨迹");
  for (const t of holes) for (const id of [1,2,3]) {
    const p=live.motion.leg(id,t-.1,t+.1);
    assert.equal(p?.length,3);
    assert.ok(p?.[1].estimated && Math.abs(p[1].t-t)<1e-6);
    assert.ok(live.stage(t).find(p=>p.id===id)?.depthUncertain);
  }
  for (const {timestamp:t} of source.frames) for (const d of blank.stage(t)) {
    const p=live.stage(t).find(z=>z.id===d.id)!;
    assert.ok(Math.hypot(d.x-p.x,d.y-p.y)<1e-6,[t,d.id].join(" "));
    assert.equal(p.depthUncertain,d.depthUncertain);
  }
  assert.deepEqual(clean,saved);
  assert.ok(!visible(clean.filter(f=>f.timestamp!==1.3)).motion,"连缺两个时刻不能接");
  assert.ok(!visible(clean.filter(f=>f.timestamp!==1.4)).motion,"交替缺帧不能当成一次漏采");
  assert.ok(!visible(clean.map(f=>f.timestamp===1.3?{...f,timestamp:1.1}:f)).motion,"重复时间戳");
  assert.ok(!visible(clean.map(f=>f.timestamp===1.3?{...f,timestamp:1}:f)).motion,"逆序时间戳");
  assert.ok(!visible(clean.map(f=>f.timestamp===1.3?{...f,imageSize:{width:800,height:1000}}:f)).motion);
});

test("全程跟随视频在同排法的两张卡之间仍能换边再返回，卡内前后走动与原框同步", () => {
  const { source,forms,plane }=roundTripScene();
  const copy=structuredClone({source,forms});
  const line=buildFormationTimeline(forms,source.segments,10);
  const map=buildTrajectories(source,forms,null,{ followVideo:true,ground:plane });
  const mirrored=mirrorTrajectories(map,true), reverse=mirrorTimeline(line,true);
  const get=(t:number,id:number)=>stageAtTime(line,t,map).dancers.find(a=>a.id===id)!;
  assert.ok(get(1,1).y>56,"实框向前，不应贴在第一张排法上");
  assert.ok(get(5,1).x>57 && get(5,2).x<43,"编号中断时仍有连续的实框");
  assert.ok(get(5,1).depthUncertain);
  for (const t of [0,1,2.5,3.9,5,6.7,7.5,8,9.9,10]) {
    const d=get(t,1);
    const reflected=stageAtTime(reverse,t,mirrored).dancers.find(a=>a.id===1)!;
    assert.ok(Math.abs(d.x+reflected.x-100)<1e-6 && d.y===reflected.y);
    if (t<=2.5||t>7) assert.ok(d.x<get(t,2).x);
  }
  assert.deepEqual({source,forms},copy);
});

function stolenAtCrossing() {
  const scene=roundTripScene();
  const {source:{frames}}=scene;
  for (let i=34;i<=43;i++) {
    const f=frames[i], [one,two,three]=f.persons;
    f.persons=i<=36 ? [{...one,targetDancerId:2,trackId:two.trackId},three] : [three];
  }
  return scene;
}

test("全程跟随视频用交叉两侧实框复核被抢号的一对，不能让两人走向同一候选", () => {
  const { source,forms,plane }=stolenAtCrossing();
  const copy=structuredClone(source);
  const map=buildTrajectories(source,forms,null,{followVideo:true,ground:plane});
  const line=buildFormationTimeline(forms,source.segments,10);
  const order=(t:number)=>stageAtTime(line,t,map).dancers.sort((a,b)=>a.x-b.x).map(a=>a.id);
  assert.deepEqual(order(3.5),[1,2,3]);
  assert.deepEqual(order(4.3),[2,1,3]);
  const [a,b]=[1,2].map(id=>stageAtTime(line,3.5,map).dancers.find(v=>v.id===id)!);
  assert.ok(a.x<48 && b.x>52 && a.depthUncertain && b.depthUncertain,
    "真实交点仍在前方，两个待核位置应分开 "+a.x+"/"+b.x);
  assert.deepEqual(source,copy);
});

test("全程跟随视频中的视频标号和轨迹共同使用两人交叉时的实框，不能改原标签或覆盖点名", () => {
  for (const anchor of [false,true]) for (const gap of [false,true]) {
    const { source,forms,plane }=stolenAtCrossing();
    if (gap) source.frames=source.frames.filter(f=>f.timestamp!==1.2 && f.timestamp!==2.6);
    if (anchor) source.identity.anchorTimes.push(3.5);
    const copy=structuredClone(source);
    const map=buildTrajectories(source,forms,null,{followVideo:true,ground:plane});
    const shown=motionVideoFrames(source.frames,map.motion);
    if (anchor) assert.deepEqual(shown,copy.frames);
    else for (const t of [3.4,3.5,3.6]) {
      const i=source.frames.findIndex(f=>f.timestamp===t);
      const actual=shown[i].persons;
      assert.equal(shown[i].timestamp,t);
      assert.equal(actual.length,3);
      for (const id of [1,2]) {
        const p=actual.find(d=>d.targetDancerId===id)!;
        assert.equal(p.identityConfidence,.6);
        assert.equal(p.needsReview,true);
        assert.deepEqual(p.bbox,source.frames[i].detectionCandidates![id-1].bbox);
      }
    }
    assert.deepEqual(source,copy);
  }
});

test("全程跟随视频的个人预告、完整路线与播放位置同轨，起终点相同也要报告往返", () => {
  const { source,forms,plane }=roundTripScene();
  const line=buildFormationTimeline(forms,source.segments,10);
  const map=buildTrajectories(source,forms,null,{followVideo:true,ground:plane});
  const start=stageAtTime(line,1,map);
  const step=nextStepFor(line,start,1,1,map,true);
  const full=routesFrom(line,"A",map);
  assert.equal(step?.kind,"move");
  if (step?.kind!=="move") return;
  assert.ok(step.at>2 && step.at<4);
  assert.ok(full);
  const route=full.moves.find(m=>m.id===1);
  assert.deepEqual(step.move,route);
  assert.ok(route?.path?.length);
  for (const p of route.path) {
    const dancer=stageAtTime(line,p.t,map).dancers.find(d=>d.id===1)!;
    assert.ok(Math.hypot(p.x-dancer.x,p.y-dancer.y)<1e-6,"偏离实际路径 "+p.t);
  }
  assert.equal(full.moves.some(m=>m.id===3),false,"固定不动的人不多画一条线");
});

test("全程跟随视频在绘制时与画面横向对齐，换深度不换边，轨迹、上场目标和镜像同步", () => {
  const { source,forms,plane }=roundTripScene();
  const line=buildFormationTimeline(forms,source.segments,10);
  const map=buildTrajectories(source,forms,null,{followVideo:true,ground:plane});
  const initial=stageAtTime(line,1,map);
  const step=nextStepFor(line,initial,1,1,map,true);
  const routes=routesFrom(line,"A",map);
  assert.ok(routes && step?.kind==="move");
  const entering={ ...routes,enters:[{ id:4,to:{x:55,y:50} }]};
  const copy=structuredClone({initial,step,entering,forms});
  const image=videoStage(initial,step,entering,map.motion);
  const at=(t:number)=>videoStage(stageAtTime(line,t,map),null,null,map.motion).moment.dancers.find(p=>p.id===1)!;
  assert.ok(Math.abs(at(1).x-32)<1 && Math.abs(at(.1).x-at(1).x)<1,"只向前走时，不应向边上飘");
  assert.equal(at(1).y,initial.dancers[0].y);
  assert.equal(image.routes!.enters![0].to.x,60);
  assert.ok(image.nextStep?.kind==="move");
  const move=image.nextStep.move;
  assert.deepEqual(move,image.routes!.moves.find(d=>d.id===1));
  for (const p of move.path!) assert.ok(Math.abs(at(p.t).x-p.x)<1e-5);
  const inverse=mirrorTrajectories(map,true);
  const mirrored=videoStage(stageAtTime(mirrorTimeline(line,true),1,inverse),null,null,inverse.motion);
  assert.ok(Math.abs(mirrored.moment.dancers[0].x+at(1).x-100)<1e-6);
  assert.deepEqual(videoStage(initial,step,entering),{moment:initial,nextStep:step,routes:entering});
  assert.deepEqual({initial,step,entering,forms},copy);
});

test("一览与跟看在同一帧投影一致，镜像只反一次，改过范围或关闭时仍用卡片", () => {
  const { source,forms,plane }=roundTripScene();
  const timeline=buildFormationTimeline(forms,source.segments,10);
  const before=structuredClone(timeline);
  const follow=buildTrajectories(source,forms,null,{followVideo:true,ground:plane});
  const pictures=videoCards(timeline,follow);
  const inverse=videoCards(mirrorTimeline(timeline,true),mirrorTrajectories(follow,true));
  assert.notEqual(pictures[0].dancers[0].x,timeline[0].dancers[0].x);
  for (const [index,block] of pictures.entries()) {
    const shown=videoStage(stageAtTime(timeline,block.time,follow),null,null,follow.motion);
    for (const [j,p] of block.dancers.entries()) {
      const d=shown.moment.dancers.find(x=>x.id===p.id)!;
      assert.deepEqual(p,{...timeline[index].dancers[j],x:d.x,y:d.y});
      const r=inverse[index].dancers[j];
      assert.ok(Math.abs(r.x+p.x-100)<1e-6 && r.y===p.y);
    }
  }
  assert.deepEqual(timeline,before);
  assert.equal(videoCards(timeline),timeline);
  for (const field of ["byHand","estimated","ownRange"] as const) {
    const moved=timeline.map(b=>({...b,[field]:true}));
    assert.deepEqual(videoCards(moved,follow),moved);
  }
});

test("已选择原始站位的卡不能再被逐帧跟随覆盖，换回跟随仍保留真实移动", () => {
  const { source,forms,plane }=roundTripScene();
  const initial=structuredClone({source,forms});
  const options={followVideo:true,ground:plane};
  const raw=forms.map(f=>({...f,rawDancers:f.dancers.map(d=>({...d,x:d.x-4,y:d.y+4}))}));
  const selected=raw.map(f=>({...f,dancers:f.rawDancers}));
  const timeline=buildFormationTimeline(selected,source.segments,10);
  for (const applied of [true,false]) {
    const map=buildTrajectories(source,applied ? selected : raw,null,
      {...options,useRaw:applied ? "alreadyApplied" : true});
    const flipped=mirrorTrajectories(map,true), inverse=mirrorTimeline(timeline,true);
    const middle=stageAtTime(timeline,5,map).dancers;
    assert.ok(middle[0].x>middle[1].x,"选择原始卡仍要保留中段的真实换边");
    for (const b of timeline) {
      const shown=stageAtTime(timeline,b.time,map).dancers;
      assert.deepEqual(shown,b.dancers,"原始卡 "+b.formationId);
      assert.deepEqual(stageAtTime(inverse,b.time,flipped).dancers,
        inverse.find(a=>a.formationId===b.formationId)!.dancers);
    }
  }
  const line=buildFormationTimeline(forms,source.segments,10);
  const follow=buildTrajectories(source,forms,null,options);
  assert.ok(stageAtTime(line,1,follow).dancers[0].y>56);
  assert.deepEqual({source,forms},initial);
});

test("原始站位避开失跟的旧位置，手摆仍锁住整段，邻近实测不急跳", () => {
  const { source,forms,plane }=roundTripScene();
  const options={followVideo:true,ground:plane,useRaw:"alreadyApplied" as const};
  const raw=forms.map(f=>({...f,rawDancers:f.dancers.map(d=>d.id===2 ?
    {...d,trackingState:"lost" as const,identityConfidence:0,x:4,y:95} : {...d,y:d.y+5})}));
  const selected=raw.map(f=>({...f,dancers:f.rawDancers}));
  selected[1].isManuallyEdited=true;
  selected[1].dancers=forms[1].dancers.map(d=>({...d,x:d.x+.01}));
  const copy=structuredClone({source,selected});
  const line=buildFormationTimeline(selected,source.segments,10);
  const m=buildTrajectories(source,selected,null,options);
  const at=(t:number)=>stageAtTime(line,t,m).dancers;
  assert.ok(at(1)[1].x>50 && at(1)[1].trackingState==="lost");
  assert.equal(at(1)[0].y,55);
  for (const t of [8,9,9.7,10]) assert.deepEqual(at(t),line[1].dancers);
  const a=at(.9)[0],b=at(1)[0],c=at(1.1)[0];
  assert.ok(Math.hypot(a.x+c.x-2*b.x,a.y+c.y-2*b.y)<plane.unitsPerBody*.25);
  assert.deepEqual({source,selected},copy);
});

// 前后两张卡的左右顺序都一样，中间内外两排整齐互换、停下、再复原。
function plantedRows(still=2.4,depth=8) {
  const { source,plane }=roundTripScene();
  const xs=[22,50,78];
  const actors=xs.map((x,i)=>({id:i+1,at(t:number) {
    const change=Math.max(0,Math.min(1,(t-(3.8-still/2))/1.2,(6.2+still/2-t)/1.2));
    return {x,y:50+(i===1?1:-1)*(change-.5)*depth};
  }}));
  const frames=framesOf(actors);
  frames.forEach(addVisibleJoints);
  const formations=source.formations.map(f=>({...f,dancers:f.dancers.map((d,i)=>({...d,x:xs[i],y:i===1?42:58}))}));
  const segments=source.segments.map((s,i)=>({...s,segmentId:"s"+i,confidence:1,
    representativeTime:formations[i].videoTime,dancers:formations[i].dancers}));
  const run={...source,frames,formations,segments,applicationStatus:"preview" as const,
    formationTransitions:buildFormationTransitions(segments)} as AutoFormationAnalysisRun;
  return {run,plane};
}

test("插入实测停顿不能把中途已经走出原位又收脚的那一步报成继续不动",()=>{
  const unit=(u:number)=>Math.max(0,Math.min(1,u));
  for (const direction of [-1,1]) for (const distance of [9,7]) {
    const {run,plane}=plantedRows();
    run.frames=framesOf([22,50,78].map((x,i)=>({id:i+1,at(t:number) {
      const step=distance*unit((t-2.6)/.75)-(distance-7)*unit((t-3.8)/.4)+7*unit((t-6)/.9);
      return {x:x+(i===1 ? direction*step : 0),y:50+(i-1)*6*unit((t-2.6)/1.15)*unit((7.4-t)/1.15)};
    }})));
    run.frames.forEach(addVisibleJoints);
    const first=run.formations[0],start=run.segments[0];
    const mid={...first,formationId:"Mid",videoTime:5,dancers:first.dancers.map((d,i)=>({...d,
      x:i===1 ? 50+direction*3.5 : d.x,y:50+(i-1)*10}))};
    const stop={...start,linkedFormationId:"Mid",segmentId:"middle",startTime:4.6,endTime:5.4,
      representativeTime:5,holdSource:"motion" as const,dancers:mid.dancers};
    const segments=[start,stop,run.segments[1]];
    const cut={...run,formations:[first,mid,run.formations[1]],segments,formationTransitions:buildFormationTransitions(segments)};
    const lookup=(r:AutoFormationAnalysisRun,flip:boolean)=>{
      const line=mirrorTimeline(buildFormationTimeline(r.formations,r.segments,10),flip);
      const m=mirrorTrajectories(buildTrajectories(r,r.formations,null,{ground:plane,followVideo:true}),flip);
      const moment=stageAtTime(line,1,m),next=nextStepFor(line,moment,1,2,m,true);
      return {next,route:routesFrom(line,first.formationId,m)?.moves.find(z=>z.id===2),
        xy:(t:number)=>stageAtTime(line,t,m).dancers.find(d=>d.id===2)!.x};
    };
    for (const flip of [false,true]) {
      const a=lookup(run,flip),b=lookup(cut,flip);
      for (const t of [2.5,3,3.6,4.6,5,5.4,7]) assert.equal(b.xy(t),a.xy(t));
      assert.ok(a.next?.kind==="move");
      if (distance===9) {
        assert.ok(b.next?.kind==="move");
        assert.equal(b.next.at,a.next.at);
        assert.ok(b.route?.path?.some(p=>Math.abs(p.x-50)>4));
        assert.equal(b.route?.path?.[b.route.path.length-1].t,stop.startTime);
      } else {
        assert.equal(b.next?.kind,"stay","这一步全程在原地容差内，不能借后一步冒充走位");
        assert.equal(b.route,undefined);
      }
    }
  }
});

test("同步移动中的短暂前后排用相对关系成卡，纯平移、穿行、断框和手改不补卡",()=>{
  for (const cause of ["rows","parallel","cross","weak","hand","lost"]) {
    const {run,plane}=plantedRows();
    run.expectedPeople=4;
    const point=(id:number,t:number)=>{
      const inRows=cause==="parallel" || Math.abs(t-5)<.5;
      const x=25+10*id+2*(t-5)+(cause==="cross" && id===2 ? 9*(t-5) : 0);
      return {t,x,y:50+(id%2?1:-1)*(inRows?4:-4),estimated:id===1};
    };
    run.frames=framesOf([1,2,3,4].map(id=>({id,at(t:number){
      const p=point(id,t);
      return {x:50+2*(p.x-50),y:p.y};
    }})));
    for (const f of run.frames) {
      addVisibleJoints(f);
      if (f.timestamp<4.7 || f.timestamp>5.3) f.needsReview=true;
      if (cause==="weak" && f.timestamp===5) f.persons[0].identityConfidence=.8;
    }
    for (const f of run.formations) {
      f.dancers.push({...f.dancers[2],id:4,name:"4",trackId:"dancer-4"});
      for (const d of f.dancers) {
        const p=point(d.id,f.videoTime);
        d.x=p.x; d.y=p.y;
      }
    }
    if (cause==="hand") run.formations[1].isManuallyEdited=true;
    if (cause==="lost") run.formations[1].dancers[0].trackingState="lost";
    const motion:Motion={edits:new Map(),mirrored:false,camera:{width:1000,focal:800,centreDepth:40},
      steps:()=>[],show:()=>[],leg:(id,start,end)=>run.frames.filter(f=>f.timestamp>=start && f.timestamp<=end)
        .map(f=>point(id,f.timestamp))};
    const result=withPoseMoments(run,motion,plane,f=>!f.isManuallyEdited &&
      f.dancers.every(d=>d.trackingState==="tracked"),10);
    if (cause!=="rows") {assert.equal(result,run,cause);continue;}
    assert.equal(result.formations.length,3);
    assert.equal(result.formations[1].videoTime,5);
    assert.deepEqual(result.formations[1].dancers.map(d=>[d.id,d.y,d.depthUncertain]),
      [[1,54,true],[2,46,false],[3,54,false],[4,46,false]]);
    assert.equal(result.formations[0],run.formations[0]);
    assert.equal(result.formations[2],run.formations[1]);
  }
});

test("区间内有来源调号仍保留同构图的短时前后排并按显示编号映射，切入造型边界时拒绝",()=>{
  for (const mode of ["inside","cut"] as const) {
    const {run,plane}=plantedRows();
    run.expectedPeople=4;
    const point=(id:number,t:number)=>{
      const inRows=Math.abs(t-5)<.5;
      const x=25+10*id+2*(t-5);
      return {t,x,y:50+(id%2?1:-1)*(inRows?4:-4),estimated:id===1};
    };
    const rawFrames=framesOf([1,2,3,4].map(id=>({id,at(t:number){
      const p=point(id,t);
      return {x:50+2*(p.x-50),y:p.y};
    }})));
    for (const f of rawFrames) {
      addVisibleJoints(f);
      if (f.timestamp<4.7 || f.timestamp>5.3) f.needsReview=true;
    }
    const swap=mode==="inside" ? {time:3,endTime:7,a:2,b:3,placed:false as const} : {time:5,a:2,b:3,placed:false as const};
    run.frames=swapDancersFrom(rawFrames,swap.time,swap.a,swap.b,swap.endTime);
    run.identity={...run.identity!,numberingBasis:{labels:0,clicks:0},corrections:[swap]};
    for (const f of run.formations) {
      f.dancers.push({...f.dancers[2],id:4,name:"4",trackId:"dancer-4"});
      for (const d of f.dancers) {
        const physical=mode==="cut" && f.videoTime>=5 && (d.id===2 || d.id===3) ? 5-d.id : d.id;
        const p=point(physical,f.videoTime);
        d.x=p.x; d.y=p.y;
      }
    }
    const sample=(physical:number,start:number,end:number)=>rawFrames
      .filter(f=>f.timestamp>=start-1e-6 && f.timestamp<=end+1e-6).map(f=>point(physical,f.timestamp));
    const motion:Motion={edits:new Map(),mirrored:false,camera:{width:1000,focal:800,centreDepth:40},
      steps:()=>[],show:()=>[],poseSamples:sample,leg:sample};
    const result=withPoseMoments(run,motion,plane,f=>!f.isManuallyEdited &&
      f.dancers.every(d=>d.trackingState==="tracked"),10);
    if (mode==="cut") {assert.equal(result,run);continue;}
    assert.equal(result.formations.length,3);
    assert.equal(result.segments.length,3);
    assert.equal(result.formations[1].videoTime,5);
    assert.equal(result.segments[1].representativeTime,5);
    assert.deepEqual(result.formations[1].dancers.map(d=>[d.id,d.y,d.depthUncertain]),
      [[1,54,true],[2,54,false],[3,46,false],[4,46,false]]);
  }
});

function alignMovingScene({run,plane}:ReturnType<typeof plantedRows>) {
  const first=run.frames[0];
  run.identity!.clicks![0].points=first.persons.map((p,j)=>({dancer:j+1,x:p.footPoint.x/1000,y:p.footPoint.y/1000}));
  for (const [i,f] of run.formations.entries()) {
    const frame=i ? run.frames[run.frames.length-1] : first;
    for (const d of f.dancers) {
      const {x,y}=frame.persons[d.id-1].footPoint;
      Object.assign(d,groundToStage(plane,x,y,1000));
    }
  }
}

// 三个对照只变脚部证据或移动方式。原地换重心、以另一脚为支点翻脚，均能产生假的双侧极值。
function steppedScene(mode:"walk"|"lunge"|"pivot"|"ramp",reverse=false) {
  const {run,plane}=movingScene("",reverse);
  const depth=mode==="walk" || mode==="lunge";
  for (const f of run.frames) {
    const t=f.timestamp,phase=Math.max(0,1-Math.abs(t-5)/2),lean=(2*phase-1)*24;
    for (const p of f.persons) {
      const side=(p.targetDancerId!-2)*(reverse?-1:1),front=side?phase:1-phase;
      const centre=500+32*(t-5);
      const x=depth ? 500+side*210 :
        centre+side*(mode==="pivot"?194+lean:139+7*t+2.5*Math.cos(Math.PI*t));
      const y=depth ? 480+36*front : p.footPoint.y;
      p.footPoint={x,y};
      p.bbox={x1:x-48,x2:x+48,y1:y-H+(depth?5-32*front:0),y2:y+(depth?5:0)};
      for (const k of p.keypoints) {
        assert.ok(k.name);
        const left=k.name.startsWith("left");
        k.x=x+(mode==="pivot" && side && k.name.endsWith("ankle") ?
          (left?1:-1)*lean*side : left?-12:12);
        if (depth) k.y=k.name.endsWith("hip") ? 390+8*front : k.name.endsWith("knee") ? y-50 :
          mode==="lunge" && left ? 480 : y;
      }
      if (mode==="ramp" && t>=7.2) p.identityConfidence=.8;
    }
    f.detectionCandidates=structuredClone(f.persons);
  }
  alignMovingScene({run,plane});
  return {run,plane};
}

test("行进中前后翻层，两翼与中间交换深度，两只脚都随动",()=>{
  for (const reversed of [false,true]) {
    const {run,plane}=steppedScene("walk",reversed);
    const next=withMotionStops(run,plane,3,1.5);
    assert.equal(next.formations.length,3);
    assert.equal(next.segments[1].holdSource,"pose");
    const c=next.formations[1];
    assert.ok(Math.abs(c.videoTime-5)<.31);
    assert.ok(c.dancers[1].y<Math.min(c.dancers[0].y,c.dancers[2].y));
    assert.deepEqual([next.formations[0],next.formations[2]],run.formations);
  }
});

for (const mode of ["lunge","pivot","ramp"] as const) {
  test("行进构图排除单脚点地、绕脚转动和有细小横摆的匀速移动 "+mode,()=>{
    const {run,plane}=steppedScene(mode);
    assert.ok(buildTrajectories(run,run.formations,null,{ground:plane,followVideo:true}).motion);
    assert.ok(withMotionStops(run,plane,3,1.5)===run);
  });
}

function movingScene(cause="",reverse=false) {
  const {run,plane}=plantedRows();
  const sign=reverse?-1:1;
  // 三人一边平移一边从两翼向中间合拢，再向外展开。中间的人始终靠前。
  const phase=(t:number)=>Math.max(0,1-Math.abs(t-5)/2);
  const cx=(t:number)=>500+40*(t-5);
  const scale=(t:number)=>cause==="zoom"?1-.4*phase(t):1;
  run.frames=framesOf([1,2,3].map(id=>({id,at(t:number) {
    const r=cause==="zoom"||cause==="parallel"?0:cause==="linear"?t/10:phase(t);
    const wing=id-2,w=(230-112*r)*scale(t),z=cause==="flat"?0:wing?-20:26;
    return {x:(cx(t)+sign*wing*w)/10,y:(500+z*scale(t))/10};
  }})));
  for (const f of run.frames) {
    addVisibleJoints(f);
    for (const p of f.persons) {
      const id=p.targetDancerId!,{x,y}=p.footPoint,t=f.timestamp;
      p.keypoints.push({name:"left_knee",x:x-10,y:y-45,score:.98});
      p.bbox.y1=y-scale(t)*H;
      for (const k of p.keypoints) {
        assert.ok(k.name);
        k.y=y+(k.y-y)*scale(t);
        if (cause==="planted" && k.name.endsWith("ankle")) k.x+=sign*(id-2)*112*phase(t);
      }
      if (t===5&&cause==="weak") p.identityConfidence=.8;
    }
    f.detectionCandidates=structuredClone(f.persons);
    if (f.timestamp===5 && cause==="extra") f.detectionCandidates.push(structuredClone(f.persons[0]));
  }
  alignMovingScene({run,plane});
  if (cause==="missing") run.frames.splice(50,1);
  if (cause==="hand") run.formations[1].isManuallyEdited=true;
  if (cause==="range") {run.formations[0].startTime=.5;run.formations[0].endTime=3.9;}
  return {run,plane};
}

test("明明是同一段先合后开，后面跨过旧卡的更宽造型不能抢走这次变化",()=>{
  const {run}=movingScene();
  const tail=run.frames[run.frames.length-1];
  for (let j=1;j<=30;j++) {
    const f=structuredClone(tail),w=230+90*Math.min(1,j/15),centre=700-120*Math.min(1,j/15);
    f.timestamp+=j/10;
    for (const p of f.persons) {
      const dx=centre+(p.targetDancerId!-2)*w-p.footPoint.x;
      p.footPoint.x+=dx;
      p.bbox.x1+=dx;p.bbox.x2+=dx;
      for (const k of p.keypoints) k.x+=dx;
    }
    f.detectionCandidates=structuredClone(f.persons);
    run.frames.push(f);
  }
  const events=shapeChanges(run,run.frames,new Map()).filter(q=>q.first>2 && q.last<8);
  assert.equal(events.length,1);
  assert.ok(Math.abs(events[0].best.rep.t-5)<.31);
});

test("画面缩放与同步屈膝抵消框高变化，地面仍为相似图形，不能当收展",()=>{
  const {run,plane}=movingScene("zoom");
  for (const f of run.frames) {
    for (const p of f.persons) {
      p.bbox.y1=p.bbox.y2-H;
      for (const k of p.keypoints) {
        assert.ok(k.name);
        if (k.name.endsWith("hip")) k.y=p.footPoint.y-90;
      }
    }
    f.detectionCandidates=structuredClone(f.persons);
  }
  assert.equal(shapeChanges(run,run.frames,new Map()).length,0);
  assert.ok(withMotionStops(run,plane,3,1.5)===run);
});

test("行进中两翼先合再开，记录紧凑时刻但不改变走动，镜像次序一致",()=>{
  for (const reverse of [false,true]) {
    const {run,plane}=movingScene("",reverse),copy=structuredClone(run);
    const next=withMotionStops(run,plane,3,1.5);
    assert.equal(next.formations.length,3);
    assert.equal(next.segments[1].holdSource,"pose");
    const t=next.formations[1].videoTime;
    assert.ok(Math.abs(t-5)<.31,String(t));
    assert.deepEqual(next.formations.filter((_,i)=>i!==1),run.formations);
    assert.equal(next.formationTransitions.length,2);
    assert.equal(withMotionStops(next,plane,4,1.5),next);
    const view=(r:AutoFormationAnalysisRun)=>{
      const m=buildTrajectories(r,r.formations,null,{ground:plane,followVideo:true});
      const l=buildFormationTimeline(r.formations,r.segments,10);
      return (u:number)=>stageAtTime(l,u,m).dancers.sort((p,q)=>p.id-q.id);
    };
    const a=view(run),b=view(next);
    for (const f of run.frames) {
      assert.deepEqual(a(f.timestamp).map(p=>[p.id,p.x,p.y]),b(f.timestamp).map(p=>[p.id,p.x,p.y]));
    }
    assert.ok(b(t+.1)[1].x>b(t-.1)[1].x);
    assert.deepEqual(run,copy);
  }
});

import { choreographyReducer, initialChoreographyState, type ChoreographyState } from "../src/state/ChoreographyContext";

test("首次逐帧调号没有补号或路线候选也保留全曲跟看，旧档不推断",()=>{
  const {run,plane}=movingScene();
  const q=withMotionStops(run,plane,3,1.5),card=q.formations[1];
  q.targetPoints=q.frames[0].persons.map(p=>p.footPoint);
  const options={ground:plane,followVideo:true};
  const before=buildTrajectories(q,q.formations,null,options);
  assert.ok(before.motion);
  assert.ok(!q.identity?.routeEvidence?.length && !q.identity?.numberingBasis);
  const swap=(s:ChoreographyState)=>choreographyReducer(s,{type:"SWAP_DANCERS_FROM",
    payload:{time:card.videoTime,a:2,b:3}});
  const state:ChoreographyState={...initialChoreographyState,
    choreography:{...initialChoreographyState.choreography,formations:q.formations},
    autoAnalysis:{...q,applicationStatus:"applied"}};
  const changed=swap(state),run2=changed.autoAnalysis!;
  assert.equal(run2.identity?.corrections?.length,1);
  const after=buildTrajectories(run2,changed.choreography.formations,null,options);
  assert.ok(after.motion,"首次调号后仍能跟随视频");
  for (const t of [2,4,6,8]) {
    const at=(s:ChoreographyState,m:typeof before)=>stageAtTime(buildFormationTimeline(
      s.choreography.formations,s.autoAnalysis!.segments,10),t,m).dancers;
    for (const d of at(state,before)) {
      const id:number=t>=run2.identity!.corrections![0].time && d.id!==1 ? 5-d.id : d.id;
      const p=at(changed,after).find(v=>v.id===id)!;
      assert.deepEqual([p.x,p.y],[d.x,d.y]);
    }
  }
  const legacy={...run2,identity:{...run2.identity!,numberingBasis:undefined}};
  assert.ok(!buildTrajectories(legacy,changed.choreography.formations,null,options).motion);
  assert.equal(swap({...changed,autoAnalysis:legacy}).autoAnalysis?.identity?.numberingBasis,undefined);
});

test("重切首次调号按区间内双方实框保留编号来源，不倒推旧档或区间外的观测",()=>{
  const {run,plane}=plantedRows();
  run.frames=framesOf([22,50,78].map((x,i)=>({id:i+1,at(t:number){
    const inward=Math.max(0,Math.min(1,2-Math.abs(t-5)));
    return {x:x+(1-i)*12*inward,y:50};
  }})));
  run.frames.forEach(addVisibleJoints);
  alignMovingScene({run,plane});
  run.targetPoints=run.frames[0].persons.map(p=>p.footPoint);
  const swap=(r:AutoFormationAnalysisRun)=>rebuildWithSwap(r,null,3,2,3,{endTime:7});
  const rebuilt=swap(run);
  assert.deepEqual(rebuilt.identity?.numberingBasis,{labels:0,clicks:0});
  assert.ok(buildTrajectories(rebuilt,rebuilt.formations,null,{ground:plane,followVideo:true}).motion);
  const legacy={...rebuilt,identity:{...rebuilt.identity!,numberingBasis:undefined}};
  assert.equal(swap(legacy).identity?.numberingBasis,undefined);
  for (const frame of run.frames) if (frame.timestamp>=3 && frame.timestamp<7) {
    frame.persons[1].keypoints=[];
    frame.detectionCandidates=structuredClone(frame.persons);
  }
  assert.equal(swap(run).identity?.numberingBasis,undefined);
});

test("删卡后首次对调重算仍保留其余区间的编号来源与跟看，旧档不倒猜",()=>{
  const {run:template,plane}=plantedRows();
  const frames=framesOf([22,50,78].map((x,i)=>({id:i+1,at(t:number){
    const inward=Math.max(0,Math.min(1,2-Math.abs(t-5)));
    const late=Math.max(0,Math.min(1,2-Math.abs(t-13)));
    return {x:x+(1-i)*12*inward,y:50+(i-1)*14*late};
  }})),18);
  frames.forEach(addVisibleJoints);
  const first=frames[0];
  const run=assembleFormationRunFromFrames({
    frames,expectedPeople:3,sampleFps:FPS,maxFormations:10,minStableSeconds:1.5,calibration:null,
    platform:template.platform,model:template.model,engine:template.engine,
    targetPoints:first.persons.map(p=>p.footPoint),
    identity:{...template.identity!,clicks:[{pts:0,points:first.persons.map((p,j)=>({
      dancer:j+1,x:p.footPoint.x/1000,y:p.footPoint.y/1000}))}],corrections:[]},
  });
  assert.ok(!run.identity?.routeEvidence?.length);
  assert.equal(continuityView(run).proposals.size,0);
  const base:ChoreographyState={...initialChoreographyState,
    choreography:{...initialChoreographyState.choreography,formations:run.formations},
    formationTransitions:run.formationTransitions,
    autoAnalysis:{...run,applicationStatus:"applied"}};
  const removing=run.formations.find(f=>f.videoTime>11.5 && f.videoTime<14.5)!;
  assert.ok(removing);
  const gone=choreographyReducer(base,{type:"DELETE_FORMATION",payload:removing.formationId});
  const prior=gone.autoAnalysis!;
  assert.equal(prior.identity?.removedSpans?.length,1);
  const out=swapKeepingEdits(prior,null,{formations:gone.choreography.formations,transitions:gone.formationTransitions},3.5,2,3,undefined,{endTime:6.5})!;
  assert.ok(out);
  assert.deepEqual(out.analysis.identity?.numberingBasis,{labels:0,clicks:0});
  const after=buildTrajectories(out.analysis,out.formations,null,{ground:plane,followVideo:true});
  assert.ok(after.motion,"删卡后首次调号重算仍保留其余时段跟看");
  assert.ok(after.motion.leg(2,4,6),"删卡外区间实测轨迹可用");
  assert.equal(after.motion.leg(2,11.5,14.5),undefined,"删卡附近停止跟随");
  const legacy={...out.analysis,identity:{...out.analysis.identity!,numberingBasis:undefined}};
  assert.equal(rebuildWithSwap(legacy,null,3.5,2,3,{endTime:6.5}).identity?.numberingBasis,undefined);
});

test("读档留下的零长度删段与跟看、首次调号同一口径：补编号来源并保留其余时段跟看",()=>{
  const {run:template,plane}=plantedRows();
  const frames=framesOf([22,50,78].map((x,i)=>({id:i+1,at(t:number){
    const inward=Math.max(0,Math.min(1,2-Math.abs(t-5)));
    const late=Math.max(0,Math.min(1,2-Math.abs(t-13)));
    return {x:x+(1-i)*12*inward,y:50+(i-1)*14*late};
  }})),18);
  frames.forEach(addVisibleJoints);
  const first=frames[0];
  const run=assembleFormationRunFromFrames({
    frames,expectedPeople:3,sampleFps:FPS,maxFormations:10,minStableSeconds:1.5,calibration:null,
    platform:template.platform,model:template.model,engine:template.engine,
    targetPoints:first.persons.map(p=>p.footPoint),
    identity:{...template.identity!,clicks:[{pts:0,points:first.persons.map((p,j)=>({
      dancer:j+1,x:p.footPoint.x/1000,y:p.footPoint.y/1000}))}],corrections:[]},
  });
  const base:ChoreographyState={...initialChoreographyState,
    choreography:{...initialChoreographyState.choreography,formations:run.formations},
    formationTransitions:run.formationTransitions,
    autoAnalysis:{...run,applicationStatus:"applied"}};
  const removing=run.formations.find(f=>f.videoTime>11.5 && f.videoTime<14.5)!;
  const gone=choreographyReducer(base,{type:"DELETE_FORMATION",payload:removing.formationId});
  // 删「存此刻」卡留下的是起止相同的一点。读档清洗保留它，下游不能把它当坏数据。
  const point=removing.videoTime;
  const removedSpans=normalizeStoredRemovedSpans([{start:point,end:point}]);
  assert.deepEqual(removedSpans,[{start:point,end:point}]);
  const prior={...gone.autoAnalysis!,identity:{...gone.autoAnalysis!.identity!,removedSpans}};
  const current={formations:gone.choreography.formations,transitions:gone.formationTransitions};
  const out=swapKeepingEdits(prior,null,current,3.5,2,3,undefined,{endTime:6.5})!;
  assert.ok(out);
  assert.deepEqual(out.analysis.identity?.numberingBasis,{labels:0,clicks:0},"零长度删段不再挡住编号来源");
  assert.ok(!out.formations.some(f=>Math.abs(f.videoTime-point)<.05),"删掉的那一刻重算后仍不回来");
  const after=buildTrajectories(out.analysis,out.formations,null,{ground:plane,followVideo:true});
  assert.ok(after.motion,"零长度删段不让整段跟看停用");
  assert.ok(after.motion.leg(2,4,6),"删点外区间实测轨迹可用");
  for (const bad of [{start:point,end:point-.1},{start:-1,end:-1},{start:point,end:Infinity}]) {
    const broken={...prior,identity:{...prior.identity,removedSpans:[bad]}};
    const kept=swapKeepingEdits(broken,null,current,3.5,2,3,undefined,{endTime:6.5});
    assert.equal(kept?.analysis.identity?.numberingBasis,undefined,"读档会剔除的删段仍不作证："+JSON.stringify(bad));
  }
});

function editablePose() {
  const {run,plane}=movingScene();
  const q=withMotionStops(run,plane,3,1.5),card=q.formations[1],formationId=card.formationId;
  const state:ChoreographyState={...initialChoreographyState,
    choreography:{...initialChoreographyState.choreography,formations:q.formations},
    autoAnalysis:{...q,applicationStatus:"applied"}};
  const show=(s:ChoreographyState,t=card.videoTime,useRaw=false)=>{
    const forms=s.choreography.formations,analysis=s.autoAnalysis!;
    const m=buildTrajectories(analysis,forms,null,{ground:plane,followVideo:true,useRaw});
    return stageAtTime(buildFormationTimeline(forms,analysis.segments,10),t,m);
  };
  return {state,show,card,formationId,segment:q.segments[1]};
}

for (const action of ["拖动","调时","交换"]) test("行进造型恢复后继续跟看："+action,()=>{
  const {state,show,card,formationId,segment}=editablePose();
  const change=(s:ChoreographyState,back:boolean)=>{
    if (action==="交换") return choreographyReducer(s,{type:"SWAP_DANCERS_FROM",payload:{formationId,time:card.videoTime,a:2,b:3}});
    if (action==="调时") return choreographyReducer(s,{type:"SET_FORMATION_RANGE",payload:{formationId,
      startTime:segment.startTime-(back?0:.1),endTime:segment.endTime+(back?0:.1)}});
    return choreographyReducer(s,{type:"UPDATE_FORMATION_DANCERS",payload:{formationId,
      dancers:card.dancers.map(d=>d.id===3 && !back?{...d,x:d.x+.2}:d)}});
  };
  const changed=change(state,false),restored=change(changed,true);
  assert.ok(show(state).moves.length);
  assert.equal(show(changed).moves.length,0);
  assert.deepEqual(show(restored).moves,show(state).moves);
  assert.equal(show(restored).block?.ownRange,undefined);
  assert.deepEqual(show(choreographyReducer(restored,{type:"UNDO_FORMATION_EDIT"})).moves,[]);
});

test("拖动后手设前后层再恢复原始坐标，仍保持手改锁；还原前后层后才解锁",()=>{
  const {state,show,card,formationId}=editablePose();
  const update=(s:ChoreographyState,dancers:FormationDancer[])=>choreographyReducer(s,{
    type:"UPDATE_FORMATION_DANCERS",payload:{formationId,dancers},
  });
  const layerTarget=card.dancers[0];
  const nextLayer=layerTarget.depthLayer==="front" ? "back" : "front";
  const moved=update(state,card.dancers.map(d=>d.id===3 ? {...d,x:d.x+.2} : d));
  const layered=update(moved,applyDancerDepthLayer(moved.choreography.formations[1].dancers,layerTarget.id,nextLayer));
  const raw=new Map((card.rawDancers ?? card.dancers).map(d=>[d.id,d]));
  const restoredXY=update(layered,layered.choreography.formations[1].dancers.map(d=>({...d,x:raw.get(d.id)!.x,y:raw.get(d.id)!.y})));
  const lockedCard=restoredXY.choreography.formations[1];
  assert.equal(lockedCard.isManuallyEdited,true,"仍有手设前后层时不得解锁");
  assert.equal(lockedCard.dancers.find(d=>d.id===layerTarget.id)?.depthLayer,nextLayer);
  assert.deepEqual(show(restoredXY).moves,[]);
  const restoredAll=update(restoredXY,applyDancerDepthLayer(lockedCard.dancers,layerTarget.id,layerTarget.depthLayer!));
  assert.equal(restoredAll.choreography.formations[1].isManuallyEdited,false);
  assert.deepEqual(show(restoredAll).moves,show(state).moves);
});

test("旧档识别结果缺前后层：手设后恢复坐标仍锁定，撤回手设前后层后解锁并恢复跟看",()=>{
  const pose=editablePose();
  const {card,formationId,show}=pose;
  const layerTarget=card.dancers[0];
  const strip=(f:Formation)=>f.formationId!==formationId ? f : {...f,dancers:f.dancers.map(d=>{
    if (d.id!==layerTarget.id) return d;
    const {depthLayer:_layer,...rest}=d;
    return rest;
  })};
  const state:ChoreographyState={...pose.state,
    choreography:{...pose.state.choreography,formations:pose.state.choreography.formations.map(strip)},
    autoAnalysis:{...pose.state.autoAnalysis!,formations:pose.state.autoAnalysis!.formations.map(strip)}};
  const current=(s:ChoreographyState)=>s.choreography.formations[1];
  const recognised=state.autoAnalysis!.formations[1].dancers;
  assert.equal(recognised.find(d=>d.id===layerTarget.id)!.depthLayer,undefined);
  assert.ok(show(state).moves.length);
  const update=(s:ChoreographyState,dancers:FormationDancer[])=>choreographyReducer(s,{
    type:"UPDATE_FORMATION_DANCERS",payload:{formationId,dancers},
  });
  const moved=update(state,current(state).dancers.map(d=>d.id===3 ? {...d,x:d.x+.2} : d));
  const raw=new Map((card.rawDancers ?? card.dancers).map(d=>[d.id,d]));
  for (const layer of ["front","middle","back"] as const) {
    const layered=update(moved,applyDancerDepthLayer(current(moved).dancers,layerTarget.id,layer));
    const restoredXY=update(layered,current(layered).dancers.map(d=>({...d,x:raw.get(d.id)!.x,y:raw.get(d.id)!.y})));
    assert.equal(current(restoredXY).isManuallyEdited,true,"显式手设仍锁定："+layer);
    const target=current(restoredXY).dancers.find(d=>d.id===layerTarget.id)!;
    assert.equal(canRevertDepthLayer(target,recognised),true);
    const reverted=update(restoredXY,revertDancerDepthLayer(current(restoredXY).dancers,layerTarget.id,recognised));
    assert.equal("depthLayer" in current(reverted).dancers.find(d=>d.id===layerTarget.id)!,false);
    assert.equal(current(reverted).isManuallyEdited,false,"撤回手设前后层后解锁："+layer);
    assert.deepEqual(show(reverted).moves,show(state).moves);
    assert.deepEqual(show(choreographyReducer(reverted,{type:"UNDO_FORMATION_EDIT"})).moves,[],"撤回本身可撤销");
  }
});

test("行进造型确认只消除代表帧本人的估位提示",()=>{
  const {state,show,card,formationId}=editablePose();
  for (const frame of state.autoAnalysis!.frames) if (Math.abs(frame.timestamp-card.videoTime)<.15) {
    for (const p of frame.persons) p.identityConfidence=.8;
  }
  const confirmed=choreographyReducer(state,{type:"CONFIRM_FORMATION_REVIEW",payload:formationId});
  const hints=(s:ChoreographyState,t:number,raw=false)=>show(s,t,raw).dancers.filter(d=>d.depthUncertain).map(d=>d.id);
  assert.ok(hints(state,card.videoTime).length);
  assert.ok(hints(confirmed,card.videoTime+.1).length);
  for (const raw of [false,true]) assert.deepEqual(hints(confirmed,card.videoTime,raw),[]);
});

test("跟看中间造型时画出正在走的整步，保留当前卡和编辑目标，完整路线不重复",()=>{
  for (const reverse of [false,true]) {
    const {run,plane}=movingScene("",reverse);
    const q=withMotionStops(run,plane,3,1.5),target=q.formations[1].formationId;
    for (const raw of [false,true]) for (const flip of [false,true]) {
      const line=mirrorTimeline(buildFormationTimeline(q.formations,q.segments,10),flip);
      const m=mirrorTrajectories(buildTrajectories(q,q.formations,null,{ground:plane,followVideo:true,useRaw:raw}),flip);
      const id=reverse?1:3,at=(t:number)=>stageAtTime(line,t,m);
      const p=m.holds?.get(target)?.get(id);
      const step=p?.poseInterval?.moves.find(s=>s.start<5 && s.end>5);
      assert.ok(step && step.start>=line[1].start && step.end>line[1].end);
      const points=m.motion!.leg(id,step.start,step.end)!;
      assert.ok(points.length>5);
      assert.equal(at(step.start-.05).moves.some(d=>d.id===id),false);
      for (const t of [step.start,5,line[1].end]) {
        const current=at(t);
        assert.equal(current.phase,"hold");
        assert.equal(current.block?.formationId,target);
        assert.equal(current.next,null);
        const route=current.moves.find(d=>d.id===id);
        assert.ok(route?.path,"整步不能在卡内消失");
        assert.deepEqual(route.path.map(a=>[a.t,a.x,a.y]),points.map(a=>[a.t,flip?100-a.x:a.x,a.y]));
        assert.equal(nextStepFor(line,current,t,id,m,true),null);
        const simple=videoStage(current,null,null,m.motion);
        const full=videoStage(current,null,routesFrom(line,target,m,t),m.motion);
        assert.deepEqual(simple.moment.dancers,full.moment.dancers);
        const paths=[...full.moment.moves,...full.routes?.moves??[]].filter(d=>d.id===id);
        assert.equal(paths.length,1);
        assert.ok(paths[0].path![0].t<=step.start && paths[0].path![paths[0].path!.length-1].t>=step.end);
        const point=simple.moment.moves.find(d=>d.id===id)!.path!.find(p=>p.t===t)!;
        const shown=simple.moment.dancers.find(d=>d.id===id)!;
        assert.deepEqual([point.x,point.y],[shown.x,shown.y]);
      }
      const held=at(5);
      assert.ok(!held.moves.some(d=>d.id===2),"原地的小幅晃动不额外画线");
      for (const flag of ["estimated","ownRange","byHand"] as const) {
        const changed=line.map((b,i)=>i===1?{...b,[flag]:true}:b);
        assert.deepEqual(stageAtTime(changed,5,m).moves,[]);
      }
    }
  }
});

test("卡内整步与完整路线部分重叠时只裁剪重叠前缀，保留后续路段与下一卡终点",()=>{
  const camera={width:1000,focal:800,centreDepth:40};
  const motion={camera} as Motion;
  const linePath=(t0:number,t1:number,x0:number,x1:number,y:number):TrajectoryPath["points"]=>
    Array.from({length:Math.round((t1-t0)*10)+1},(_,k)=>{
      const t=Math.round((t0+k*.1)*100)/100;
      const u=(t-t0)/(t1-t0);
      return {t,x:x0+(x1-x0)*u,y,kind:"seen" as const};
    });
  const cur1=linePath(1,4,20,45,50),lat1=linePath(2,8,28.33,80,50);
  const cur2=linePath(1,7.7,20,78,60),lat2=linePath(2,8,29,80,60);
  const cur3=linePath(1,2,20,30,40),lat3=linePath(2,6,30,70,40);
  const cur4=[...linePath(1,4,20,44.5,55),{t:4.05,x:45,y:55,kind:"seen" as const}],lat4=linePath(2,8,28,80,55);
  const moment={
    phase:"hold" as const,block:null,next:null,progress:0,
    dancers:[dancer(1,35,50),dancer(2,40,60),dancer(3,30,40),dancer(4,35,55)],
    moves:[
      {id:1,from:cur1[0],to:cur1[cur1.length-1],path:cur1},
      {id:2,from:cur2[0],to:cur2[cur2.length-1],path:cur2},
      {id:3,from:cur3[0],to:cur3[cur3.length-1],path:cur3},
      {id:4,from:cur4[0],to:cur4[cur4.length-1],path:cur4},
    ],
  };
  const routes={
    formationId:"F1",
    moves:[
      {id:1,from:lat1[0],to:lat1[lat1.length-1],path:lat1},
      {id:2,from:lat2[0],to:lat2[lat2.length-1],path:lat2},
      {id:3,from:lat3[0],to:lat3[lat3.length-1],path:lat3},
      {id:4,from:lat4[0],to:lat4[lat4.length-1],path:lat4},
    ],
  };
  for (const mix of [undefined,.5,0]) {
    const out=videoStage({...moment,...(mix!==undefined?{cameraMix:mix}:{})},null,routes,motion);
    const byId=(id:number)=>out.routes?.moves.find(m=>m.id===id);
    const m1=byId(1);
    assert.ok(m1?.path,"有后续移动的重叠完整路线应保留未重叠后半段");
    assert.equal(m1.path[0].t,4);
    assert.equal(m1.path[m1.path.length-1].t,8);
    assert.deepEqual([m1.from.x,m1.from.y],[m1.path[0].x,m1.path[0].y]);
    assert.deepEqual([m1.to.x,m1.to.y],[m1.path[m1.path.length-1].x,m1.path[m1.path.length-1].y]);
    assert.equal(byId(2),undefined,"剩余尾段不足移动门槛时仍应去重");
    const m3=byId(3);
    assert.ok(m3?.path && m3.path[0].t===2 && m3.path[m3.path.length-1].t===6,"相接不重叠的预览保持完整");
    const m4=byId(4);
    assert.ok(m4?.path && Math.abs(m4.path[0].t-4.05)<1e-6 && m4.path[m4.path.length-1].t===8,"跨采样点截断也从当前终点起接续");
  }
});

test("行进构图不把同行、匀速张开、变焦或缺帧换号冒充两翼转折",()=>{
  for (const cause of ["parallel","linear","zoom","flat","planted","weak","missing","extra","hand","range","limit"]) {
    const {run,plane}=movingScene(cause);
    assert.equal(withMotionStops(run,plane,cause==="limit"?2:3,1.5),run,cause);
  }
});

function poseScene(cause="") {
  const {run,plane}=plantedRows();
  const steps=cause==="two" ? [3.9,6.1] : [5];
  const xs=[22,50,78];
  run.frames=framesOf(xs.map((x,i)=>({id:i+1,at(t:number) {
    const travel=steps.reduce((dx,u,j)=>dx+(j?-1:1)*Math.max(0,Math.min(1,(1.3-Math.abs(t-u))/.95)),0);
    const swing=i===1 ? (cause==="slide"?12:1.5)*Math.max(-1,Math.min(1,t-5)) : 0;
    return {x:x+(cause==="repeat"?0:13)*travel+swing,y:50};
  }})));
  for (const f of run.frames) {
    addVisibleJoints(f);
    const t=f.timestamp;
    // 前后交叉期间有低分框，只在造型附近有足够的全员实框。不会触发长时段停稳判定。
    if (!steps.some(u=>Math.abs(u-t)<.31)) {
      if (t>2.5 && t<7.5) {
        f.persons[0].confidence=.7;
        f.detectionCandidates=structuredClone(f.persons);
      }
      continue;
    }
    for (const p of f.persons) {
      const id=p.targetDancerId!;
      if (id===2 || (id===3 && cause==="one")) continue;
      if (cause==="asynchronous" && ((id===3 && t<=5) || (id===1 && t>5))) continue;
      const {x,y}=p.footPoint;
      if (cause==="flat") {p.bbox.x1=x-H;p.bbox.x2=x+H;}
      if (cause==="low") p.confidence=.7;
      if (cause==="inferred") p.identityConfidence=.8;
      if (cause==="ankle") p.keypoints=p.keypoints.filter(k=>k.name!=="left_ankle");
      if (cause==="duplicate") p.keypoints[2].name="right_ankle";
      if (cause==="unstable") p.keypoints.filter(k=>k.name?.endsWith("ankle")).forEach(k=>k.x+=Math.round(t*10)%2?42:0);
      p.keypoints.push({name:"right_knee",x:x+20,y:cause==="above"?y-35:y,score:.98});
    }
    f.detectionCandidates=structuredClone(f.persons);
    if (cause==="borrow") f.detectionCandidates!.pop();
  }
  if (cause==="dropped") run.frames.splice(50,1);
  if (cause==="manual") run.formations[0].isManuallyEdited=true;
  if (cause==="trim") {run.formations[1].startTime=7; run.formations[1].endTime=10;}
  if (cause==="unlinked") run.formationTransitions=[];
  return {run,plane};
}

test("真落地和双脚短暂折返虽有相同首尾，整段切卡必须能区分",()=>{
  const unit=(x:number)=>Math.max(0,Math.min(1,x));
  for (const step of [[],[0,2,5,5,2,0],[0,6,6,0,0,0]]) {
    const {run,plane}=plantedRows();
    plane.unitsPerBody=16;
    run.frames=framesOf([1,2,3].map(id=>({id,at(t:number) {
      const j=Math.round(t*10)-20;
      const x=500+(id-2)*(250+112*Math.max(unit((1.4-t)/1.2),unit((t-2.95)/.85)));
      const y=id===2 ? 500-16*unit(-j/2)+(step.length?16*unit((j-9)/2):20*unit((j-10)/2))+(step[j]??0) : 500;
      return {x:x/10,y:y/10};
    }})),4);
    for (const frame of run.frames) {
      addVisibleJoints(frame);
      for (const p of frame.persons) {
        const {x,y}=p.footPoint,h=y-300;
        p.bbox={x1:x-90,x2:x+90,y1:y+12-h,y2:y+12};
        p.confidence=.99;
        p.keypoints=p.keypoints.map((k,i)=>({...k,score:.99,x:x+(i%2?1:-1)*h*(i<2?.06:.1),y:i<2?y-.48*h:y}));
      }
      frame.detectionCandidates=structuredClone(frame.persons);
    }
    run.formations=run.formations.map((f,i)=>{
      const frame=run.frames[i?39:1];
      const dancers=f.dancers.map((d,j)=>{
        const {x,y}=frame.persons[j].footPoint;
        return {...d,...groundToStage(plane,x,y,1000)};
      });
      return {...f,videoTime:frame.timestamp,dancers,rawDancers:dancers.map(d=>({...d,y:d.y-(d.id===2?2:0)}))};
    });
    run.segments=run.segments.map((s,i)=>({...s,startTime:i?3.8:0,endTime:i?4:.2,dancers:run.formations[i].dancers,
      representativeTime:run.formations[i].videoTime,positionFrameTimestamps:[run.formations[i].videoTime],
      sourceFrameTimestamps:i?[3.8,3.9,4]:[0,.1,.2],expectedPeople:3,detectedPeople:3}));
    run.formationTransitions=buildFormationTransitions(run.segments);
    const saved=structuredClone(run),next=withMotionStops(run,plane,4,1.5);
    assert.deepEqual(run,saved);
    if (step.length) assert.equal(next.segments.length,2,step.join(","));
    else {
      assert.equal(next.segments.length,3);
      assert.equal(next.segments[1].holdSource,"motion");
      assert.equal(next.segments[1].representativeTime,2.2);
    }
  }
});

test("落地时全程平滑带进窗外腾空，只有另一时钟已独立证实的同一刻才允许复测脚下深度",()=>{
  const {plane}=roundTripScene();
  function sample(cause:string) {
    const path:TrajectoryPath["points"]=[];
    const rows:Pose[]=Array.from({length:6},(_,j)=>{
      const x=500+(cause==="hip" ? 4*j : 0);
      const y=500+(cause==="walk" ? j : cause==="return" && (j===2 || j===3) ? 3 : 0);
      const p=person(1,x,y);
      if (cause==="inferred" && !j) p.identityConfidence=.8;
      p.bbox.y2+=cause==="box" ? 3*j : 0;
      const feet=["left_ankle","right_ankle"].map((name,i)=>({
        name:cause==="same" ? "left_ankle" : name,score:.98,x:500+(i?30:-30)+(cause==="slide"?7*j:0),
        y:y-(i && cause==="lift" ? 20 : 0)}));
      if (cause==="one" && !j) feet.pop();
      p.keypoints=feet;
      path.push({x:50+(cause==="across" ? .18*j : 0),
        y:cause==="far" ? 40+.2*j : cause==="noise" ? 50+.21*(j%2) : 50-(5-j)**2*.04,
        t:j/10,kind:cause==="borrowed" && !j ? "filled" : "seen"});
      return {t:j/10,order:"1",actors:[{person:p,hip:{x,y:380},height:200,feet,floor:y}]};
    });
    const saved=structuredClone({path,rows}),inner=rows.slice(0,4);
    assert.equal(measureRest(rows,inner,[path],plane),undefined,cause);
    const result=measureRest(rows,inner,[path],plane,{time:cause==="other" ? .4 : .2,imageHeight:1000});
    assert.deepEqual({path,rows},saved);
    return {result,path};
  }
  const {result,path}=sample("landing");
  assert.ok(result);
  assert.equal(result.cast[0].point,path[1]);
  assert.ok(result.speed<=.15);
  for (const cause of ["other","walk","return","hip","box","slide","one","same","lift","inferred","borrowed","across","noise","far"])
    assert.equal(sample(cause).result,undefined,cause);
});

test("走位中间的造型不让时间条把两截动作各延长到一秒",()=>{
  const span={start:4.2,end:5.2};
  const tracks=(a:number,b:number,moves:{start:number;end:number}[])=>{
    const points=[{x:30,y:40,t:a,kind:"seen" as const},{x:50,y:50,t:b,kind:"seen" as const}];
    const path:TrajectoryPath={points,activePoints:points,start:points[0],end:points[1],continuous:true,videoClock:true,moves};
    path.poseInterval={start:2,end:8,moves:[span]};
    return new Map([[1,path]]);
  };
  const all=transitionActiveSpans(tracks(2,8,[span]),2,8);
  assert.deepEqual(all,[{start:4,end:5.4}]);
  const right=transitionActiveSpans(tracks(5,8,[{start:5,end:5.2}]),5,8);
  assert.deepEqual(right,[{start:5,end:5.4}]);
  assert.deepEqual(transitionActiveSpans(tracks(5.25,8,[]),5.25,8),[{start:5.25,end:5.4}]);
  assert.deepEqual(transitionActiveSpans(tracks(5.6,8,[]),5.6,8),[]);
});

test("同步低位造型保留连续实测时段，不把换脚冻结成全员停顿，也不截掉走位",()=>{
  for (const cause of ["","two","unlinked"]) {
    const {run,plane}=poseScene(cause),saved=structuredClone(run);
    const next=withMotionStops(run,plane,4,1.5);
    const n=cause==="two"?2:1;
    assert.equal(next.formations.length,2+n,cause);
    assert.equal(next.formationTransitions.length,cause==="unlinked"?0:n+1);
    for (const s of next.segments.slice(1,-1)) {
      const t=s.representativeTime;
      assert.equal(s.holdSource,"pose");
      assert.ok(s.endTime-s.startTime>=.3-1e-6);
      assert.ok(s.startTime<=t && t<=s.endTime);
      assert.ok([s.startTime,s.endTime].every(q=>s.sourceFrameTimestamps.includes(q)));
      assert.equal(s.needsReview,true);
      assert.deepEqual(s.reviewReasons?.find(r=>r.kind==="posture")?.dancerIds,[1,3]);
      assert.deepEqual(s.positionFrameTimestamps,[t]);
      assert.ok(s.sourceFrameTimestamps.includes(t));
      assert.ok(s.sourceFrameTimestamps.length>=6);
    }
    const play=(r:AutoFormationAnalysisRun)=>{
      const map=buildTrajectories(r,r.formations,null,{ground:plane,followVideo:true});
      const line=buildFormationTimeline(r.formations,r.segments,10);
      const at=(t:number)=>stageAtTime(line,t,map).dancers.map(d=>[d.id,d.x,d.y]);
      const times=(id:number)=>{
        const spans:{start:number;end:number}[]=[];
        for (let i=1;i<r.formations.length;i++) {
          const key=transitionKey(r.formations[i-1].formationId,r.formations[i].formationId);
          const held=map.holds?.get(r.formations[i].formationId)?.get(id);
          for (const span of [...(map.get(key)?.get(id)?.moves??[]),...(held?.moves??[])]) {
            const last=spans[spans.length-1];
            if (last && last.end===span.start) last.end=span.end;
            else spans.push({...span});
          }
        }
        return spans;
      };
      const track=timelineSegments(line,10,map);
      const moving=(t:number)=>track.some(s=>s.kind==="move" && t>=s.start && t<s.end);
      return {at,times,moving};
    };
    const a=play(run),b=play(next);
    for (let j=201;j<800;j++) assert.equal(a.moving(j/100),b.moving(j/100),cause+" at "+j/100);
    for (const f of run.frames) assert.deepEqual(b.at(f.timestamp),a.at(f.timestamp));
    for (const id of [1,2,3]) assert.deepEqual(b.times(id),a.times(id));
    assert.equal(withMotionStops(next,plane,8,1.5),next);
    assert.deepEqual(run,saved);
  }
});

test("微调邻卡的一人不能让未改造型的全员走位时钟归零",()=>{
  const {run,plane}=poseScene("two");
  const r=withMotionStops(run,plane,4,1.5);
  assert.equal(r.formations.length,4);
  const before=structuredClone(r);
  const play=(cards:Formation[])=>buildTrajectories(r,cards,null,{ground:plane,followVideo:true});
  const old=play(r.formations);
  for (const index of [0,3,1]) {
    const cards=structuredClone(r.formations);
    const changed=cards[index];
    changed.isManuallyEdited=true;
    changed.dancers[0].x+=.01;
    const m=play(cards);
    const timeline=buildFormationTimeline(cards,r.segments,10);
    assert.ok(m.motion);
    for (const t of [timeline[index].start,changed.videoTime,timeline[index].end]) {
      assert.deepEqual(stageAtTime(timeline,t,m).dancers,changed.dancers);
    }
    for (const i of [1,2]) {
      const f=cards[i],hold=m.holds?.get(f.formationId);
      if (i===index) {
        assert.ok(!hold?.size);
        continue;
      }
      assert.equal(hold?.size,3,"edit "+index+" pose "+i);
      for (const id of [1,2,3]) {
        const p:TrajectoryPath=hold!.get(id)!;
        const prior:TrajectoryPath=old.holds!.get(f.formationId)!.get(id)!;
        assert.ok(p.videoClock && p.poseInterval);
        assert.equal(p.points[0].t,timeline[i].start);
        assert.equal(p.points[p.points.length-1].t,timeline[i].end);
        if (index===1) assert.ok(p.poseInterval!.start>=timeline[1].end);
        else {
          assert.deepEqual(p.points,prior.points);
          assert.deepEqual(p.poseInterval,prior.poseInterval);
          assert.deepEqual(p.moves,prior.moves);
        }
      }
    }
  }
  for (const invalid of ["duplicate","other","time"]) {
    const cards=structuredClone(r.formations),a=cards[0];
    a.isManuallyEdited=true;
    if (invalid==="other") a.dancers[0].trackId="different";
    if (invalid==="duplicate") a.dancers[0].id=a.dancers[1].id;
    if (invalid==="time") a.videoTime+=.01;
    assert.ok(!play(cards).holds?.get(cards[1].formationId)?.size,invalid);
  }
  assert.deepEqual(r,before);
});

test("手摆已停稳的卡，下一次造型的起步仍按同一条影片量",()=>{
  const {run,plane}=plantedRows();
  const r=withMotionStops(run,plane,4,1.5);
  assert.equal(r.segments[1].holdSource,"motion");
  const t=Math.round((r.segments[1].endTime+r.segments[2].startTime)*5)/10;
  const pose={...structuredClone(r.formations[1]),formationId:"p",videoTime:t};
  r.formations.splice(2,0,pose);
  r.segments.splice(2,0,{...r.segments[1],segmentId:"p",holdSource:"pose",linkedFormationId:"p",
    startTime:t-.2,representativeTime:t,endTime:t+.2});
  const play=(cards:Formation[])=>buildTrajectories(r,cards,null,{ground:plane,followVideo:true});
  const before=play(r.formations);
  const cards=structuredClone(r.formations);
  cards[1].isManuallyEdited=true;
  cards[1].dancers[0].x+=.01;
  const after=play(cards);
  const line=buildFormationTimeline(cards,r.segments,10);
  assert.deepEqual(stageAtTime(line,cards[1].videoTime,after).dancers,cards[1].dancers);
  assert.equal(before.holds?.get("p")?.size,3);
  for (const id of [1,2,3]) assert.deepEqual(after.holds?.get("p")?.get(id)?.poseInterval,
    before.holds!.get("p")!.get(id)!.poseInterval);
  assert.ok(!after.holds?.get(cards[1].formationId)?.size);
  // 删去较早的那张卡，不得让保留的造型失去自己的卡内路径。
  const cut={...r,formations:r.formations.slice(1),segments:r.segments.slice(1),
    identity:{...r.identity!,removedSpans:[{start:0,end:2}]}};
  const clipped=buildTrajectories(cut,cut.formations,null,{ground:plane,followVideo:true});
  assert.ok(clipped.motion);
  assert.equal(clipped.holds?.get("p")?.size,3);
  assert.ok(!clipped.motion.leg(1,1,7));
});

test("低位造型排除不同步、同脚重复、借框、滑步、旧位置、断帧、手改和名额不足",()=>{
  for (const cause of ["one","asynchronous","flat","low","inferred","ankle","duplicate","unstable","above","borrow",
    "manual","trim","dropped","slide","repeat","limit"]) {
    const {run,plane}=poseScene(cause);
    assert.equal(withMotionStops(run,plane,cause==="limit"?2:3,1.5),run,cause);
  }
});

test("造型复核只在两侧改号，原走位不可跨号，造型仍能独立复测",()=>{
  const {run,plane}=poseScene();
  const old=withMotionStops(run,plane,5,1.5);
  assert.equal(old.formations.length,3);
  const snap=old.segments[1];
  for (const time of [3.2,5]) {
    const endTime=6.5,edit={time,endTime,a:1,b:2,placed:false};
    const identity={...run.identity!,numberingBasis:{labels:0,clicks:0},corrections:[edit]};
    const frames=swapDancersFrom(run.frames,time,1,2,endTime);
    const source={...run,frames,identity},saved=structuredClone(source);
    const map=buildTrajectories(source,source.formations,null,{followVideo:true,ground:plane});
    assert.ok(map.motion);
    assert.equal(map.motion.leg(1,1,9),undefined);
    const fresh=withMotionStops(source,plane,5,1.5);
    assert.deepEqual(source,saved);
    if (time===5) {
      assert.equal(fresh,source,"改号穿过取证区间，无法证明同号，不能用来复测");
      continue;
    }
    assert.equal(fresh.segments.length,3);
    const next=fresh.segments[1];
    assert.equal(next.representativeTime,snap.representativeTime);
    assert.deepEqual(next.sourceFrameTimestamps,snap.sourceFrameTimestamps);
    assert.deepEqual(next.reviewReasons?.find(r=>r.kind==="posture")?.dancerIds,[2,3]);
    for (const d of snap.dancers) {
      const v=next.dancers.find(p=>p.id===(d.id===1?2:d.id===2?1:d.id))!;
      assert.deepEqual([v.x,v.y],[d.x,d.y]);
    }
  }
});

test("一人收腿时全队短暂同姿，只记造型，不冻结原片的步伐",()=>{
  for (const cause of ["plant","lift","swing","travel","swap","lostHip","crowd","same","inferred","manual",
      "unlinked","borrow","trim","dropped","slide","repeat","limit"]) {
    const {run,plane}=poseScene(cause);
    for (const f of run.frames) {
      const t=f.timestamp;
      if (t<4.7 || t>5.3) continue;
      for (const p of f.persons) {
        const {x,y}=p.footPoint,id=p.targetDancerId;
        p.keypoints=p.keypoints.filter(k=>!k.name?.endsWith("_knee"));
        for (const sign of [-1,1]) {
          const side=sign<0?"left":"right";
          const q=p.keypoints.find(k=>k.name===side+"_ankle")!;
          q.x=x+sign*18;
          // 两脚都抬起不能表示支撑。单脚收起也不能靠左右关节轮流提供支点。
          if (cause==="same") q.x=x;
          if (id===2 && cause==="lift") q.y-=25;
          if ((id===2 || cause==="swing") && sign>0) q.x+=Math.round(t*10)%2 ? 17 : -15;
          if (id===2 && sign<0 && cause==="travel") q.x+=Math.round(t*10)%2 ? 3 : -3;
          if (id===2 && sign<0 && cause==="lostHip") p.keypoints.find(k=>k.name==="left_hip")!.score=.2;
          p.keypoints.push({name:side+"_knee",score:.99,x:x+sign*18,y:y-45});
        }
        if (id===2 && cause==="swap" && t>=5) {
          const l=p.keypoints.find(k=>k.name==="left_ankle")!,r=p.keypoints.find(k=>k.name==="right_ankle")!;
          [l.name,r.name]=[r.name,l.name];
        }
      }
      f.detectionCandidates=structuredClone(f.persons);
      if (cause==="borrow") f.detectionCandidates.pop();
      if (cause==="crowd") f.detectionCandidates.push({...f.detectionCandidates[0],confidence:.9});
    }
    const saved=structuredClone(run);
    const result=withMotionStops(run,plane,cause==="limit"?2:3,1.5);
    assert.deepEqual(run,saved);
    if (cause!=="plant" && cause!=="unlinked") {
      assert.equal(result,run,cause);
      continue;
    }
    assert.equal(result.segments.length,3);
    assert.equal(result.formationTransitions.length,cause==="unlinked"?0:2);
    const pose=result.segments[1];
    assert.equal(pose.holdSource,"pose");
    assert.ok(pose.startTime<=pose.representativeTime && pose.representativeTime<=pose.endTime);
    assert.ok(pose.sourceFrameTimestamps.length>=6);
    assert.deepEqual(pose.positionFrameTimestamps,[pose.representativeTime]);
    const read=(r:AutoFormationAnalysisRun)=>{
      const tracks=buildTrajectories(r,r.formations,null,{followVideo:true,ground:plane});
      const line=buildFormationTimeline(r.formations,r.segments,10);
      return r.frames.map(f=>stageAtTime(line,f.timestamp,tracks).dancers.map(p=>[p.id,p.x,p.y]));
    };
    assert.deepEqual(read(result),read(run));
    assert.equal(withMotionStops(result,plane,5,1.5),result);
  }
});

function widthChange(cause="",early=false) {
  const {run,plane}=plantedRows();
  const actors=[-1,0,1].map((side,i)=>({id:i+1,at(t:number){
    const rate=cause==="drift"?t/7:(t-3)/1;
    let step=lerp(0,12,rate);
    if (cause==="one" && side<0) step=0;
    const x=cause==="pan" ? 50+side*16+step : 50+side*(cause==="in"?28-step:16+step);
    return {x,y:50};
  }}));
  run.frames=framesOf(actors);
  for (const f of run.frames) {
    addVisibleJoints(f);
    if (cause==="zoom") {
      for (const p of f.persons) p.bbox.y1=p.bbox.y2-H*lerp(1,28/16,f.timestamp-3);
      f.detectionCandidates=structuredClone(f.persons);
    }
    if (f.timestamp===3.4 && cause==="guess") f.persons[1].identityConfidence=.6;
  }
  if (cause==="lost") run.frames=run.frames.filter(f=>f.timestamp!==3.3);
  const card=run.formations[0],s=run.segments[0];
  if (!early) card.videoTime=s.representativeTime=5.5;
  for (const f of run.formations) for (const d of f.dancers) {
    d.x=50+(actors[d.id-1].at(f.videoTime).x-50)/2;
    d.y=50;
  }
  card.isManuallyEdited=cause==="manual";
  card.rawDancers=structuredClone(card.dancers);
  s.endTime=6.5;
  s.holdSource="loose";
  s.sourceFrameTimestamps=run.frames.filter(f=>f.timestamp<=s.endTime).map(f=>f.timestamp);
  s.positionFrameTimestamps=early?[.5,1,1.5]:[5,5.5,6];
  run.formationTransitions=buildFormationTransitions(run.segments);
  return {run,plane};
}

test("同序两翼分开或合拢，两次停稳应各自成卡，旧代表点、外侧边界和逐帧站位保持",()=>{
  for (const direction of ["out","in"]) for (const early of [false,true]) {
    const {run,plane}=widthChange(direction,early), original=structuredClone(run);
    const next=withMotionStops(run,plane,3,1.5);
    assert.equal(next.formations.length,3,direction);
    const [a,b,c]=next.formations;
    assert.deepEqual([early?a:b,c],original.formations);
    assert.ok(a.videoTime<3 && b.videoTime>4);
    const span=(f:Formation)=>f.dancers[2].x-f.dancers[0].x;
    assert.ok(direction==="in" ? span(a)>span(b) : span(a)<span(b));
    assert.equal(next.segments[0].startTime,0);
    assert.equal(next.segments[1].endTime,6.5);
    assert.ok(next.segments[0].endTime<next.segments[1].startTime);
    for (const s of next.segments.slice(0,2)) {
      assert.ok(s.sourceFrameTimestamps.every(t=>t>=s.startTime&&t<=s.endTime));
      assert.ok(s.positionFrameTimestamps!.every(t=>s.sourceFrameTimestamps.includes(t)));
    }
    assert.deepEqual(next.formationTransitions,buildFormationTransitions(next.segments));
    const replay=(r:AutoFormationAnalysisRun)=>{
      const m=buildTrajectories(r,r.formations,null,{ground:plane,followVideo:true});
      assert.ok(m.motion);
      const line=buildFormationTimeline(r.formations,r.segments,10);
      return run.frames.map(f=>stageAtTime(line,f.timestamp,m).dancers.map(d=>[d.id,d.x,d.y]));
    };
    assert.deepEqual(replay(next),replay(run));
    assert.equal(withMotionStops(next,plane,5,1.5),next);
    assert.deepEqual(run,original);
  }
});

test("同序队宽复核排除单人移位、整队平移、镜头放大、慢漂、漏帧、猜号和手改",()=>{
  for (const reason of ["one","pan","zoom","drift","lost","guess","manual","limit","trim"]) {
    const {run,plane}=widthChange(reason);
    if (reason==="trim") run.formations[0].endTime=6.5;
    const original=structuredClone(run);
    assert.equal(withMotionStops(run,plane,reason==="limit"?2:3,1.5),run,reason);
    assert.deepEqual(run,original);
  }
});

test("原片保留毫秒采样，队形记录到百分秒，仍复核同一帧、原来断开的边保持断开",()=>{
  const {run,plane}=widthChange();
  for (const f of run.frames) if (f.timestamp>0) f.timestamp+=.003;
  const after=run.formations[1],end=run.segments[1];
  run.formations.push({...after,formationId:"C",videoTime:9.8});
  end.endTime=9.2;
  run.segments.push({...end,segmentId:"s2",linkedFormationId:"C",startTime:9.6,endTime:10,representativeTime:9.8});
  run.formationTransitions=buildFormationTransitions(run.segments).slice(1);
  const original=structuredClone(run);
  const next=withMotionStops(run,plane,4,1.5);
  assert.equal(next.formations.length,4);
  assert.deepEqual(next.formations.slice(1),run.formations);
  assert.deepEqual(next.formationTransitions,buildFormationTransitions(next.segments).filter((_,i)=>i!==1));
  assert.deepEqual(run,original);
});

function localFootwork(cause="",sign=1,depth=false) {
  const {run,plane}=plantedRows();
  const shift=(t:number)=>lerp(0,40*sign,(t-4)/.6);
  const actors=[22,50,78].map((x,i)=>({id:i+1,at(t:number) {
    const dx=i===1 ? shift(t) : 0;
    return {x:x+(depth?0:dx/10),y:50+(depth?dx*.28/10:0)};
  }}));
  run.frames=framesOf(actors);
  for (const f of run.frames) {
    addVisibleJoints(f);
    const target=f.persons[1],t=f.timestamp;
    target.bbox.x1-=20;
    target.bbox.x2+=20;
    if (depth) target.bbox.y2+=7;
    for (const p of target.keypoints) {
      if (p.name?.endsWith("hip")) {
        if (cause==="low") p.y+=55;
        if (depth) p.y+=shift(t)*.28;
        continue;
      }
      const toe=p.name==="right_ankle"?lerp(0,40*sign,(t-4)/.3):cause==="one"?0:lerp(0,40*sign,(t-4.3)/.3);
      if (cause!=="pan") {
        if (!depth) p.x+=toe-shift(t);
        else p.y+=(toe-shift(t))*.28;
        if (Math.abs(toe)>1e-6 && Math.abs(toe)<40-1e-6) p.y-=14;
      }
    }
    f.detectionCandidates=structuredClone(f.persons);
    if (t===4.3 && cause==="borrow") f.detectionCandidates.splice(1,1);
    if (t===4.3 && cause==="uncertain") target.identityConfidence=.6;
    if (t===4.3 && cause==="off") target.keypoints[2].score=.2;
  }
  for (const f of run.formations) f.dancers.forEach((d,i)=>{
    const p=actors[i].at(f.videoTime);
    d.x=50+(p.x-50)/2;
    d.y=50;
  });
  const get=()=>buildTrajectories(run,run.formations,null,{ground:plane,followVideo:true})
    .get(transitionKey("A","B"))!.get(2)!;
  return {run,get};
}

test("完整移脚后在新地点站稳，小于累计距离的横步按双脚和髋计时，前卡远近不改变这一步",()=>{
  for (const sign of [-1,1]) {
    const {run,get}=localFootwork("",sign);
    const original=structuredClone(run.frames);
    for (const from of [2,2.1,3.5,3.8]) {
      run.segments[0].endTime=from;
      run.formationTransitions=buildFormationTransitions(run.segments);
      const p=get();
      assert.ok(p.continuous);
      assert.equal(p.moves?.length,1,JSON.stringify([sign,from,p.moves]));
      const m=p.moves![0];
      assert.ok(m.start>=3.8&&m.start<=4.1&&m.end>=4.5&&m.end<=4.8,JSON.stringify(m));
      assert.ok((samplePath(p,m.end).x-samplePath(p,m.start).x)*sign>1);
    }
    assert.deepEqual(run.frames,original);
  }
});

test("双脚依次前后移且髋与脚底都在新位，短步保留方向和局部时间",()=>{
  for (const sign of [-1,1]) {
    const {get}=localFootwork("",sign,true);
    const p=get();
    assert.equal(p.moves?.length,1,JSON.stringify([sign,p.moves]));
    const m=p.moves![0];
    assert.ok(m.start>=3.8&&m.start<=4.1&&m.end>=4.5&&m.end<=4.8,JSON.stringify(m));
    assert.ok((samplePath(p,m.end).y-samplePath(p,m.start).y)*sign>1);
  }
});

test("双脚与身体一起平移、单脚点地、跪姿、遮挡和待核编号不能当作确证的短步",()=>{
  for (const reason of ["pan","one","low","borrow","uncertain","off","manual"]) {
    const {run,get}=localFootwork(reason);
    if (reason==="manual") run.formations[0].isManuallyEdited=true;
    const saved=structuredClone(run);
    assert.deepEqual(get().moves??[],[],reason);
    assert.deepEqual(run,saved);
  }
});

function delayedStep() {
  const { run, plane } = plantedRows();
  const actors = [22, 50, 78].map((x,i) => ({ id:i+1, at(t:number) {
    const walk = lerp(0,4.5,(t-3.2)/.6);
    const adjust = lerp(0,.8,(t-4.6)/.6);
    return { x:x+(i===1 ? walk+adjust : 0), y:50 };
  }}));
  run.frames = framesOf(actors);
  run.frames.forEach(addVisibleJoints);
  for (const f of run.formations) f.dancers.forEach((d,i) => {
    d.x = 50+(actors[i].at(f.videoTime).x-50)/2;
    d.y = 50;
  });
  const route = () => buildTrajectories(run,run.formations,null,{ ground:plane,followVideo:true })
    .get(transitionKey("A","B"))!.get(2)!;
  return { run, route };
}

test("缓步先走后停，原地小调整才跨累计距离时，计时落在实际走动的半秒", () => {
  const { run,route } = delayedStep();
  const copy = structuredClone(run), path = route();
  assert.equal(path.continuous,true);
  assert.equal(path.moves?.length,1);
  const [step] = path.moves!;
  assert.ok(step.start>=3.2 && step.end<=3.9,JSON.stringify(step));
  const a = samplePath(path,step.start), b = samplePath(path,step.end);
  assert.ok(b.x-a.x>1.5);
  assert.deepEqual(run,copy);
});

test("其他时刻的手摆卡不重置已有缓步时间", () => {
  const {run,route}=delayedStep();
  const before=route().moves;
  const last={...run.formations[1],formationId:"C",videoTime:9.8,isManuallyEdited:true};
  run.segments[1].endTime=9.2;
  run.formations.push(last);
  run.segments.push({...run.segments[1],segmentId:"s2",linkedFormationId:"C",representativeTime:9.8,startTime:9.6,endTime:10});
  run.formationTransitions=buildFormationTransitions(run.segments);
  assert.deepEqual(route().moves,before);
});

test("缓步计时要有完整的集体停顿证据，漏帧、重复框或身份不明时不把这一步提前", () => {
  for (const cause of ["missing","conflict","uncertain","invalid","badClock"]) {
    const { run,route } = delayedStep();
    for (const f of run.frames.filter(f=>f.timestamp>=4.3&&f.timestamp<=5.2)) {
      if (cause==="missing") f.persons.pop();
      if (cause==="conflict") f.detectionCandidates!.push(structuredClone(f.detectionCandidates![2]));
      if (cause==="uncertain") f.persons[2].identityConfidence=.6;
      if (cause==="invalid") f.persons[2].identityConfidence=NaN;
    }
    if (cause==="badClock") run.frames=run.frames.filter(f=>f.timestamp!==4.7);
    assert.deepEqual(route().moves,[{start:4.5,end:5}],cause);
  }
});

test("走位间的实测停顿独立成卡，保留原队形、连续坐标和每人的移动起止", () => {
  const {run,plane}=plantedRows(), saved=structuredClone(run);
  const next=withMotionStops(run,plane,3,1.5);
  assert.equal(next.formations.length,3,"全员实际停稳，前后排已对换");
  const [first,card,last]=next.formations;
  assert.deepEqual([first,last],run.formations);
  assert.deepEqual([next.segments[0],next.segments[2]],run.segments);
  assert.ok(card.videoTime>3.8&&card.videoTime<6.2);
  assert.ok(card.dancers[1].y>card.dancers[0].y);
  const play=(r:AutoFormationAnalysisRun)=>{
    const map=buildTrajectories(r,r.formations,null,{ground:plane,followVideo:true});
    assert.ok(map.motion);
    const line=buildFormationTimeline(r.formations,r.segments,10);
    const at=(t:number)=>stageAtTime(line,t,map).dancers.map(d=>[d.id,d.x,d.y]);
    const times=(id:number)=>r.formationTransitions.flatMap(tr=>
      map.get(transitionKey(tr.fromFormationId,tr.toFormationId))?.get(id)?.moves??[]);
    return {at,times};
  };
  const a=play(run), b=play(next);
  for (const frame of run.frames) assert.deepEqual(b.at(frame.timestamp),a.at(frame.timestamp));
  for (const id of [1,2,3]) assert.deepEqual(b.times(id),a.times(id));
  assert.equal(withMotionStops(next,plane,4,1.5),next);
  assert.deepEqual(run,saved);
});

test("走位间的实测停顿只用两种站位共有的空档，保留各自的起止", () => {
  const {run,plane}=plantedRows(1.2,6);
  const first=run.formations[0];
  first.videoTime=run.segments[0].representativeTime=2;
  first.rawDancers=first.dancers.map(d=>d.id===2 ? {...d,x:d.x+2} : d);
  const next=withMotionStops(run,plane,3,1.5);
  assert.equal(next.formations.length,3);
  function intervals(r:AutoFormationAnalysisRun, raw:boolean) {
    const shown=r.formations.map(f=>raw && f.rawDancers ? {...f,dancers:f.rawDancers} : f);
    const m=buildTrajectories(r,shown,null,{ground:plane,followVideo:true,useRaw:raw?"alreadyApplied":false});
    assert.ok(m.motion);
    return r.formationTransitions.flatMap(t=>m.get(transitionKey(t.fromFormationId,t.toFormationId))!.get(2)!.moves??[]);
  }
  assert.notDeepEqual(intervals(run,true),intervals(run,false));
  for (const raw of [false,true]) {
    const before=intervals(run,raw);
    assert.deepEqual(intervals(next,raw),before);
    assert.ok(before.every(m=>m.end<=next.segments[1].startTime||m.start>=next.segments[1].endTime));
  }
});

test("走位间的实测停顿不跨漏检、手改、主动断开、候选失配、名额与单人穿行", () => {
  for (const cause of ["hole","hand","break","missing","limit","walk","guess","locked"]) {
    const {run,plane}=plantedRows();
    if (cause==="hand") run.formations[0].isManuallyEdited=true;
    if (cause==="break") run.formationTransitions=[];
    if (cause==="locked") run.formations[1].startTime=8;
    for (const f of run.frames.filter(f=>f.timestamp>=3.4&&f.timestamp<=6.6)) {
      const who=f.persons[1];
      if (cause==="missing") f.detectionCandidates!.splice(1,1);
      if (cause==="guess") who.identityConfidence=.6;
      if (cause==="hole") f.persons.splice(1,1);
      if (cause==="walk") {
        const dx=80*(f.timestamp-5);
        who.bbox.x1+=dx;who.bbox.x2+=dx;who.footPoint.x+=dx;
        addVisibleJoints(f);
      }
    }
    const saved=structuredClone(run);
    assert.equal(withMotionStops(run,plane,cause==="limit"?2:3,1.5),run,cause);
    assert.deepEqual(run,saved);
  }
});

test("全程跟随视频不得覆盖手摆、删段、未校准地面和主动关闭的跟随", () => {
  const {source,forms,plane}=roundTripScene();
  const line=buildFormationTimeline(forms,source.segments,10);
  const mode={followVideo:true,ground:plane};
  const expected=stageAtTime(line,1).dancers;
  for (const map of [
    buildTrajectories(source,forms,null,{...mode,followVideo:false}),
    buildTrajectories(source,forms,null,{...mode,ground:{...plane,source:"assumed"}}),
    buildTrajectories({...source,identity:{...source.identity,removedSpans:[{start:2,end:8}]}},forms,null,mode),
  ]) assert.deepEqual(stageAtTime(line,1,map).dancers,expected);
  forms[0].isManuallyEdited=true;
  forms[0].dancers[0].x+=.01;
  const hand=buildFormationTimeline(forms,source.segments,10);
  const map=buildTrajectories(source,forms,null,mode);
  for(const t of [0,.8,1,1.2,2]) assert.deepEqual(stageAtTime(hand,t,map).dancers,stageAtTime(hand,t).dancers);
});

function localEditScene() {
  const {source,forms,plane}=roundTripScene();
  const cards=[1,3,5,7,9].map((videoTime,i)=>({...structuredClone(forms[0]),videoTime,formationId:"f"+i}));
  const segments=cards.map((f,i)=>({...source.segments[0],representativeTime:f.videoTime,
    linkedFormationId:f.formationId,startTime:f.videoTime-(i===0?1:.2),endTime:f.videoTime+(i===4?1:.2)}));
  return {run:{...source,formations:cards,segments},plane};
}

test("只改后续编号保留跟看位置，重排、改回和原位模式不把其他人连带锁在模板上",()=>{
  const {run,plane}=localEditScene();
  const source={...run,targetPoints:[{x:320,y:500},{x:680,y:500},{x:850,y:500}]} as AutoFormationAnalysisRun;
  source.formations=run.formations.map(f=>({...f,rawDancers:f.dancers.map(d=>({...d,x:d.x+4}))}));
  source.segments=run.segments.map((s,i)=>({...s,dancers:source.formations[i].dancers}));
  const read=(r:AutoFormationAnalysisRun,cards:Formation[],raw:boolean)=>{
    const shown=raw?cards.map(f=>({...f,dancers:f.rawDancers!})):cards;
    const map=buildTrajectories(r,shown,null,{ground:plane,followVideo:true});
    const line=buildFormationTimeline(shown,r.segments,10);
    assert.ok(map.motion);
    return (t:number)=>stageAtTime(line,t,map).dancers;
  };
  const swap=(cards:Formation[])=>cards.map(f=>f.videoTime>=3?formationWithSwap(f,1,2,"from-here",true):f);
  const next=runRenumberedFrom(source,source.formations,3,1,2)!;
  const placed=swap(source.formations), back=runRenumberedFrom(next,placed,3,1,2)!;
  const restored=swap(placed), saved=structuredClone({placed,next});
  assert.ok(next.identity?.corrections?.[0].placed && placed[1].isManuallyEdited);
  for(const raw of [false,true]){
    const base=read(source,source.formations,raw),changed=read(next,placed,raw),undo=read(back,restored,raw);
    for(const t of [3,4,5,6.5,7,8,9]){
      const expected=base(t);
      assert.ok(expected.length>=2);
      for(const p of expected){
        const id=p.id<3?3-p.id:p.id;
        const actual=changed(t).find(d=>d.id===id),same=undo(t).find(d=>d.id===p.id);
        assert.deepEqual([actual?.x,actual?.y,same?.x,same?.y],[p.x,p.y,p.x,p.y],t+"s #"+p.id);
      }
    }
  }
  assert.deepEqual({placed,next},saved);
  const own=structuredClone(placed);
  own[3].dancers[2].x+=.01;
  assert.deepEqual(read(next,own,false)(7),own[3].dancers);
  own[3]={...placed[3],positionEdited:true};
  assert.deepEqual(read(next,own,false)(7),own[3].dancers);
  assert.deepEqual(read({...next,identity:{...next.identity!,corrections:[]}},placed,false)(7),placed[3].dancers);
});

test("手摆一人不应让其他人的模板偏移触发走位线、改动实测起步",()=>{
  const {run,plane}=localEditScene();
  // 首卡曾归整间距，实拍的后两人仍在原位。
  run.formations[0].dancers[1].x+=8;
  run.formations[0].dancers[2].x-=8;
  const play=(forms:Formation[])=>{
    const map=buildTrajectories(run,forms,null,{ground:plane,followVideo:true});
    const line=buildFormationTimeline(forms,run.segments,10);
    return {paths:map.get(transitionKey("f0","f1"))!,
      route:routesFrom(line,"f0",map)!,dancers:stageAtTime(line,1,map).dancers};
  };
  const base=play(run.formations);
  const cards=structuredClone(run.formations);
  cards[0].isManuallyEdited=true;
  cards[0].dancers[0].x+=.01;
  const next=play(cards);
  assert.deepEqual(next.dancers,cards[0].dancers);
  for (const id of [2,3]) {
    assert.ok(!base.route.moves.some(m=>m.id===id));
    assert.deepEqual(next.paths.get(id)?.moves,base.paths.get(id)?.moves);
    assert.ok(!next.route.moves.some(m=>m.id===id));
  }
  // 这个人自己被明确挪出一段距离，仍需要走到下一个位置。
  cards[0].dancers[0].x+=12;
  assert.ok(play(cards).route.moves.some(m=>m.id===1));
});

test("删卡或改时间只交回附近的走位，不应关掉远处的跟看或改变远处透视",()=>{
  for (const deleted of [true,false]) {
    const {run,plane}=localEditScene();
    const opt={followVideo:true,ground:plane};
    const before=buildTrajectories(run,run.formations,null,opt);
    const original=buildFormationTimeline(run.formations,run.segments,10);
    const forms:Formation[]=structuredClone(run.formations);
    const cut={start:4.8,end:5.2};
    if (deleted) {
      run.formations.splice(2,1);
      run.segments.splice(2,1);
      forms.splice(2,1);
    } else Object.assign(forms[2],{startTime:4.5,endTime:5.5});
    const current=deleted ? {...run,identity:{...run.identity,removedSpans:[cut]}} : run;
    const saved=structuredClone({current,forms});
    const edited=buildTrajectories(current,forms,null,opt);
    const timeline=buildFormationTimeline(forms,run.segments,10,current.identity.removedSpans);
    // 同一有效时间线，强制走历史回退作为局部对照。保留地面参数。
    const legacy=buildTrajectories({...current,identity:undefined},forms,null,opt);
    assert.ok(!legacy.motion);
    assert.ok(edited.motion);
    assert.ok(edited.motion.leg(1,2,2.8));
    assert.ok(!edited.motion.leg(1,3.2,6.8));
    assert.deepEqual(edited.motion.steps(1,3.2,6.8),[]);
    const drawn=(line:typeof timeline,t:number,m:typeof edited)=>videoStage(stageAtTime(line,t,m),null,null,m.motion).moment.dancers;
    const pictures=videoCards(timeline,edited);
    const old=videoCards(original,before);
    for (const t of [0,.8,1,1.1,1.8,2,8,9,10]) {
      assert.deepEqual(drawn(timeline,t,edited),drawn(original,t,before),"remote "+t);
    }
    for (const j of [0,timeline.length-1]) assert.deepEqual(pictures[j].dancers,j ? old[4].dancers : old[0].dancers);
    for (const t of [3,3.2,3.8,4.5,5,5.5,6.4,7]) {
      assert.deepEqual(drawn(timeline,t,edited),drawn(timeline,t,legacy),"local "+t);
    }
    const reversed=mirrorTimeline(timeline,true),mirror=mirrorTrajectories(edited,true);
    for (let i=0;i<=100;i++) {
      const t=i/10,ds=drawn(timeline,t,edited),reflected=drawn(reversed,t,mirror);
      for (const d of ds) {
        const q=reflected.find(v=>v.id===d.id)!;
        assert.ok(Math.abs(q.x+d.x-100)<1e-6 && Math.abs(q.y-d.y)<1e-6);
      }
    }
    for (const t of [2,2.8,3.2,6.8,7.2,8]) {
      const a=drawn(timeline,t-.002,edited),b=drawn(timeline,t+.002,edited);
      for (const p of a) {
        const q=b.find(d=>d.id===p.id)!;
        assert.ok(Math.hypot(p.x-q.x,p.y-q.y)<.5,"seam "+t);
      }
    }
    assert.deepEqual({current,forms},saved);
  }
});

for (const retained of [true,false]) test("复核重切后仅在自动邻居之间沿用编辑走位，保留"+(retained?"缺底稿的手摆":"被新段完整覆盖的删段记录"),()=>{
  const {run,plane}=localEditScene();
  const edit={time:4,endTime:6,a:1,b:2,placed:false};
  const forms:Formation[]=structuredClone(run.formations);
  const opt={followVideo:true,ground:plane};
  const base=buildTrajectories(run,forms,null,opt);
  const original=buildFormationTimeline(forms,run.segments,10);
  run.frames=swapDancersFrom(run.frames,edit.time,edit.a,edit.b,edit.endTime);
  if (retained) {
    run.segments.splice(2,1);
    run.formations.splice(2,1);
    Object.assign(forms[2],{isManuallyEdited:true,positionEdited:true});
    forms[2].dancers[0].x+=.1;
  }
  const removedSpans=retained ? [] : [{start:4.9,end:5.1}];
  const current={...run,identity:{...run.identity,numberingBasis:{labels:0,clicks:0},corrections:[edit],removedSpans}};
  const saved=structuredClone({current,forms});
  const timeline=buildFormationTimeline(forms,current.segments,10,removedSpans);
  const fallback=buildTrajectories({...current,identity:undefined},forms,null,opt);
  const map=buildTrajectories(current,forms,null,opt);
  assert.ok(map.motion?.regions);
  // 换回来也是一次复核重切，不能因为两次对调净和为零就丢掉局部冲突的来历。
  const back={...current,frames:swapDancersFrom(current.frames,edit.time,1,2,edit.endTime),
    identity:{...current.identity,corrections:[edit,{...edit}]}};
  assert.ok(buildTrajectories(back,forms,null,opt).motion?.regions);
  assert.ok(!map.motion.leg(1,3.2,6.8));
  assert.deepEqual(map.motion.steps(1,3.2,6.8),[]);
  assert.ok(map.motion.leg(1,2,2.8) && map.motion.leg(1,7.2,8));
  const shown=(line:typeof timeline,t:number,m:typeof map)=>videoStage(stageAtTime(line,t,m),null,null,m.motion).moment.dancers;
  for (const t of [.5,.9,1.5,2,8,9.1]) assert.deepEqual(shown(timeline,t,map),shown(original,t,base),String(t));
  for (const t of [2.8,3.2,4,4.9,5,5.2,6.8,7.2]) assert.deepEqual(shown(timeline,t,map),shown(timeline,t,fallback),String(t));
  const mirrored=mirrorTimeline(timeline,true),m=mirrorTrajectories(map,true);
  for (let i=0;i<=100;i++) {
    const t=i/10,others=shown(mirrored,t,m);
    for (const d of shown(timeline,t,map)) {
      const p=others.find(x=>x.id===d.id)!;
      assert.ok(Math.abs(p.x+d.x-100)<1e-6 && Math.abs(p.y-d.y)<1e-6);
    }
  }
  for (const t of [2.8,7.2]) for (const d of shown(timeline,t-.002,map)) {
    const p=shown(timeline,t+.002,map).find(x=>x.id===d.id)!;
    assert.ok(Math.hypot(d.x-p.x,d.y-p.y)<.5);
  }
  assert.deepEqual({current,forms},saved);
  for (const cause of ["outside","editor","half","auto","wrong","boundary"]) {
    const broken=structuredClone(current),cards=structuredClone(forms);
    const c=broken.identity.corrections[0];
    if (cause==="outside") c.endTime=4.85;
    if (cause==="editor") c.placed=true;
    if (cause==="half") cards[2].startTime=4.85;
    if (cause==="auto") {
      if (retained) cards[2].isManuallyEdited=false;
      else broken.identity.removedSpans[0].end=5.4;
    }
    if (cause==="wrong") cards[1].formationId=cards[2].formationId;
    if (cause==="boundary") {
      if (retained) cards[2].videoTime=3.1;
      else broken.identity.removedSpans[0].end=4.99;
    }
    assert.ok(!buildTrajectories(broken,cards,null,opt).motion,cause);
  }
});

test("只延长被复核的卡，保持两侧同一人的路线，修改站位或漏换部分卡时不推断",()=>{
  for (const entering of [true,false]) {
    const {run,plane}=localEditScene();
    run.frames=framesOf([1,2,3].map(id=>({id,at(t:number) {
      return {x:50+(id-2)*32+lerp(0,8,(t-3.3)/1.4),y:50};
    }})));
    run.frames.forEach(addVisibleJoints);
    for (const card of run.formations) card.dancers=card.dancers.map(d=>({...d,x:50+(d.id-2)*24+(card.videoTime>4?7:0)}));
    const forms:Formation[]=structuredClone(run.formations);
    const index=entering ? 2 : 1;
    const cut=entering ? 4.65 : 3.4;
    Object.assign(forms[index],entering?{startTime:cut,endTime:5.4}:{startTime:2.6,endTime:3.35});
    const opts={followVideo:true,ground:plane};
    const before={...run,identity:{...run.identity,numberingBasis:{labels:0,clicks:0}}};
    const edit={time:entering?cut:2.6,endTime:entering?5.8:cut,a:1,b:2,placed:false};
    const flip=(id:number)=>id===3?3:3-id;
    const reverse=(cards:Formation[])=>cards.map((f,i)=>i!==index?f:{...f,
      dancers:f.dancers.map(d=>({...d,x:f.dancers[flip(d.id)-1].x}))});
    const after={...before,frames:swapDancersFrom(run.frames,edit.time,1,2,edit.endTime),
      formations:reverse(run.formations),identity:{...before.identity,corrections:[edit]}};
    const swapped=reverse(forms);
    const original=buildTrajectories(before,forms,null,opts),changed=buildTrajectories(after,swapped,null,opts);
    assert.ok(original.motion?.regions && changed.motion?.regions);
    const key=transitionKey(forms[1].formationId,forms[2].formationId);
    assert.equal(changed.labelCuts?.get(key)?.time,cut);
    const line=buildFormationTimeline(forms,run.segments,10);
    const shown=buildFormationTimeline(swapped,run.segments,10);
    for (let i=0;i<100;i++) {
      const t=line[1].end+(line[2].start-line[1].end)*i/100;
      const a=stageAtTime(line,t,original),b=stageAtTime(shown,t,changed);
      for (const d of a.dancers) {
        const id=(t+1e-6>=cut)===entering?flip(d.id):d.id;
        const p=b.dancers.find(x=>x.id===id)!;
        assert.ok(Math.hypot(d.x-p.x,d.y-p.y)<1e-6,[entering,t,id,d.x,p.x].join(" "));
      }
    }
    for (const cause of ["hand","shift","half","late"]) {
      const other=structuredClone(swapped),card=other[index];
      if (cause==="hand") card.isManuallyEdited=true;
      if (cause==="shift") card.dancers[0].x+=.001;
      if (cause==="half") {
        if (entering) card.endTime=5.9;
        else card.startTime=2.5;
      }
      if (cause==="late") {
        if (entering) card.startTime=4.6;
        else card.endTime=3.5;
      }
      assert.ok(!buildTrajectories(after,other,null,opts).labelCuts?.get(key),cause);
    }
  }
});

test("改时间或删卡后，一次可确认的换号只在边界换显示编号，不把两人连成对穿",()=>{
  for (const deleted of [false,true]) for (const entering of [false,true]) {
    const {run,plane}=localEditScene();
    run.frames=framesOf([1,2,3].map(id=>({id,at(t:number) {
      return {x:50+(id-2)*32+lerp(0,8,(t-3.3)/1.4),y:50};
    }})));
    run.frames.forEach(addVisibleJoints);
    for (const card of run.formations) card.dancers=card.dancers.map(d=>({...d,x:50+(d.id-2)*24+(card.videoTime>4?7:0)}));
    const forms:Formation[]=structuredClone(run.formations);
    const removedSpans=deleted ? [{start:4.8,end:5.2}] : [];
    if (deleted) {
      run.segments.splice(2,1);
      run.formations.splice(2,1);
      forms.splice(2,1);
    } else if (entering) Object.assign(forms[1],{startTime:2.8,endTime:3.4});
    else Object.assign(forms[2],{startTime:4.6,endTime:5.4});
    const opts={followVideo:true,ground:plane};
    const before={...run,identity:{...run.identity,numberingBasis:{labels:0,clicks:0},removedSpans}};
    const cut=4.1;
    const edit={time:entering?cut:2.6,endTime:entering?(deleted?7.6:5.8):cut,a:1,b:2,placed:false};
    const flip=(id:number)=>id===3?3:3-id;
    const reverse=(cards:Formation[])=>cards.map((f,i)=>i!==(entering?2:1)?f:{...f,
      dancers:f.dancers.map(d=>({...d,x:f.dancers[flip(d.id)-1].x}))});
    const after={...before,frames:swapDancersFrom(run.frames,edit.time,1,2,edit.endTime),
      formations:reverse(run.formations),identity:{...before.identity,corrections:[edit]}};
    const swapped=reverse(forms);
    const saved=structuredClone({after,swapped});
    const original=buildTrajectories(before,forms,null,opts),changed=buildTrajectories(after,swapped,null,opts);
    assert.ok(original.motion?.regions && changed.motion?.regions);
    const line=buildFormationTimeline(forms,run.segments,10,removedSpans);
    const shown=buildFormationTimeline(swapped,run.segments,10,removedSpans);
    const mirrored=mirrorTimeline(shown,true),map=mirrorTrajectories(changed,true);
    for (let j=0;j<100;j++) {
      const t=line[1].end+(line[2].start-line[1].end)*j/100;
      const a=stageAtTime(line,t,original),b=stageAtTime(shown,t,changed),c=stageAtTime(mirrored,t,map);
      assert.equal(b.phase,a.phase);
      for (const d of a.dancers) {
        const id=(t+1e-6>=cut)===entering?flip(d.id):d.id;
        const p=b.dancers.find(d=>d.id===id)!,q=c.dancers.find(d=>d.id===id)!;
        assert.ok(Math.hypot(d.x-p.x,d.y-p.y)<1e-6,[deleted,entering,t,d.id,d.x,p.x].join(" "));
        assert.ok(Math.hypot(100-q.x-p.x,q.y-p.y)<1e-6);
      }
    }
    const moves=routesFrom(shown,shown[1].formationId,changed)?.moves??[];
    for (const move of moves) assert.ok(Math.abs(move.from.x-move.to.x)<14);
    // 真纠错比原来错号早晚几个采样，甚至落在切点小窗之外，也不能再次强制换人。
    for (const offset of [-9,-5,-3,-2,-1,0,1,2,3,5,8]) {
      const t=cut+offset/FPS;
      const frames=offset ? swapDancersFrom(run.frames,Math.min(t,cut),1,2,Math.max(t,cut)) : run.frames;
      const corrected=buildTrajectories({...after,frames,formations:run.formations},forms,null,opts);
      assert.ok(corrected.motion?.regions);
      assert.ok(!corrected.labelCuts?.size,"偏差帧 "+offset);
      for (const move of routesFrom(line,line[1].formationId,corrected)?.moves??[]) {
        assert.ok(Math.abs(move.from.x-move.to.x)<14);
      }
    }
    assert.deepEqual({after,swapped},saved);
  }
});

test("换号前两人短暂接近或同时丢号，不能把真纠错又接回原号",()=>{
  const {run,plane}=localEditScene();
  const forms:Formation[]=structuredClone(run.formations);
  Object.assign(forms[2],{startTime:4.6,endTime:5.4});
  const edit={time:2.6,endTime:4.1,a:1,b:2,placed:false};
  const identity={...run.identity,numberingBasis:{labels:0,clicks:0},corrections:[edit]};
  for (const gap of [false,true]) {
    const source=framesOf([1,2,3].map(id=>({id,at(t:number) {
      if (gap && id!==3 && t>=3.8 && t<=3.9) return null;
      const width=gap ? 9 : lerp(4.4,9,(t-3.8)/.2);
      return {x:id===3 ? 82 : 40+(id-1.5)*width,y:50};
    }})));
    source.forEach(addVisibleJoints);
    // 3.8 秒两人仅隔 0.22 个身高，一帧内错换仍在速度上限内。
    // 另一例 4 秒才重新同时出现，上一帧的身份已不可知。
    const frames=swapDancersFrom(source,gap?4:3.8,1,2,edit.endTime);
    const view=buildTrajectories({...run,frames,identity},forms,null,{followVideo:true,ground:plane});
    assert.ok(view.motion?.regions);
    assert.ok(!view.labelCuts?.size,gap ? "两人同时丢号" : "两人靠近");
    if (!gap) {
      const swapped=swapDancersFrom(source,edit.time,1,2,edit.endTime);
      const positive=buildTrajectories({...run,frames:swapped,identity},forms,null,{followVideo:true,ground:plane});
      assert.ok(positive.labelCuts?.size,"靠近但两人实框连续，不丢掉有效换号");
    }
  }
});

test("追溯换号时，独立实框里的一次快速下蹲不等于原号瞬移",()=>{
  const {run,plane}=localEditScene();
  const forms:Formation[]=structuredClone(run.formations);
  Object.assign(forms[2],{startTime:4.6,endTime:5.4});
  const edit={time:2.6,endTime:4.1,a:1,b:2,placed:false};
  const identity={...run.identity,numberingBasis:{labels:0,clicks:0},corrections:[edit]};
  for (const kind of ["squat","feet","side","conflict","unknown","long"]) {
    const source=framesOf([1,2,3].map(id=>({id,at(t:number) {
      if (kind==="unknown" && t===3.6 && id===1) return null;
      const right=kind==="side" && id===1 && t>=3.5;
      return {x:right ? 31 : 25+25*(id-1),y:50};
    }})));
    for (const f of source) {
      addVisibleJoints(f);
      const p=f.persons.find(p=>p.targetDancerId===1);
      if (!p) continue;
      const hips=p.keypoints.filter(k=>k.name?.endsWith("_hip"));
      assert.equal(hips.length,2);
      for (const k of hips) {
        k.y-=30;
        if (f.timestamp>=3.5) k.y+=kind==="long" ? (f.timestamp===3.5 ? 80 : 105) : 60;
      }
      if (kind==="feet" && f.timestamp>=3.5) p.footPoint.x+=60;
      f.detectionCandidates=structuredClone(f.persons);
      if (kind==="conflict" && f.timestamp===3.5) {
        f.detectionCandidates.push({...structuredClone(p),confidence:.55});
        f.rawDetectionCount=f.detectionCount=f.detectionCandidates.length;
      }
    }
    const frames=swapDancersFrom(source,edit.time,1,2,edit.endTime);
    const view=buildTrajectories({...run,frames,identity},forms,null,{followVideo:true,ground:plane});
    assert.equal(!!view.labelCuts?.size,kind==="squat",kind);
  }
});

test("挡住两人的空档也能藏着真错号，不能只查切点或总速度",()=>{
  const {run,plane}=localEditScene();
  const forms:Formation[]=structuredClone(run.formations);
  Object.assign(forms[2],{startTime:4.6,endTime:5.4});
  const edit={time:2.6,endTime:4.1,a:1,b:2,placed:false};
  const identity={...run.identity,numberingBasis:{labels:0,clicks:0},corrections:[edit]};
  const source=framesOf([1,2,3].map(id=>({id,at(t:number) {
    if (id!==3 && t>=3.3 && t<=3.5) return null;
    return {x:id===3 ? 84 : id===1 ? 36 : 50,y:50};
  }})));
  source.forEach(addVisibleJoints);
  // 3.2 到 3.6 两种走法都不超速。真错号起于被挡处，4.1 才纠正。
  for (const error of [false,true]) {
    const frames=swapDancersFrom(source,error?3.5:edit.time,1,2,edit.endTime);
    const view=buildTrajectories({...run,frames,identity},forms,null,{followVideo:true,ground:plane});
    assert.equal(!!view.labelCuts?.size,!error,error?"两人被接反":"两人分别在原位出现");
  }
  // 同一个缺口在切点旁。若反接在速度上不可能，仍可证明物理路线。
  for (const wide of [false,true]) {
    const near=framesOf([1,2,3].map(id=>({id,at(t:number) {
      if (id!==3 && t===3.9) return null;
      return {x:id===3 ? 89 : id===1 ? 25 : wide ? 60 : 34,y:50};
    }})));
    near.forEach(addVisibleJoints);
    const frames=swapDancersFrom(near,edit.time,1,2,edit.endTime);
    const view=buildTrajectories({...run,frames,identity},forms,null,{followVideo:true,ground:plane});
    assert.equal(!!view.labelCuts?.size,wide,wide?"反接超速":"两种接法都可达");
  }
});

test("短遮挡穿过时，前后排和横移同时支持原路线才可解释远处的交叉",()=>{
  const {run,plane}=localEditScene();
  const forms:Formation[]=structuredClone(run.formations);
  Object.assign(forms[2],{startTime:4.6,endTime:5.4});
  const edit={time:2.6,endTime:4.1,a:1,b:2,placed:false};
  const identity={...run.identity,numberingBasis:{labels:0,clicks:0},corrections:[edit]};
  for (const kind of ["shift","cross","same","jitter","missing","long","feet","lift","parallel","turn"]) {
    const source=framesOf([1,2,3].map(id=>({id,at(t:number) {
      if (id===3) return {x:84,y:50};
      if (t>=3.3 && t<=(kind==="long" ? 3.5 : 3.4)) return null;
      if (kind==="missing" && t===3.1 && id===1) return null;
      // 3.2 至 3.5，按髋距离会误接同侧的另一位。
      if (kind==="parallel" && id===2 && (t===3.1 || t===3.6))
        return {x:t===3.1 ? 41.2 : 38.8,y:53};
      const stride=kind==="turn" && t>=3.5 ? 3.6-t : t-3.35;
      const offset=Math.max(-10,Math.min(10,stride*24));
      return {x:40+(id===1 ? offset : -offset),y:id===1 || kind==="same" ? 50 : kind==="jitter" ? 50.01 : 53};
    }})));
    for (const f of source) {
      addVisibleJoints(f);
      if (kind==="lift" || kind==="feet" && f.timestamp>=3.5) {
        for (const p of f.persons) if (p.targetDancerId!==3) p.footPoint.y=p.targetDancerId===1 ? 530 : 500;
        f.detectionCandidates=structuredClone(f.persons);
      }
    }
    const frames=swapDancersFrom(source,kind==="shift"?3.4:edit.time,1,2,edit.endTime);
    const view=buildTrajectories({...run,frames,identity},forms,null,{followVideo:true,ground:plane});
    assert.equal(!!view.labelCuts?.size,kind==="cross",kind);
  }
});

test("接缝手摆不参与问号的实框匹配，保留匿名卡；唯一近邻的显示位置连续",()=>{
  const {run,plane}=localEditScene();
  const opt={followVideo:true,ground:plane};
  const original=buildTrajectories(run,run.formations,null,opt);
  const originalLine=buildFormationTimeline(run.formations,run.segments,10);
  const t=7.202,p=stageAtTime(originalLine,t,original).dancers[1];
  const anonymous={...p,id:-2,unidentified:true as const,trackId:"anon"};
  const normal=run.formations[3].dancers.map(d=>d.id===p.id ? anonymous : d);
  const free=original.motion!.show(originalLine,t,normal,false);
  assert.ok(free.some(d=>d.id===p.id));
  for (const offset of [3,20]) {
    const cards=structuredClone(run.formations);
    const q=cards[3].dancers[1];
    const target={...anonymous,x:p.x+offset};
    cards[3].dancers[1]=target;
    const shown:Formation[]=structuredClone(cards);
    Object.assign(shown[2],{startTime:4.6,endTime:5.4});
    const current=buildTrajectories({...run,formations:cards},shown,null,opt);
    const line=buildFormationTimeline(shown,run.segments,10);
    assert.ok(current.motion);
    assert.equal(stageAtTime(line,7.2,current).dancers[1].id,-2);
    const after=current.motion.show(line,t,normal,false).find(d=>d.id===q.id)!;
    assert.ok(after?.depthUncertain);
    if (offset===3) assert.ok(Math.abs(after.x-target.x)<.2,after.x+" vs "+target.x);
    else assert.ok(Math.abs(after.x-p.x)<.2);
    // 没有匹配的匿名原框不能仅凭锁点放行。
    const other=normal.map(d=>d.unidentified ? {...d,x:p.x+20}:d);
    assert.ok(current.motion.show(line,t,other,false).some(d=>d.unidentified));
    assert.equal(cards[3].dancers[1].id,-2);
  }
  const shown:Formation[]=structuredClone(run.formations);
  Object.assign(shown[2],{startTime:4.6,endTime:5.4});
  Object.assign(shown[3].dancers[1],{x:p.x+15,y:p.y,trackingState:"lost"});
  const next=buildTrajectories(run,shown,null,opt);
  const line=buildFormationTimeline(shown,run.segments,10);
  assert.ok(next.motion?.show(line,t,normal,false).some(d=>d.id===p.id&&d.depthUncertain));
  const wrong=normal.map(d=>d.unidentified ? {...d,x:p.x+15}:d);
  assert.ok(next.motion?.show(line,t,wrong,false).some(d=>d.unidentified));
});

test("两个手摆点接近步速极限仍能连接，所有中间采样满足原上限",()=>{
  const {run,plane}=localEditScene();
  const forms:Formation[]=structuredClone(run.formations);
  forms[2].isManuallyEdited=forms[3].isManuallyEdited=true;
  forms[2].dancers[0].x=70;
  forms[3].dancers[0].x=30.001;
  const map=buildTrajectories(run,forms,null,{followVideo:true,ground:plane});
  const leg=map.motion?.leg(1,5.2,6.8);
  assert.ok(leg && leg.length>10);
  assert.equal(leg[0].x,70);
  assert.equal(leg[leg.length-1].x,30.001);
  assert.ok(leg.slice(1,-1).every(p=>p.estimated));
  for (const [i,p] of leg.entries()) if (i) {
    const q=leg[i-1];
    assert.ok(Math.hypot(p.x-q.x,p.y-q.y)<=25*(p.t-q.t)+1e-6);
  }
});

test("两处手摆来不及走到只让这一段按编辑路线走，不能关掉远处跟随",()=>{
  const {run,plane}=localEditScene();
  const forms:Formation[]=structuredClone(run.formations);
  const options={followVideo:true,ground:plane};
  const old=buildTrajectories(run,run.formations,null,options);
  forms[2].isManuallyEdited=forms[3].isManuallyEdited=true;
  forms[2].dancers[0].x=98;
  forms[3].dancers[0].x=2;
  const current=buildTrajectories(run,forms,null,options);
  const line=buildFormationTimeline(forms,run.segments,10);
  assert.ok(current.motion && old.motion);
  assert.deepEqual(stageAtTime(line,1,current).dancers,stageAtTime(line,1,old).dancers);
  for (const j of [2,3]) for (const t of [line[j].start,line[j].end]) {
    assert.deepEqual(stageAtTime(line,t,current).dancers,forms[j].dancers);
  }
  assert.ok(!current.motion.leg(1,5.2,6.8));
  assert.ok(current.motion.leg(1,2,2.8));
  const route=current.get(transitionKey("f2","f3"))?.get(1);
  assert.ok(!route?.continuous);
});

test("修改起止使代表时刻移动时，前后跟随仍按原始活动时段计算",()=>{
  const {run,plane}=localEditScene();
  const opt={followVideo:true,ground:plane};
  const normal=buildTrajectories(run,run.formations,null,opt);
  const before=buildFormationTimeline(run.formations,run.segments,10);
  for (const [a,b,t] of [[5.1,5.3,5.1],[4.6,4.9,4.9],[5.4,5.8,5.4],[4.3,4.6,4.6],[5.1,5.9,5.6]]) {
    const cards:Formation[]=structuredClone(run.formations);
    Object.assign(cards[2],{startTime:a,endTime:b,videoTime:t});
    const played=buildTrajectories(run,cards,null,opt);
    const line=buildFormationTimeline(cards,run.segments,10);
    assert.ok(played.motion);
    assert.deepEqual(stageAtTime(line,1,played),stageAtTime(before,1,normal));
    assert.deepEqual(stageAtTime(line,9,played),stageAtTime(before,9,normal));
    assert.deepEqual(stageAtTime(line,t,played).dancers,cards[2].dancers);
    assert.ok(!played.motion.leg(1,3.2,6.8));
  }
  const mixed=structuredClone(run.formations);
  mixed[2].videoTime+=.1;
  assert.ok(!buildTrajectories(run,mixed,null,opt).motion);
});

test("缺一端的手改、坏时段、名单来源冲突不能恢复逐帧跟看",()=>{
  for (const cause of ["half","negative","reversed","inside","wrong","orphan"]) {
    const {run,plane}=localEditScene(),forms:Formation[]=structuredClone(run.formations);
    const cut=cause==="negative"?{start:-2,end:1}:cause==="reversed"?{start:5.7,end:5.4}:
      cause==="inside"?{start:4.8,end:5.2}:{start:5.3,end:5.6};
    if (cause==="half") forms[2].startTime=4.6;
    if (cause==="wrong") forms[3].formationId=forms[2].formationId;
    if (cause==="orphan") forms.pop();
    const m=buildTrajectories({...run,identity:{...run.identity,removedSpans:[cut]}},forms,null,{followVideo:true,ground:plane});
    assert.ok(!m.motion,cause);
  }
});

// 点名与脚点都正确。卡片只把站位拉开，实拍中两人提前交错，第三人原地轻微前后移动。
function shortExchangeScene() {
  const actors = [
    { id: 8, at: (t: number) => ({ x: lerp(39, 69, (t-2)/1.5), y: 30 }) },
    { id: 3, at: (t: number) => ({ x: lerp(61, 31, (t-2)/1.5), y: 74 }) },
    { id: 12, at: (t: number) => ({ x: 18, y: 51 + (t > 2 && t < 4.4 ? 3.6*Math.sin(Math.PI*(t-2)/2.4) : 0) }) },
  ];
  const cast = (t: number) => actors.map(({id, at}) => {
    const { x, y } = at(t);
    return { ...dancer(id, x + (id === 12 ? 0 : Math.sign(x-50)*6), y),
      trackId: "dancer-" + id, trackingState: "tracked" as const, identityConfidence: 1 };
  });
  const { frames, formations, run } = scene(actors, { a: cast(1), b: cast(9) });
  frames.forEach(addVisibleJoints);
  run.segments.forEach((s, i) => { s.representativeTime = formations[i].videoTime; });
  run.segments[1].startTime = 4.4;
  const source = { ...run, formations: structuredClone(formations), expectedPeople: actors.length };
  return { actors, formations, source };
}

test("短换边按原片时刻还原整队两轴位置，原地舞者不被固定到卡位，镜像同步", () => {
  const { actors, formations, source } = shortExchangeScene();
  const before = structuredClone(source);
  const map = buildTrajectories(source, formations, null, { ground: null, followVideo: true });
  const line = buildFormationTimeline(formations, source.segments, 10);
  const mirrored = mirrorTrajectories(map, true);
  // 实测轨迹已经按两侧帧消抖。逐帧精确对比消抖后的点，并单验原片换边时机。
  const samples = actors.map(({id, at}) => measuredTrajectory(source.frames,id,2,4.4,1/FPS,
    (x,y,size) => defaultVideoToStage(x,y,size.width,size.height),source.frames[0].imageSize,at(2),at(4.4),16,true).points);
  for (const t of [2.5, 2.6, 3.2, 3.8]) {
    const stage = stageAtTime(line, t, map);
    const reverse = stageAtTime(mirrorTimeline(line, true), t, mirrored);
    assert.deepEqual(stage.moves.map(move => move.id).sort(), [3,8]);
    for (const [i,{id}] of actors.entries()) {
      const expected = samples[i].find(p => p.t === t)!;
      const p = stage.dancers.find(d => d.id === id)!;
      const q = reverse.dancers.find(d => d.id === id)!;
      assert.ok(Math.hypot(p.x-expected.x, p.y-expected.y) < 1e-6,
        `${t}s #${id} 预期 (${expected.x},${expected.y})，实际 (${p.x},${p.y})`);
      assert.ok(Math.abs(q.x+p.x-100) < 1e-6 && Math.abs(q.y-p.y) < 1e-6);
    }
  }
  const routes = map.get(transitionKey("A","B"))!;
  const x = (t: number, id: number) => stageAtTime(line,t,map).dancers.find(d => d.id === id)!.x;
  assert.ok(x(2.5,8) < x(2.5,3) && x(2.6,8) > x(2.6,3));
  assert.ok(stageAtTime(line,3.2,map).dancers.find(d => d.id === 12)!.y > 54);
  assert.equal(routes.get(12)!.leaveAt, undefined);
  assert.equal(nextStepFor(line,stageAtTime(line,1.9,map),1.9,12,map,true)?.kind,"stay");
  assert.ok(routes.get(8)!.arriveAt! <= 3.7, "接回卡位不能多算一步");
  for (const [id, path] of routes) {
    const points = path.points;
    for (const [k, p] of points.entries()) {
      if (!k) continue;
      const prev = points[k-1];
      assert.ok(Math.hypot(p.x-prev.x, p.y-prev.y) <= 2.5*16*(p.t-prev.t));
    }
    for (const [i, p] of [points[0], points[points.length-1]].entries()) {
      const d = formations[i].dancers.find(d => d.id === id)!;
      assert.deepEqual([p.t,p.x,p.y], [i ? 4.4 : 2,d.x,d.y]);
    }
  }
  assert.deepEqual(source, before);
});

test("短换边的借框不能把移动中的人冻住，穿过长遮挡仍标估位", () => {
  const { formations, source } = shortExchangeScene();
  // 支撑脚在身体左侧。2.3 秒仍在走，接下来两次点名都沿用这一帧，直到 3.6 秒才独立重现。
  const last = source.frames.find(f => f.timestamp === 2.3)!;
  const actor = last.persons.find(p => p.targetDancerId === 8)!;
  const ankles = actor.keypoints.filter(joint => joint.name === "left_ankle" || joint.name === "right_ankle");
  assert.equal(ankles.length,2);
  for (const joint of ankles) joint.x -= 30;
  last.detectionCandidates = structuredClone(last.persons);
  for (const f of source.frames) {
    if (f.timestamp <= 2.3 || f.timestamp >= 3.6) continue;
    f.persons = f.persons.filter(p => p.targetDancerId !== 8);
    f.detectionCandidates = structuredClone(f.persons);
    f.rawDetectionCount = f.detectionCount = f.persons.length;
    if (f.timestamp <= 2.5) f.persons.push(structuredClone(actor));
  }
  const before = structuredClone(source.frames);
  const map = buildTrajectories(source,formations,null,{ground:null,followVideo:true});
  const line = buildFormationTimeline(formations,source.segments,10);
  const at = (t: number,id: number) => stageAtTime(line,t,map).dancers.find(d => d.id === id)!;
  assert.ok(at(2.7,8).x > at(2.7,3).x, "实测走向支持从对面通过，借来的框没有提供第二次停留证据");
  assert.ok(at(2.3,8).x < at(2.3,3).x);
  for (const t of [2.4,2.5,2.7,3,3.5]) assert.equal(at(t,8).depthUncertain,true);
  assert.equal(at(3.7,8).depthUncertain,false);
  assert.deepEqual(source.frames,before);
});

test("短换边以原采样确定两端，不能因卡边多出零点几帧切换轨迹", () => {
  const { formations, source } = shortExchangeScene();
  source.segments[0].sourceFrameTimestamps = [1,1.9,2];
  source.segments[1].sourceFrameTimestamps = [4,4.1,4.2,9];
  const view = (startTime: number) => {
    const run = { ...source,segments:[source.segments[0],{...source.segments[1], startTime}] };
    const p = buildTrajectories(run,formations,null,{ground:null,followVideo:true});
    const t = buildFormationTimeline(formations,run.segments,10);
    return stageAtTime(t,2.7,p).dancers;
  };
  const a = view(4.04999), b = view(4.05001);
  for (const d of a) {
    const e = b.find(q => q.id === d.id)!;
    assert.ok(Math.hypot(d.x-e.x,d.y-e.y) < .01);
  }
});

test("模板压缩了前后距离时，不能把原地者拉出一个圆点、或让邻排从身后穿过", () => {
  const { actors, formations, source } = shortExchangeScene();
  // 12 号在 y=51 没动，3 号从旁边 y=53 通过，卡片把二人一起向观众拉了 8 格。
  for (const d of actors) {
    if (d.id === 12) d.at = () => ({ x:18, y:51 });
    if (d.id === 3) {
      const old = d.at;
      d.at = t => ({ ...old(t), y:53 });
    }
  }
  for (const f of formations) for (const d of f.dancers) {
    if (d.id === 12) d.y = 59;
    if (d.id === 3) d.y = 61;
  }
  source.formations = structuredClone(formations);
  source.frames = framesOf(actors);
  source.frames.forEach(addVisibleJoints);
  const map = buildTrajectories(source, formations, null, { ground:null, followVideo:true });
  const line = buildFormationTimeline(formations, source.segments, 10);
  const still = map.get(transitionKey("A","B"))!.get(12)!;
  assert.ok(still.videoClock && !still.moves);
  assert.equal(nextStepFor(line,stageAtTime(line,1.9,map),1.9,12,map,true)?.kind,"stay");
  for (let i=200; i<=440; i++) {
    const { dancers } = stageAtTime(line,i/100,map);
    const a = dancers.find(d => d.id === 12)!;
    const b = dancers.find(d => d.id === 3)!;
    assert.ok(Math.abs(a.y-59) <= 4+1e-6, "原地者不走出容差");
    assert.ok(b.y > a.y, "有同帧依据的前后顺序不能被改反");
    assert.equal(a.x,18);
  }
  assert.ok(still.points.some(p => p.y < 59), "仍保留实测在卡位后方的信息");
});

test("短换边能辨认这一个人，但该帧身份仅为推断时保留估位标记", () => {
  const { formations, source } = shortExchangeScene();
  const f = source.frames.find(f => f.timestamp === 3.2)!;
  const p = f.persons.find(d => d.targetDancerId === 8)!;
  p.identityConfidence = .8;
  const map = buildTrajectories(source,formations,null,{ground:null,followVideo:true});
  const line = buildFormationTimeline(formations,source.segments,10);
  const at = (t:number) => stageAtTime(line,t,map).dancers.find(d=>d.id===8)!;
  assert.equal(at(3.2).depthUncertain,true);
  assert.ok(!at(3.1).depthUncertain && !at(3.3).depthUncertain);
  assert.equal(p.identityConfidence,.8);
});

test("实际起步较晚而模板已经令圆点离开时，显示提示注明估算，实测起步不被改写", () => {
  const { actors, formations, source } = shortExchangeScene();
  actors[0].at = t => ({ x: lerp(39,69,(t-3.2)/1.2), y:30 });
  source.frames = framesOf(actors);
  source.frames.forEach(addVisibleJoints);
  const map = buildTrajectories(source,formations,null,{ground:null,followVideo:true});
  const line = buildFormationTimeline(formations,source.segments,10);
  const route = map.get(transitionKey("A","B"))!.get(8)!;
  assert.ok(route.videoClock && route.leaveAt! >= 3);
  const next = nextStepFor(line,stageAtTime(line,1.9,map),1.9,8,map,true);
  assert.ok(next?.kind === "move");
  const left = route.points.find(p => Math.hypot(p.x-route.start.x,p.y-route.start.y)>4)!;
  assert.ok(left.t < route.leaveAt!);
  assert.ok(next.at < left.t && next.guess);
});

test("短换位中间掉一帧，不能把原地者的整条轨迹切回另一条基线", () => {
  const { actors, formations, source } = shortExchangeScene();
  actors[2].at = () => ({ x:18,y:51 });
  for (const f of formations) f.dancers[2].y = 59;
  source.formations = structuredClone(formations);
  source.frames = framesOf(actors);
  source.frames.forEach(addVisibleJoints);
  const line = buildFormationTimeline(formations,source.segments,10);
  const calculate = () => buildTrajectories(source,formations,null,{ground:null,followVideo:true});
  const before = calculate();
  const missing = source.frames.find(p => p.timestamp === 3.2)!;
  missing.persons = [];
  missing.detectionCandidates = [];
  missing.detectionCount = missing.rawDetectionCount = 0;
  const after = calculate();
  const at = (map: ReturnType<typeof calculate>,t: number) =>
    stageAtTime(line,t,map).dancers.find(q => q.id === 12)!;
  assert.equal(at(after,3.2).depthUncertain,true);
  for (const t of [2.5,3,3.2,3.4,4]) assert.ok(Math.abs(at(before,t).y-at(after,t).y)<.01);
});

test("孤立缺帧不能把旁边一次脚点抖动放大成落位，补点仍为估位", () => {
  const { actors, formations, source } = shortExchangeScene();
  const old = actors[1].at;
  actors[1].at = t => ({ ...old(t), y:t===2.9 ? 80 : 74 });
  source.frames = framesOf(actors);
  source.frames.forEach(addVisibleJoints);
  const sample = (frames: NativePoseFrameDetection[]) => {
    const map = buildTrajectories({ ...source,frames },formations,null,{ground:null,followVideo:true});
    const line = buildFormationTimeline(formations,source.segments,10);
    return (t: number) => stageAtTime(line,t,map).dancers.find(q=>q.id===3)!;
  };
  const all = sample(source.frames);
  const gap = sample(source.frames.filter(f => f.timestamp !== 3));
  assert.equal(gap(3).depthUncertain,true);
  assert.ok(Math.abs(gap(2.9).y-all(2.9).y) < 2, "缺帧旁的脚点仍有前后证据可去抖");
  assert.ok(!gap(2.9).depthUncertain);
});

test("短换边不能把原始站位视图当成标准卡", () => {
  const {formations,source} = shortExchangeScene();
  const cards=formations.map(f=>({...f,rawDancers:f.dancers.map(d=>({...d,x:d.x+1}))}));
  const shown=cards.map(f=>({...f,dancers:f.rawDancers}));
  const map=buildTrajectories({...source,formations:cards},shown,null,{ground:null,followVideo:true});
  for(const p of map.get(transitionKey("A","B"))!.values())assert.ok(!p.videoClock);
});

test("切到原始视图后，两端站位碰巧相同也不能套用标准卡的换边规则", () => {
  const { formations, source } = shortExchangeScene();
  const cards = formations.map(f => ({ ...f, rawDancers: structuredClone(f.dancers) }));
  const shown = cards.map(f => ({ ...f, dancers: f.rawDancers }));
  const map = buildTrajectories({ ...source, formations: cards }, shown, null,
    { ground: null, followVideo: true, useRaw: "alreadyApplied" });
  for (const p of map.get(transitionKey("A","B"))!.values()) assert.ok(!p.videoClock);
});

test("短换边不能替代人手编辑、删段、原始站位或缺少明确身份的编排", () => {
  const { formations, source } = shortExchangeScene();
  const ordinary = (cards = formations, run: Parameters<typeof buildTrajectories>[0] = source, followVideo = true, useRaw = false) => {
    const map = buildTrajectories(run,cards,null,{ ground: null, followVideo, useRaw });
    const paths = map.get(transitionKey("A","B"))!;
    assert.ok(paths.size > 0 && [...paths.values()].every(p => !p.videoClock));
  };
  ordinary(formations, source, false);
  ordinary(formations, source, true, true);
  ordinary([{...formations[0],isManuallyEdited:true},formations[1]]);
  ordinary([formations[0],{...formations[1],startTime:4.3}]);
  ordinary(formations,{...source,identity:{removedSpans:[{start:2.7,end:3.1}]} as AutoFormationAnalysisRun["identity"]});
  // 同一批采样的时间戳有小幅抖动，仍容不下两次完整接缝。
  for (const startTime of [3.99,4,4.01]) {
    ordinary(formations,{...source,segments:[source.segments[0],{...source.segments[1],startTime}]});
  }
  for (const update of [{trackingState:"lost" as const},{trackId:"new-track"},{unidentified:true},{identityConfidence:.8}]) {
    const cards = structuredClone(formations);
    Object.assign(cards[1].dancers[0],update);
    ordinary(cards,{...source,formations:cards});
  }
  const sameOrder = structuredClone(formations);
  sameOrder[1].dancers = structuredClone(sameOrder[0].dancers);
  ordinary(sameOrder,{...source,formations:sameOrder});
});

test("换位中的短停保留视频时钟，不把前后两段重新拉伸，普通短接、改过的边界除外", () => {
  const actors = [{id:1, at:(t:number) => ({x:40, y:45 + 15*Math.max(0,1-Math.abs(t-2.3)/1.2)})}];
  const cast = [{...dancer(1,40,45),trackId:"dancer-1",trackingState:"tracked" as const,identityConfidence:1}];
  const {run,frames,formations} = scene(actors,{a:cast,b:cast});
  frames.forEach(addVisibleJoints);
  Object.assign(run.segments[0],{startTime:.9,endTime:1.1,representativeTime:1,holdSource:"loose",
    sourceFrameTimestamps: Array.from({length:17},(_,i) => (2+i)/10)});
  Object.assign(run.segments[1],{startTime:3.5,representativeTime:9});
  const sample = (cards=formations,followVideo=true) => {
    const map = buildTrajectories({...run,formations,expectedPeople:1},cards,null,{ground:null,followVideo});
    return {path:map.get(transitionKey("A","B"))!.get(1)!,
      middle:stageAtTime(buildFormationTimeline(cards,run.segments,10),2.3,map).dancers[0]};
  };
  assert.equal(sample().path.videoClock,true);
  assert.ok(sample().middle.y>55);
  assert.ok(!sample(formations,false).path.videoClock);
  assert.ok(!sample([{...formations[0],isManuallyEdited:true},formations[1]]).path.videoClock);
  assert.ok(!sample([formations[0],{...formations[1],startTime:3.4}]).path.videoClock);
  run.segments[1].startTime=3;
  assert.ok(!sample().path.videoClock);
  run.segments[1].startTime=3.5;
  run.segments[0].sourceFrameTimestamps=[.9,1,1.1];
  assert.ok(!sample().path.videoClock);
});

// 两人已换边，起点卡的间距却比实测宽。第三人沿纵深移动，独立计时。
function earlyPass(flip = false, spacing = 11, adjacent = false, offset = (t: number) => lerp(5, -19, (t - 2) / 2)) {
  const actors = [8, 3].map((id, i) => {
    const sign = (i ? 1 : -1) * (flip ? -1 : 1);
    return { id, at: (t: number) => ({ x: 50 + sign * offset(t), y: 43 + 26 * i }) };
  });
  actors.push({ id: 12, at: (t: number) => adjacent
    ? { x: 54 - lerp(5, -19, (t - 2.1) / 2), y: 91 }
    : { x: 15, y: straight(t).x + 7 } });
  const cast = (t: number) => actors.map(({ id, at }) => {
    const { x, y } = at(t);
    const initial = id === 12 ? (adjacent ? 44 : x) : 50 + Math.sign(x-50) * spacing;
    return { ...dancer(id, t === 1 ? initial : x, y),
      trackId: "dancer-" + id, trackingState: "tracked" as const, identityConfidence: 1 };
  });
  const { frames, formations, run } = scene(actors, { a: cast(1), b: cast(9) });
  frames.forEach(addVisibleJoints);
  run.segments.forEach((s,i) => { s.representativeTime = formations[i].videoTime; });
  const input = { ...run, formations, expectedPeople: actors.length };
  const get = (cards = formations, data = input) => {
    const map = buildTrajectories(data, cards, null, { ground: null, followVideo: true });
    const timeline = buildFormationTimeline(cards, data.segments, 10);
    return { paths: map.get(transitionKey("A","B"))!,
      at: (t: number, id: number) => stageAtTime(timeline, t, map).dancers.find(d => d.id === id)! };
  };
  return { get, input };
}

test("换边实测已持续时，起步缓动不能把两人留在旧序，镜像、纵深和时钟独立", () => {
  for (const flip of [false, true]) {
    const { get, input } = earlyPass(flip);
    const before = structuredClone(input);
    const old = structuredClone(input);
    old.frames.forEach(f => { delete f.detectionCandidates; });
    const basis = get(old.formations,old), play = get();
    const order = (t: number) => (play.at(t,8).x - play.at(t,3).x) * (flip ? -1 : 1);
    assert.ok(order(2.4) < 0 && order(2.5) > 0);
    assert.deepEqual(play.paths.get(12), basis.paths.get(12));
    for (const id of [3,8]) {
      const a = basis.paths.get(id)!, b = play.paths.get(id)!;
      assert.ok(b.videoClock && b.activePoints === b.points);
      assert.deepEqual({ ...b, points:a.points, activePoints:a.activePoints },a);
      for (const [j,p] of b.points.entries()) {
        const q = a.points[j];
        assert.deepEqual(p, { ...q, x: p.t > 2 && p.t < 3 ? p.x : q.x });
        const prev = b.points[j-1];
        if (prev) assert.ok(Math.hypot(p.x-prev.x,p.y-prev.y) <= 40*(p.t-prev.t));
      }
    }
    assert.deepEqual(input, before);
  }
});

test("换边实测前一帧仍是旧序，不能被清洗点提前拉过线", () => {
  const offset = (t: number) => t <= 2 ? 5 :
    [4,3,2,1,.5,-3,-6,-9,-12,-15,-18][Math.round(t*10)-21] ?? -19;
  const { get } = earlyPass(false,11,false,offset);
  const play = get();
  assert.ok(play.at(2.5,8).x < play.at(2.5,3).x);
});

test("换边实测不能用旧插值覆盖遮挡里已经确定的站定位置", () => {
  const offset = (t: number) => t <= 2 ? 4.5 : t === 2.1 ? 2.5 : t === 2.2 ? 1 :
    t <= 2.5 ? -(t-2.2)*10 : t < 3.8 ? -3 : Math.max(-25,-3-(t-3.7)*20);
  const { get, input } = earlyPass(false,6,false,offset);
  for (const f of input.formations) Object.assign(f.dancers[2], { x:57, y:48 });
  for (const frame of input.frames) {
    const t = frame.timestamp;
    const x = t <= 2.3 ? 57 : t === 2.4 ? 56 : t === 2.5 ? 55 : t <= 3.7 ? 54 : t === 3.8 ? 55 : t === 3.9 ? 56 : 57;
    frame.persons[2] = person(12,x*10,480);
    if (t >= 3.8 && t < 4.8) frame.persons.shift();
    addVisibleJoints(frame);
  }
  const play = get();
  assert.ok(play.at(2.3,8).x > play.at(2.3,3).x);
  for (const t of [2.6,2.7,2.8,2.9,3]) assert.ok(Math.abs(play.at(t,8).x - 53) < .01, String(t));
});

test("换边实测不能制造与第三个人的假交叉", () => {
  const { get, input } = earlyPass(false,11,true);
  const actual = get();
  for (const t of [2.4,2.5,2.6]) assert.ok(actual.at(t,8).x < actual.at(t,12).x);
  input.frames.forEach(f => { delete f.detectionCandidates; });
  assert.deepEqual(actual.paths, get().paths);
});

test("换边实测缺一端、只有两帧、借框、手改或提速过大，保留原起步", () => {
  for (const mode of ["before","brief","borrow","edited","fast"]) {
    const { get, input } = earlyPass(false,mode === "fast" ? 21 : 11);
    const cards = structuredClone(input.formations);
    if (mode === "edited") cards[1].isManuallyEdited = true;
    if (mode === "before") delete input.frames[24].detectionCandidates;
    if (mode === "brief") delete input.frames[27].detectionCandidates;
    if (mode === "borrow") input.frames[26].detectionCandidates![1].confidence -= .01;
    const actual = get(cards);
    input.frames.forEach(f => { delete f.detectionCandidates; });
    assert.deepEqual(actual.paths, get(cards).paths, mode);
  }
});

function midRouteBorrow() {
  const { run,frames,formations } = scene([{id:1,at:straight}],
    {a:[dancer(1,20,50)],b:[dancer(1,80,50)]});
  frames.forEach(addVisibleJoints);
  for (const i of [40,41,43,44]) frames[i].persons[0] = structuredClone(frames[42].persons[0]);
  const play = (followVideo = true) => buildTrajectories(run,formations,null,{ground:null,followVideo});
  return {run,frames,formations,play};
}

test("跟视频看，同一实框前后借用都应提示估位，保留原坐标、时钟和编号", () => {
  const {run,frames,formations,play} = midRouteBorrow();
  const key = transitionKey("A","B");
  const original = structuredClone(run);
  const paths = play(), path = paths.get(key)!.get(1)!;
  const timeline = buildFormationTimeline(formations,run.segments,10);
  const mirrored = mirrorTrajectories(paths,true);
  assert.ok(path.videoClock && path.points === path.activePoints);
  assert.deepEqual(run,original);
  for (const t of [3.9,4,4.1,4.2,4.3,4.4,4.5]) {
    const borrowed = [4,4.1,4.3,4.4].includes(t);
    const point = path.points.find(p => p.t === t)!;
    assert.equal(point.kind,borrowed ? "filled" : "seen",String(t));
    const d = stageAtTime(timeline,t,paths).dancers[0];
    const reverse = stageAtTime(mirrorTimeline(timeline,true),t,mirrored).dancers[0];
    assert.equal(d.id,1);
    assert.equal(d.depthUncertain,borrowed);
    assert.equal(reverse.depthUncertain,borrowed);
    assert.ok(Math.abs(100 - d.x - reverse.x) < 1e-6);
  }
  const ordinary = play(false);
  frames.forEach(f => { delete f.detectionCandidates; });
  const reference = play().get(key)!.get(1)!;
  assert.deepEqual({...path,points:reference.points,activePoints:reference.activePoints},reference);
  assert.deepEqual(path.points.map(p => ({...p,kind:"seen"})),reference.points);
  assert.deepEqual(play(false),ordinary);
});

test("借框提示不靠坐标猜测，实框优先，旧档、歧义或超过时间窗均不推断来源", () => {
  for (const variant of ["direct","noBoxes","sameTime","ambiguous","foot","wrongId","old","otherPose"]) {
    const {frames,play} = midRouteBorrow();
    const ref = frames[42].persons[0];
    const target = frames[41];
    if (variant === "direct") target.detectionCandidates = [structuredClone(ref)];
    if (variant === "noBoxes") delete target.detectionCandidates;
    if (variant === "sameTime") frames[42].timestamp = target.timestamp;
    if (variant === "ambiguous") frames[43].detectionCandidates = [structuredClone(ref)];
    if (variant === "foot") target.persons[0].footPoint.x++;
    if (variant === "wrongId") ref.targetDancerId = 2;
    if (variant === "old") target.persons[0] = structuredClone(frames[38].persons[0]);
    if (variant === "otherPose") target.persons[0].keypoints[0].score = .96;
    const points = play().get(transitionKey("A","B"))!.get(1)!.points;
    assert.equal(points.find(p => p.t === 4.1)?.kind,"seen",variant);
  }
});

// 起步时人被挡住，露出前两帧有时复用露出后的检测框。
function hiddenStart(flip: boolean, borrowed: boolean) {
  const x = (value: number) => flip ? 100 - value : value;
  const actors = [
    { id: 9, at: (t: number) => ({ x:x(lerp(20,37,(t-2)/1.2) + lerp(0,28,(t-5)/.9)), y:46 }) },
    { id: 1, at: (t: number) => ({ x:x(86), y:lerp(60,30,(t-2)/6) }) },
  ];
  const cast = (t: number) => actors.map(({id,at}) => ({
    ...dancer(id,at(t).x,at(t).y), trackId:"dancer-"+id, trackingState:"tracked" as const, identityConfidence:1,
  }));
  const { run, frames, formations } = scene(actors,{a:cast(1), b:cast(9)});
  run.segments.forEach((s,i) => { s.representativeTime = formations[i].videoTime; });
  frames.forEach(addVisibleJoints);
  for (const f of frames.slice(20,24)) {
    if (borrowed && f.timestamp >= 2.2) f.persons[0] = structuredClone(frames[24].persons[0]);
    else f.persons.shift();
  }
  const input = { ...run, formations, expectedPeople: actors.length };
  const get = (r = input, cards = formations) =>
    buildTrajectories(r,cards,null,{ground:null,followVideo:true}).get(transitionKey("A","B"))!;
  const baseline = (identified = borrowed) => {
    const original = structuredClone(input);
    original.frames.forEach(f => { delete f.detectionCandidates; });
    const expected = get(original);
    // 对照保留旧版坐标、时钟及其他人的路线。已知两处复制的框只允许改变估位提示。
    if (identified) {
      const route = expected.get(9)!;
      assert.ok(route.videoClock && route.points === route.activePoints);
      for (const t of [2.2,2.3]) {
        const point = route.points.find(p => p.t === t)!;
        assert.equal(point.kind,"seen");
        point.kind = "filled";
      }
    }
    return expected;
  };
  return { get, input, baseline, x };
}

test("遮挡后重现，持续实测位移不再被卡片拉回，提前借框仍属补点", () => {
  for (const flip of [false,true]) for (const borrowed of [true,false]) {
    const { input, get, baseline, x } = hiddenStart(flip,borrowed);
    const original = structuredClone(input), prior = baseline(), paths = get();
    const a = prior.get(9)!, b = paths.get(9)!;
    assert.ok(a.videoClock && b.videoClock);
    assert.ok(Math.abs(samplePath(b,2.4).x - x(20+17*.4/1.2)) < .5);
    assert.deepEqual(paths.get(1),prior.get(1));
    assert.deepEqual({...b,points:a.points,activePoints:a.activePoints},a);
    assert.ok(b.activePoints === b.points);
    for (const [i,p] of b.points.entries()) {
      const q = a.points[i];
      assert.deepEqual(p,{...q,x:p.t>2 && p.t<3 ? p.x : q.x,kind:p.t<2.4 ? "filled" : q.kind});
    }
    assert.deepEqual(input,original);
  }
});

test("遮挡后重现缺证、借用其他时刻、手改或没有起步断档时不缩短缓动", () => {
  for (const variant of ["confidence","candidate","borrow","weakBorrow","hip","ankle","jump","manual","visible","speed"]) {
    const { input, get, baseline } = hiddenStart(false,true);
    const f = input.frames;
    if (variant === "confidence") f[25].persons[0].identityConfidence = .8;
    if (variant === "candidate") f[26].detectionCandidates!.shift();
    if (variant === "borrow") f[23].persons[0] = structuredClone(f[25].persons[0]);
    if (variant === "weakBorrow") f[23].persons[0].needsReview = true;
    if (variant === "ankle") {
      for (const p of [f[26].persons[0],f[26].detectionCandidates![0]]) p.keypoints[2].score = .1;
    }
    if (variant === "jump") {
      // 单帧强号挂到旁边的人。中位滤波会消掉尖刺，仍不能用它证明本人的连续性。
      const p = f[26].persons[0];
      f[26].persons[0] = person(9,p.footPoint.x+70,p.footPoint.y);
      addVisibleJoints(f[26]);
    }
    if (variant === "hip") {
      for (const p of [f[24].persons[0],f[24].detectionCandidates![0]]) p.keypoints[0].score = .1;
    }
    if (variant === "manual") input.formations[1].isManuallyEdited = true;
    if (variant === "visible") f[21].persons.unshift(structuredClone(f[21].detectionCandidates![0]) as NativePosePerson);
    if (variant === "speed") input.formations[0].dancers[0].x = 7;
    // hip 改过来源帧的关键点，借来的旧记录已无法与它逐点匹配。
    const actual = get();
    if (variant === "manual") assert.ok(!actual.get(9)!.videoClock);
    assert.deepEqual(actual,baseline(variant !== "hip" && variant !== "manual"),variant);
  }
});

test("遮挡后重现不把并行同伴穿过去，不借局部换号或合框证明移动", () => {
  for (const mode of ["parallel","swapped","merge","outside","duplicate","unrelated"]) {
    const { get, input, baseline } = hiddenStart(false,true);
    if (mode === "parallel") {
      for (const f of input.frames) {
        const b = f.detectionCandidates![0].footPoint!;
        const peer = person(6,b.x+20,775);
        f.persons.push(peer);
        const sample = { ...f,persons:[peer] };
        addVisibleJoints(sample);
        f.detectionCandidates!.push(sample.detectionCandidates![0]);
        f.detectionCount = f.rawDetectionCount = 3;
      }
      for (const f of input.formations) f.dancers.push({...dancer(6,f.dancers[0].x+2,77.5),trackId:"dancer-6"});
      input.expectedPeople = 3;
    } else if (mode === "outside" || mode === "duplicate") {
      const f = input.frames[26];
      for (const p of [f.persons[0],f.detectionCandidates![0]]) {
        if (mode === "duplicate") p.keypoints.push({...p.keypoints[0]});
        else p.keypoints[0].x = p.bbox!.x1-1;
      }
    } else {
      const id = mode === "unrelated" ? 7 : 9;
      const identity: NonNullable<AutoFormationAnalysisRun["identity"]> = {
        method:"anchored-offline-colour-v1", detectionSource:"native", detectionFps:FPS,
        anchorTimes:[1,9], usableClicks:[2,2], labelsBySource:{},consistencyCuts:0,corrections:[],
        precheck:{S:null,C:0,U:0,X:0,comparablePairs:0,tier:"fair"},
        scopedSwaps:mode === "merge" ? [] : [{time:2.2,endTime:2.7,a:id,b:1}],
        mergeEvents:mode === "merge" ? [{time:2.3,dancers:[9,1]}] : [],
      };
      Object.assign(input,{identity});
    }
    const changed = get(), prior = baseline();
    if (mode === "unrelated") assert.notDeepEqual(changed,prior);
    else assert.deepEqual(changed,prior,mode);
  }
});

test("遮挡后重现，不能在画面里提前穿过前排没有走动时钟的人", () => {
  const ground = {centreX:500,horizonY:0,slope:.5,focal:1000,middleDepth:4,unitsPerBody:16,source:"fitted" as const};
  const actors = [
    {id:9, at:(t:number) => ({x:23+lerp(0,18,(t-2)/1.2)+lerp(0,22,(t-5)/.9), y:400})},
    {id:1, at:(t:number) => ({x:66,y:lerp(680,410,(t-2)/6)})},
    {id:5, at:() => ({x:41.5,y:800})},
  ];
  const image = actors.map(({id,at}) => ({id,at:(t:number) => {
    const { x,y } = at(t);
    return {x:50+(x-50)*y/320, y:y/10};
  }}));
  const cast = (t:number) => actors.map(({id,at}) => {
    const {x,y} = at(t);
    return {...dancer(id,id===5?39.4:x,50-(2000/y-4)*16),trackId:"dancer-"+id};
  });
  const {run,frames,formations} = scene(image,{a:cast(1),b:cast(9)});
  run.segments.forEach((s,i) => { s.representativeTime = formations[i].videoTime; });
  for (const f of frames) {
    for (const p of f.persons) {
      const h = p.footPoint.y/2;
      Object.assign(p.bbox!,{y1:p.footPoint.y-h,x1:p.footPoint.x-.16*h,x2:p.footPoint.x+.16*h});
    }
    addVisibleJoints(f);
    if (f.timestamp >= 2 && f.timestamp < 2.4) f.persons.shift();
  }
  const map = buildTrajectories({...run,formations,expectedPeople:3},formations,null,{ground,followVideo:true});
  const timeline = buildFormationTimeline(formations,run.segments,10);
  for (const t of [2.4,2.5]) {
    const ds = stageAtTime(timeline,t,map).dancers;
    const px = ({x,y}: FormationDancer) => (x-50)/(4+(50-y)/16);
    assert.ok(px(ds.find(d => d.id===9)!) < px(ds.find(d => d.id===5)!));
  }
});

// 一人前后折返，编号丢失；另一人持续移动提供全组时钟。
function unseenDetour(k: number, direction: number) {
  const actors = Array.from({ length:k }, (_,i) => ({
    id:i+1, at:(t:number) => ({
      x: 8 + i * 84 / (k-1),
      y: i === 0 ? 50 + direction * lerp(0,24,1-Math.abs(t-5)/2.5) : i === 1 ? straight(t).x : 50,
    }),
  }));
  const cast = (t:number) => actors.map(p => ({...dancer(p.id,p.at(t).x,p.at(t).y),trackId:"dancer-"+p.id}));
  const { frames, formations, run } = scene(actors,{a:cast(1), b:cast(9)});
  run.segments.forEach((s,i) => { s.representativeTime = formations[i].videoTime; });
  const routeEvidence: { time:number; det:number; dancer:number }[] = [];
  for (const f of frames) {
    addVisibleJoints(f);
    if (f.timestamp < 2.6 || f.timestamp > 7.4) continue;
    f.persons.shift();
    routeEvidence.push({time:f.timestamp,det:0,dancer:1});
  }
  const identity: NonNullable<AutoFormationAnalysisRun["identity"]> = {
    method:"anchored-offline-colour-v1", detectionSource:"native", detectionFps:FPS, tracking:"auto",colourCues:true,
    anchorTimes:[1,9], usableClicks:[k,k], labelsBySource:{},consistencyCuts:0,corrections:[],
    precheck:{S:null,C:0,U:0,X:0,comparablePairs:0,tier:"fair"},
  };
  const get = (withEvidence=true,followVideo=true) => {
    const input = {...run,formations,expectedPeople:k,identity:withEvidence?{...identity,routeEvidence}:identity};
    const map = buildTrajectories(input,formations,null,{ground:null,followVideo});
    const timeline=buildFormationTimeline(formations,run.segments,10);
    return { map, edge:map.get(transitionKey("A","B"))!, at:(t:number)=>stageAtTime(timeline,t,map).dancers };
  };
  return {get,identity,formations,frames,routeEvidence,segments:run.segments};
}

test("失号绕行只补原有直线估位，保留其他人的时钟、卡位、提示和原帧", () => {
  for (const k of [3,5,8]) for (const sign of [-1,1]) {
    const x=unseenDetour(k,sign);
    const before=JSON.stringify(x);
    const old=x.get(false), now=x.get();
    assert.equal(old.edge.get(1)?.fallback,"linear");
    assert.equal(old.at(5)[0].y,50);
    assert.ok((now.at(5)[0].y-50)*sign>20);
    assert.equal(now.at(5)[0].depthUncertain,true);
    assert.deepEqual(x.get(true,false).edge,x.get(false,false).edge);
    for(const t of [1,2,2.4,3.6,5,6.1,7.9,8,9]) {
      assert.deepEqual(now.at(t).slice(1),old.at(t).slice(1));
      if(t<=2||t>=8)assert.deepEqual(now.at(t),old.at(t));
    }
    assert.equal(JSON.stringify(x),before);
  }
});

test("局部对调不取消远端或其他舞者的实框绕行，撤回后原路恢复", () => {
  const x = unseenDetour(5,-1), before = x.get().edge;
  assert.notDeepEqual(before,x.get(false).edge);
  const here = { time:3, endTime:7, a:1, b:2 };
  for (const key of ["corrections","scopedSwaps"] as const) {
    for (const swap of [{ ...here, time:.1,endTime:1.8 }, { ...here, time:8.2,endTime:9.9 }, { ...here,a:3,b:4 }]) {
      x.identity[key] = [swap];
      assert.deepEqual(x.get().edge,before);
    }
    for (const swap of [here,{ ...here, time:1,endTime:1.98 },{ ...here,time:8.03,endTime:9 }]) {
      x.identity[key] = [swap];
      assert.deepEqual(x.get().edge,x.get(false).edge);
    }
    x.identity.numberingBasis = {labels:0,clicks:0};
    x.identity[key] = [here,here];
    assert.deepEqual(x.get().edge,before);
    x.identity[key] = [];
    delete x.identity.numberingBasis;
  }
});

test("整段改号按本次识别的走位提示取实框，复算、单卡叠加、合框与旧档互不串号", () => {
  const x = unseenDetour(5,1);
  const first = {time:0,a:1,b:2}, second = {time:0,a:2,b:3};
  x.identity.corrections = [first];
  const get = (id:number) => routeObservations({ frames:x.frames, sampleFps:FPS, expectedPeople:5,
    identity:{...x.identity,routeEvidence:x.routeEvidence} },x.frames,id,2,8);
  const rename = (id:number) => {
    for (const f of x.frames) {
      for (const p of f.persons) if (p.targetDancerId === id || p.targetDancerId === id-1) {
        p.targetDancerId = p.targetDancerId === id ? id-1 : id;
        p.trackId = "dancer-"+p.targetDancerId;
      }
    }
  };
  rename(2);
  assert.equal(get(2),undefined);
  x.identity.numberingBasis = {labels:0,clicks:0};
  const target = () => get(3)?.frames[50].persons.find(p => p.targetDancerId === 3);
  assert.equal(get(2)?.frames[50].persons.slice(-1)[0]?.targetDancerId,2);
  x.identity.scopedSwaps = [second];
  rename(3);
  assert.equal(target()?.needsReview,true);
  // 重认只套用全局改号，走位提示已包含第一次置换。
  x.identity.numberingBasis = {labels:0,clicks:1};
  x.routeEvidence.forEach(p => p.dancer=2);
  assert.equal(target()?.needsReview,true);
  x.identity.mergeEvents = [{ time:2.4, dancers:[2,4] }];
  assert.equal(get(3),undefined);
  x.identity.mergeEvents = [];
  x.identity.scopedSwaps = [{...second,time:5}];
  assert.equal(get(3),undefined);
});

test("走位取证按队形端点的百分秒精度接实框，保留段内原时刻，不能越界借人", () => {
  for (const side of [-1,1]) for (const ms of [-6,-3,0,3,6]) {
    const x=unseenDetour(5,1);
    const boundary=side===1?8:2;
    const i=boundary*FPS, actual=boundary+ms/1000;
    x.frames[i].timestamp=actual;
    const run={frames:x.frames,sampleFps:FPS,expectedPeople:5,identity:{...x.identity,routeEvidence:x.routeEvidence}};
    const corrected=routeObservations(run,x.frames,1,2,8)!;
    assert.equal(corrected.frames[i].timestamp,ms*side===3?boundary:actual);
    assert.equal(x.frames[i].timestamp,actual);
    x.frames[i].detectionCandidates=[];
    const absent=routeObservations(run,x.frames,1,2,8)!;
    assert.equal(absent.frames[i].timestamp,actual);
    assert.ok(!absent.frames[i].persons.some(p=>p.targetDancerId===1));
  }
});

test("失号绕行不把邻帧借来的起步或到达位置计作本帧实测", () => {
  const x=unseenDetour(3,1);
  for (const i of [24,75]) {
    const p=x.frames[i].persons[0];
    x.frames[i].persons[0]={...p, bbox:{...p.bbox,x1:p.bbox.x1+4}};
  }
  const run={frames:x.frames,sampleFps:FPS,expectedPeople:3,identity:{...x.identity,routeEvidence:x.routeEvidence}};
  const observed=routeObservations(run,x.frames,1,2,8)!;
  for (const i of [24,75]) {
    assert.deepEqual(observed.frames[i].persons,x.frames[i].persons.slice(1));
    assert.equal(x.frames[i].persons.length,3);
  }
  for (const i of [23,76]) assert.deepEqual(observed.frames[i].persons,x.frames[i].persons);
});

test("失号绕行不越过重号、断帧、冲突点名、手改、弱框或目标轨迹中断", () => {
  type Example = ReturnType<typeof unseenDetour>;
  const failures: ((x:Example)=>void)[] = [
    x => { x.identity.anchorTimes.push(5); },
    x => { x.identity.mergeEvents = [{ time:5, dancers:[1,3] }]; },
    x => { x.identity.colourCues = false; },
    x => { x.identity.corrections = [{time:2,a:1,b:2}]; },
    x => { x.formations[1].isManuallyEdited = true; },
    x => { x.segments[1].endTime = x.segments[1].startTime = x.formations[1].videoTime; },
    x => { x.frames[50].timestamp = x.frames[49].timestamp; },
    x => { x.frames[50].detectionCandidates = []; },
    x => { x.frames[50].persons.push({...x.frames[50].persons[0],targetDancerId:1,trackId:"dancer-1"}); },
    x => { x.frames.forEach(f => {
      f.detectionCandidates![1].confidence = .1;
      f.persons.find(p => p.targetDancerId === 2)!.confidence = .1;
    }); },
    x => { x.routeEvidence.push(x.routeEvidence[0]); },
    x => { for(const e of x.routeEvidence) e.det=1; },
    x => { x.routeEvidence.length=3; },
  ];
  for(const change of failures) {
    const x=unseenDetour(5,1);
    change(x);
    assert.deepEqual(x.get().edge,x.get(false).edge,String(change));
  }
});

// 后排 1 在遮挡中已经换到 2 左边。前排从 5.6 一直挡到 7.2，后排的髋和两踝仍可辨认。
function behindFront(reverse = false) {
  const actors = [
    { id: 1, at: (t: number) => t > 5 && t < 5.6 ? null : { x: t <= 5 ? 67 : 50, y: t <= 5 ? 58 : 50 } },
    { id: 2, at: (t: number) => ({ x: t < 5.6 || t > 7.2 ? 60 : 51, y: 55 }) },
  ];
  const frames = framesOf(actors);
  for (const f of frames) {
    for (const p of f.persons) {
      if (p.targetDancerId === 1 && f.timestamp >= 5.6 && f.timestamp < 6.8) p.confidence = .45;
    }
    addVisibleJoints(f);
    if (reverse) f.timestamp = Math.round((10-f.timestamp)*10)/10;
  }
  return reverse ? frames.reverse() : frames;
}

test("遮挡边缘只剩两个采样间隔时，不把整段误差压到两帧内跳完", () => {
  const { run,formations } = scene([
    { id: 1, at: t => {
      if (t > 2.2 && t < 5.2 || t > 5.4 && t < 5.6) return null;
      const u = Math.max(0,Math.min(1,(t-2.2)/3.4));
      return { x: 80-60*u*u*(3-2*u), y: 50 };
    } },
    { id: 2, at: t => ({ x: 21, y: t < 5.6 ? 58 : lerp(55,67,(t-7.6)/.4) }) },
    { id: 3, at: t => ({ x: straight(t).x, y: 90 }) },
  ], { a: [dancer(1,80,50),dancer(2,21,58),dancer(3,20,90)],
       b: [dancer(1,20,50),dancer(2,21,67),dancer(3,80,90)] });
  for (const f of run.frames) addVisibleJoints(f);
  const p = buildTrajectories(run,formations,null,{ground:null,followVideo:true});
  const l = buildFormationTimeline(formations,run.segments,10);
  const xs = [5.3,5.4,5.5,5.6,5.7].map(t => stageAtTime(l,t,p).dancers[0].x);
  assert.ok(xs.slice(1).every((x,i) => Math.abs(x-xs[i]) <= 4),JSON.stringify(xs));
});

test("其他人分两次移动时，遮挡估计不在两次走动之间让人穿过去", () => {
  const { run,formations } = scene([
    { id: 1, at: t => t <= 2.2 ? { x:67, y:50 } : t < 5.6 ? null : { x:50,y:50 } },
    { id: 2, at: t => ({ x:51,y:lerp(55,67,(t-7.6)/.4) }) },
    { id: 3, at: t => ({ x: t < 5 ? lerp(20,50,(t-2)/1.5) : lerp(50,80,(t-6.5)/1.5), y:90 }) },
  ],{ a: [dancer(1,67,50),dancer(2,51,55),dancer(3,20,90)],
      b: [dancer(1,50,50),dancer(2,51,67),dancer(3,80,90)] });
  for (const f of run.frames) addVisibleJoints(f);
  const p = buildTrajectories(run,formations,null,{ground:null,followVideo:true});
  const l = buildFormationTimeline(formations,run.segments,10);
  assert.ok(timelineSegments(l,10,p).some(s => s.kind === "still" && s.start <= 4.6 && s.end >= 5.6));
  const xs = [4.6,5.1,5.6].map(t => stageAtTime(l,t,p).dancers[0].x);
  assert.equal(new Set(xs).size,1,JSON.stringify(xs));
});

function behindPath(frames: NativePoseFrameDetection[], reverse = false, withBoxes = true) {
  const ends = [{ x: 67, y: 58 }, { x: 50, y: 50 }];
  if (reverse) ends.reverse();
  const input = withBoxes ? frames : frames.map(f => ({ ...f, detectionCandidates: undefined }));
  return dancerTrajectory(input,1,2,8,.1,(x,y) => ({ x: x/10, y: y/10 }),frames[0].imageSize,
    ends[0],ends[1],ends[0],ends[1],20,undefined,true);
}

test("整段退直线时只用紧邻站定端的连续遮挡证据，保留估位和其他人的计时", () => {
  const frames = behindFront();
  const ends = (x: number, y: number) => [dancer(1,x,y),dancer(2,60,55)];
  const { formations, run } = scene([],{ a: ends(67,58), b: ends(49,50) });
  run.frames = frames;
  for (const f of frames) {
    const t = f.timestamp;
    if (t > 2.2 && t < 5.6) {
      f.persons = f.persons.filter(p => p.targetDancerId !== 1);
    } else if (t >= 5.6 && t < 8 && t !== 7.7) {
      f.persons[1] = person(2,510,550);
    }
    f.detectionCandidates = structuredClone(f.persons);
    f.rawDetectionCount = f.detectionCount = f.persons.length;
  }
  // 让前景有独立的视频时钟。第三人始终远离后排。
  for (const [i,card] of formations.entries()) card.dancers.push(dancer(3,i ? 80 : 20,90));
  for (const f of frames) {
    f.persons.push(person(3,10*straight(f.timestamp).x,900));
    f.detectionCandidates = structuredClone(f.persons);
    f.rawDetectionCount = f.detectionCount = f.persons.length;
  }
  const read = (frames: NativePoseFrameDetection[]) => {
    const p = buildTrajectories({ ...run, frames },formations,null,{ ground: null, followVideo: true });
    const l = buildFormationTimeline(formations,run.segments,10);
    return { p, s: stageAtTime(l,5.7,p), m: stageAtTime(mirrorTimeline(l,true),5.7,mirrorTrajectories(p,true)) };
  };
  const now = read(frames), old = read(frames.map(f => ({ ...f, detectionCandidates: undefined })));
  assert.ok(old.s.dancers[0].x > 51);
  assert.ok(now.s.dancers[0].x < 51,JSON.stringify(now.s.dancers[0]));
  assert.equal(now.s.dancers[0].depthUncertain,true);
  assert.ok(Math.abs(now.m.dancers[0].x+now.s.dancers[0].x-100)<1e-6);
  assert.deepEqual(now.s.dancers.slice(1),old.s.dancers.slice(1));
  assert.deepEqual(now.p.get(transitionKey("A","B"))!.get(1)?.moves,undefined);
  for (const dt of [-.003, .003]) {
    const shifted = structuredClone(frames);
    shifted[80].timestamp += dt;
    assert.deepEqual(read(shifted).s.dancers[0],now.s.dancers[0]);
  }
  formations[1].rawDancers = structuredClone(formations[1].dancers);
  formations[1].dancers[0].x -= 8;
  const snapped = read(frames);
  assert.deepEqual(snapped.s.dancers[0].x,now.s.dancers[0].x);
  const route = snapped.p.get(transitionKey("A","B"))!.get(1)?.estimate?.points;
  assert.ok(route);
  assert.equal(route[route.length-1].x,41);
  formations[1].dancers[0].x += 8;
  frames[80].persons[0].needsReview = true;
  assert.deepEqual(read(frames).s,old.s);
});

test("单侧到位的估计不能提前改写另一侧已经看清的左右关系", () => {
  for (const reverse of [false,true]) {
    const actors = [
      { id: 1, at: (t: number) => {
        if (t > 3.6 && t < 5.6) return null;
        const u = Math.max(0,(t-2)/6);
        return { x: t <= 3.6 ? 80-60*u*u*(3-2*u) : 20, y: 50 };
      } },
      { id: 2, at: (t: number) => ({ x: 21, y: lerp(55,67,(t-7.6)/.4) }) },
      { id: 3, at: (t: number) => ({ x: straight(t).x, y: 90 }) },
      { id: 4, at: () => ({ x: 61, y: 24 }) },
    ];
    const end = (x: number,y: number,u: number) => [dancer(1,x,50),dancer(2,21,y),dancer(3,u,90),dancer(4,61,24)];
    const { run,formations } = scene(actors,{ a: end(80,55,20), b: end(20,67,80) });
    for (const f of run.frames) {
      addVisibleJoints(f);
      if (reverse) f.timestamp = Math.round((10-f.timestamp)*10)/10;
    }
    if (reverse) {
      run.frames.reverse();
      [formations[0].dancers,formations[1].dancers] = [formations[1].dancers,formations[0].dancers];
    }
    const paths = buildTrajectories(run,formations,null,{ground:null,followVideo:true});
    const timeline = buildFormationTimeline(formations,run.segments,10);
    for (const time of [3.4,3.5,3.6]) {
      const at = reverse ? 10-time : time;
      const s = stageAtTime(timeline,at,paths).dancers;
      assert.ok(s[0].x > s[3].x,JSON.stringify(s[0]));
    }
  }
});

test("两端原就在同一处，遮挡中的侧倾不能变成来回走位", () => {
  const frames = behindFront();
  for (const f of frames) {
    if (f.timestamp <= 5) f.persons[0] = person(1,lerp(670,495,(f.timestamp-2)/2),500);
    if (f.timestamp >= 5.6 && f.timestamp <= 7.2) {
      for (const kp of f.persons[0].keypoints) if (kp.name?.endsWith("_hip")) kp.x += 18;
      f.detectionCandidates![0] = structuredClone(f.persons[0]);
    }
  }
  assert.deepEqual(behindPath(frames),behindPath(frames,false,false));
});

test("透视放大遮挡初始的脚点跳变时，不把脚还没落稳的时刻当成到位", () => {
  const frames = behindFront();
  for (const f of frames.filter(f => f.timestamp >= 5.6 && f.timestamp < 6)) {
    for (const kp of f.persons[0].keypoints) if (kp.name?.endsWith("ankle")) kp.y -= 45;
    f.detectionCandidates![0] = structuredClone(f.persons[0]);
  }
  const start = { x: 67, y: 58 }, end = { x: 50, y: 50 };
  const path = dancerTrajectory(frames,1,2,8,.1,(x,y) => ({ x: x/10, y: y/10 }),frames[0].imageSize,
    start,end,start,end,16,undefined,true);
  assert.ok(path.points.find(p => p.t === 5.6)!.x > 52);
  assert.ok(path.points.find(p => p.t === 6)!.x < 51);
});

test("个人遮挡中的估位不能改变全队走动时钟", () => {
  const frames = behindFront();
  assert.deepEqual(behindPath(frames).moves,behindPath(frames,false,false).moves);
});

test("后排在遮挡里提前到位，保留估位标志，正反向都不拖到完全露出才过线", () => {
  for (const reverse of [false,true]) {
    const frames = behindFront(reverse), snapshot = structuredClone(frames);
    const path = behindPath(frames,reverse), old = behindPath(frames,reverse,false);
    const at = reverse ? 4.4 : 5.6;
    const point = path.points.find(p => p.t === at)!;
    assert.equal(point.kind,"filled");
    assert.ok(point.x < 51 && Math.abs(point.y-50) < 1,JSON.stringify(point));
    assert.ok(old.points.find(p => p.t === at)!.x > 60);
    assert.deepEqual(path.points.filter(p => p.kind === "seen"),old.points.filter(p => p.kind === "seen"));
    assert.deepEqual(frames,snapshot);
  }
});

test("遮挡段中确实停过，补点按连续实框的进度区间通过，不能重摊整段移动", () => {
  for (const reverse of [false,true]) for (const vertical of [false,true]) {
    const tAt = (t: number) => reverse ? Math.round((10-t)*10)/10 : t;
    const pos = (v: number) => vertical ? {x:40,y:v} : {x:v,y:50};
    const at = (t: number) => t < 3 ? 30 : t < 4.3 ? lerp(32.6,34.6,(t-3)/1.2) : t < 5.1 ? null : 45;
    const frames = framesOf([
      { id:1, at:t => { const v=at(tAt(t)); return v===null ? null : pos(v); } },
      { id:2, at:t => { const s=tAt(t),p=pos(at(s)??30);
        return s >= 3 && s < 4.3 ? {x:p.x,y:p.y+3} : {x:69,y:80}; } },
    ]);
    for (const f of frames) addVisibleJoints(f);
    const ends = [pos(30),pos(45)];
    if (reverse) ends.reverse();
    const get = () => dancerTrajectory(frames,1,2,8,.1,(x,y)=>({x:x/10,y:y/10}),frames[0].imageSize,
      ends[0],ends[1],ends[0],ends[1],20,undefined,true);
    const path=get();
    const read = (t: number) => {
      const q=path.points.find(p=>p.t===tAt(t))!;
      assert.equal(q.kind,"filled");
      return vertical ? q.y : q.x;
    };
    assert.ok(read(3.3)>32 && read(3.3)<35,JSON.stringify([reverse,vertical,read(3.3)]));
    assert.ok(read(4.2)>=34 && read(4.2)<35);
    const near=frames.find(f=>f.timestamp===tAt(2.7))!;
    near.persons.push(person(3,890,870));
    assert.deepEqual(get(),path);
    for (const [i,p] of path.points.entries()) if (i) {
      const q=path.points[i-1];
      assert.ok(Math.hypot(p.x-q.x,p.y-q.y)<=50*(p.t-q.t)+1e-6);
    }
  }
});

test("遮挡里站位同时贴近两端时，旁人借框不能触发一次来回挪动", () => {
  const frames = behindFront();
  for (const f of frames) {
    const p = f.persons.find(q => q.targetDancerId === 1);
    if (!p) continue;
    const x = f.timestamp < 5 ? lerp(670,550,(f.timestamp-2)/2)
      : f.timestamp === 5 ? 550 : f.timestamp <= 7.2 ? 510 : 500;
    Object.assign(p,person(1,x,500));
    addVisibleJoints(f);
  }
  frames[75].persons.push(person(3,820,550));
  assert.deepEqual(behindPath(frames),behindPath(frames,false,false));
});

test("遮挡中本人实框没有断，旁人短借框和低分半身重复框不推迟到位", () => {
  for (const reverse of [false,true]) for (const mode of ["borrow","partial","both"]) {
    const frames = behindFront(reverse);
    const reference = behindPath(frames,reverse);
    const at = (i: number) => frames[reverse ? 100-i : i];
    if (mode !== "partial") at(75).persons.push(person(3,820,550));
    if (mode !== "borrow") {
      const frame = at(62), upper = structuredClone(frame.persons[0]);
      upper.bbox.y2 = upper.bbox.y1 + .6*H;
      upper.confidence = .35;
      for (const q of upper.keypoints) if (q.name?.endsWith("ankle")) q.score = .5;
      frame.detectionCandidates!.push(upper);
      frame.rawDetectionCount = frame.detectionCount = frame.detectionCandidates!.length;
    }
    const prior = structuredClone(frames);
    const path = behindPath(frames,reverse);
    assert.ok(path.points.find(p => p.t === (reverse ? 4.4 : 5.6))!.x < 51,mode);
    assert.deepEqual(path,reference);
    assert.deepEqual(frames,prior);
  }
});

test("多出的真框、疑似竞争者、过滤痕迹和持续噪声都不能替后排作证", () => {
  for (const mode of ["strong","far","ankles","full","missing","duplicate","cut","conflict","persistent"]) {
    const frames = behindFront();
    if (mode === "conflict") frames[75].persons.push(person(3,505,500));
    else for (const f of mode === "persistent" ? frames.slice(56,73) : [frames[62]]) {
      const p = f.persons[0], extra = structuredClone(p);
      extra.bbox.y2 = extra.bbox.y1 + .6*H;
      extra.confidence = mode === "strong" ? .9 : .35;
      for (const q of extra.keypoints) if (q.name?.endsWith("ankle") && mode !== "ankles") q.score = .5;
      if (mode === "far") { extra.bbox.x1 += 300; extra.bbox.x2 += 300; }
      if (mode === "full") extra.bbox.y2 = p.bbox.y2;
      if (mode === "duplicate") f.persons.push(structuredClone(f.persons[1]));
      if (mode === "missing") f.detectionCandidates!.shift();
      f.detectionCandidates!.push(extra);
      f.rawDetectionCount = f.detectionCount = f.detectionCandidates!.length;
      if (mode === "cut") f.rawDetectionCount++;
    }
    assert.deepEqual(behindPath(frames),behindPath(frames,false,false),mode);
  }
});

test("脚踝横向越出框边时只取框内支撑脚的高度，不能用别人的脚替换横坐标", () => {
  const frames = behindFront();
  const f = frames[62], p = f.persons[0];
  p.keypoints[2].x = p.bbox.x2 + 2;
  f.detectionCandidates![0] = structuredClone(p);
  const result = behindPath(frames);
  assert.ok(result.points.find(p => p.t === 5.6)!.x < 51);
  p.keypoints[3].x = p.bbox.x2 + 4;
  f.detectionCandidates![0] = structuredClone(p);
  assert.deepEqual(behindPath(frames),behindPath(frames,false,false));
});

test("后排唯一实框、可信双髋双踝、稳定位置或露出端证据不足时，不借遮挡改时钟", () => {
  for (const mode of ["borrow","guess","extra","ankle","hip","moving","edge"]) {
    const frames = behindFront();
    for (const f of frames.filter(f => f.timestamp >= 5.6 && f.timestamp <= 7.5)) {
      const p = f.persons[0];
      if (mode === "borrow") { f.detectionCandidates!.shift(); continue; }
      if (mode === "extra") { f.detectionCandidates!.push(structuredClone(p)); continue; }
      if (mode === "guess") p.identityConfidence = .8;
      if (mode === "ankle") p.keypoints.pop();
      if (mode === "hip") p.keypoints[0].score = .1;
      if (mode === "edge" && f.timestamp >= 7.3) p.needsReview = true;
      if (mode === "moving" && Math.round(f.timestamp*10)%2) p.keypoints[1].x += 90;
      f.detectionCandidates![0] = structuredClone(p);
    }
    assert.deepEqual(behindPath(frames),behindPath(frames,false,false),mode);
  }
});

/** 两个自动队形中间有较长的停步。2 号被挡后在中间偏右现身，不能一直留在左侧模板位。 */
function partlyPlaced(end: 0 | 1) {
  const spots = (x: number) => [dancer(1, x, 32), dancer(2, x, 56), dancer(3, x, 80)]
    .map(d => ({ ...d, trackId: "dancer-" + d.id }));
  const { run, formations } = scene([
    { id: 1, at: t => ({ x: straight(t).x, y: 32 }) },
    { id: 2, at: t => t > 3.2 && t < 5 ? null : { x: t < 5 ? lerp(20, 60, (t - 2) / 1.6) : lerp(60, 80, (t - 6) / 2), y: 56 } },
    { id: 3, at: t => ({ x: straight(t).x, y: 80 }) },
  ], { a: spots(20), b: spots(80), rawA: spots(20), rawB: spots(80) });
  run.segments.forEach((s, i) => { s.representativeTime = formations[i].videoTime; });
  const source = { ...run, formations, expectedPeople: 3 };
  const shown = formations.map((f, i) => i !== end ? f : { ...f, isManuallyEdited: true,
    dancers: f.dancers.map(d => d.id === 1 ? { ...d, x: d.x + 9 } : d) });
  return { source, shown };
}

test("跟视频时仅挪过一人，未改的实名舞者仍按实测时钟移动，遮挡时保留估位", () => {
  for (const end of [0, 1] as const) {
    const { source, shown } = partlyPlaced(end);
    const before = JSON.stringify([source, shown]);
    const timeline = buildFormationTimeline(shown, source.segments, 10);
    const planned = buildTrajectories(source, shown, null, { ground: null });
    const following = buildTrajectories(source, shown, null, { ground: null, followVideo: true });
    const original = buildTrajectories(source, source.formations, null, { ground: null, followVideo: true });
    const key = transitionKey("A", "B");
    const at = (t: number) => stageAtTime(timeline, t, following).dancers;
    assert.equal(at(5.2)[1].x, 60);
    assert.equal(at(4.5)[1].depthUncertain, true);
    assert.equal(at(4.5).length, 3);
    assert.ok(!at(5.2)[1].depthUncertain);
    for (const id of [2, 3]) assert.deepEqual(following.get(key)!.get(id), original.get(key)!.get(id));
    assert.deepEqual(following.get(key)!.get(1), planned.get(key)!.get(1));
    assert.equal(at(2)[0].x, shown[0].dancers[0].x);
    assert.equal(at(8)[0].x, shown[1].dancers[0].x);
    const reflected = mirrorTrajectories(following, true);
    for (const t of [2, 2.01, 3.5, 4.5, 5.2, 7.99, 8]) {
      const points = at(t);
      const other = stageAtTime(mirrorTimeline(timeline, true), t, reflected).dancers;
      points.forEach((p, i) => assert.ok(Math.abs(p.x + other[i].x - 100) < 1e-6 && p.y === other[i].y));
      assert.deepEqual(points[0], stageAtTime(timeline, t, planned).dancers[0]);
    }
    assert.deepEqual(buildTrajectories(source, shown, null, { ground: null, followVideo: false }), planned);
    assert.equal(JSON.stringify([source, shown]), before);
  }
});

test("手摆的人被挡整段、只能随全组走直线时，不因别人改用实测时钟而提前或推迟", () => {
  for (const end of [0, 1] as const) {
    const { source, shown } = partlyPlaced(end);
    for (const frame of source.frames) frame.persons = frame.persons.filter(p => p.targetDancerId === 2);
    const timeline = buildFormationTimeline(shown, source.segments, 10);
    const build = (followVideo: boolean) => buildTrajectories(source, shown, null, { ground: null, followVideo });
    const original = build(false), following = build(true);
    assert.equal(original.get(transitionKey("A", "B"))!.get(1)!.fallback, "linear");
    for (const t of [2, 3.4, 4.5, 6.2, 8]) {
      assert.deepEqual(stageAtTime(timeline, t, following).dancers[0], stageAtTime(timeline, t, original).dancers[0]);
    }
  }
});

test("手摆卡改时、增减人、换轨、匿名、跨删除或缺少对应原卡都不恢复实测时钟", () => {
  for (const kind of ["time", "added", "removed", "track", "anonymous", "deleted", "missing", "different", "raw", "short"]) {
    const { source, shown } = partlyPlaced(0);
    const a = shown[0];
    if (kind === "time") { a.startTime = 0; a.endTime = 2.5; }
    if (kind === "added") a.dancers.push({ ...dancer(4, 40, 50), trackId: "dancer-4" });
    if (kind === "removed") a.dancers = a.dancers.slice(1);
    if (kind === "track") a.dancers[0] = { ...a.dancers[0], trackId: "different" };
    if (kind === "anonymous") a.dancers[0] = { ...a.dancers[0], unidentified: true };
    if (kind === "different") source.formations[0] = { ...source.formations[0], videoTime: 1.1 };
    // 同名同时间的另一轮识别也可能有相同的模板坐标。实测来源对不上，不能只按模板认回。
    if (kind === "raw") a.rawDancers = a.rawDancers!.map(d => ({ ...d, x: d.x + 2 }));
    if (kind === "missing") source.formations = [];
    if (kind === "short") source.segments[0].endTime = 5;
    const input = kind === "deleted" ? { ...source, identity: {
      removedSpans: [{ start: 3, end: 4 }] } as AutoFormationAnalysisRun["identity"] } : source;
    const build = (followVideo: boolean) => buildTrajectories(input, shown, null, { ground: null, followVideo });
    assert.deepEqual(build(true), build(false), kind);
  }
});

test("短时被挡后恢复原位，单个异常脚点不能被曲线放大成一次横移或进退", () => {
  for (const axis of ["x", "y"] as const) for (const sign of [-1, 1]) for (const reverse of [true, false]) {
    const sample = (distance: number, followVideo: boolean) => {
      const frames = framesOf([{ id: 1, at(time) {
        const t = Math.round(10 * (reverse ? 4 - time : time));
        if (t > 18 && t < 23) return null;
        const shift = t >= 23 ? distance + (t === 23 ? 2 : 0) : 0;
        return { x: 50, y: 50, [axis]: 50 + sign * shift };
      }}], 4);
      const fixed = { x: 50, y: 50 };
      return measuredTrajectory(frames, 1, 0, 4, .1, (x, y) => ({ x: x / 10, y: y / 10 }),
        frames[0].imageSize, fixed, fixed, 16, followVideo);
    };
    const before = sample(0, false), improved = sample(0, true);
    const peak = (p: TrajectoryPath) => Math.max(...p.points.map(q => Math.abs(q[axis] - 50)));
    assert.ok(peak(before) > 2);
    assert.ok(peak(improved) < 1, String(peak(improved)));
    assert.deepEqual(improved.points.map(p => p.kind), before.points.map(p => p.kind));
    assert.equal(improved.points.filter(p => p.kind === "filled").length, 4);
    // 遮挡后换到了另一站位，不能把新位置当作原地晃动。
    assert.deepEqual(sample(8, true), sample(8, false));
  }
});

/** 站位次序不变，整排从偏左向中间挪，中间短暂回摆，末尾一人再向前。 */
function movingHold(axis: "x" | "y" = "x", mode: "all" | "one" | "return" = "all") {
  const spots = [25, 40, 55, 70, 85].map((x, i) => ({ ...dancer(i + 1, x, 52), trackId: `dancer-${i + 1}` }));
  const frames = framesOf(spots.map(d => ({ id: d.id, at(t: number) {
    const travel = t < 3 ? 0 : t < 4 ? 4 : t < 5 ? 3 : lerp(3, mode === "return" ? 0 : 10, (t - 5) / 2);
    const delta = mode === "one" && d.id !== 2 ? 0 : travel - 10;
    return { x: d.x + (axis === "x" ? delta : 0), y: d.y + (axis === "y" ? delta : 0) + (d.id === 2 && t >= 8.4 ? 8 : 0) };
  }})), 12);
  for (const f of frames) f.detectionCandidates = f.persons;
  const formations = [1, 7.6, 11].map((time, i): Formation => ({ formationId: String(i), name: String(i), videoTime: time,
    isAIGenerated: true, isManuallyEdited: false, dancers: spots.map(d => ({ ...d })) }));
  const segments = formations.map((f, i) => ({ linkedFormationId: f.formationId, representativeTime: f.videoTime,
    startTime: [0, 2, 10][i], endTime: [1.5, 9, 12][i] })) as AutoFormationAnalysisRun["segments"];
  const run = { frames, formations, segments, sampleFps: FPS };
  const get = (cards = formations, followVideo = true, flip = false) => {
    const paths = mirrorTrajectories(buildTrajectories(run, cards, null, { ground: null, followVideo }), flip);
    const timeline = mirrorTimeline(buildFormationTimeline(cards, segments, 12), flip);
    return (t: number) => stageAtTime(timeline, t, paths).dancers;
  };
  return { run, get, spots };
}

test("局部编辑接到移动的长卡时取接缝处的站位，不能跳到代表帧",()=>{
  const {source,plane}=roundTripScene();
  const {run}=movingHold();
  run.frames.forEach(addVisibleJoints);
  const clip={...run,expectedPeople:5,identity:{...source.identity,
    clicks:[{pts:0,points:run.frames[0].persons.map(p=>({dancer:p.targetDancerId!,x:p.footPoint.x/1000,y:.5}))}]}};
  const cards=structuredClone(clip.formations);
  cards[2].startTime=10.1;
  cards[2].endTime=12;
  const map=buildTrajectories(clip,cards,null,{followVideo:true,ground:plane});
  const line=buildFormationTimeline(cards,run.segments,12);
  assert.ok(map.motion);
  const at=(t:number)=>videoStage(stageAtTime(line,t,map),null,null,map.motion).moment.dancers;
  assert.ok(Math.abs(at(2)[0].x-at(7.6)[0].x)>4);
  for (const a of at(1.998)) {
    const b=at(2.002).find(d=>d.id===a.id)!;
    assert.ok(Math.hypot(b.x-a.x,b.y-a.y)<.5,JSON.stringify([a.x,a.y,b.x,b.y]));
  }
});

test("跟视频时站定内的整排平移保留回摆和末尾个人前出，双轴、镜像、卡面和进出两端连续", () => {
  for (const axis of ["x", "y"] as const) {
    const { get, run, spots } = movingHold(axis);
    const before = JSON.stringify(run);
    const at = get(), mirror = get(undefined, true, true);
    assert.equal(at(2.2)[0][axis], spots[0][axis] - 10);
    assert.ok(at(3.5)[1][axis] > at(4.5)[1][axis]);
    assert.deepEqual(at(7.6), spots);
    assert.ok(at(8.9)[1].y > at(8.9)[0].y + 6);
    for (const t of [2, 9]) {
      for (const k of [0, 1, 2, 3]) {
        const left = at(t - .002)[k], right = at(t + .002)[k];
        assert.ok(Math.hypot(left.x - right.x, left.y - right.y) < .1);
      }
    }
    for (const t of [1.9, 2.2, 4.75, 8.9, 9.1]) {
      const a = at(t), b = mirror(t);
      a.forEach((d, i) => {
        assert.ok(Math.abs(100 - d.x - b[i].x) < 1e-7);
        assert.equal(d.y, b[i].y);
      });
    }
    assert.equal(JSON.stringify(run), before);
    assert.deepEqual(get(undefined, false)(2.2), spots);
  }
});

/** 进入和离开长卡时都在走，两侧的实际间距比卡面各窄 5 格。 */
function enteringHold(axis: "x" | "y") {
  const { run, get, spots } = movingHold(axis);
  const observed = (d: typeof spots[number], t: number) => {
    const inset = d.id === 1 ? 5 : d.id === 5 ? -5 : 0;
    const delta = lerp(8, -11, (t - 1.5) / 4.5) + lerp(0, 11, (t - 7) / 4) + lerp(0, 8, (t - 13) / 4);
    return { ...d, [axis]: d[axis] + inset + delta };
  };
  run.frames = framesOf(spots.map(d => ({ id: d.id, at: t => observed(d, t) })), 20);
  for (const frame of run.frames) frame.detectionCandidates = frame.persons;
  run.formations.forEach((card, i) => {
    card.videoTime = [1, 11.6, 19][i];
    if (i !== 1) card.dancers = spots.map(d => observed(d, card.videoTime));
    Object.assign(run.segments[i], { representativeTime: card.videoTime, startTime: [0, 6, 18][i], endTime: [1.5, 13, 20][i] });
  });
  return { run, get, spots, observed };
}

// 完整的原位与模板分别存档。入口、代表帧和出口都能看清时，跟拍不应把一排人拉宽再收窄。
function measuredRow() {
  const { run, spots, observed } = enteringHold("x");
  const card = run.formations[1];
  card.shape = "row";
  card.shapeRows = [spots.length];
  card.templateId = "row-" + spots.length;
  card.dancers = spots.map(d => ({ ...d, trackingState: "tracked", identityConfidence: 1 }));
  card.rawDancers = spots.map(d => ({ ...observed(d, card.videoTime), trackingState: "tracked", identityConfidence: 1 }));
  const input = { ...run, expectedPeople: spots.length };
  const paths = (cards = input.formations, followVideo = true) =>
    buildTrajectories(input, cards, null, { followVideo, ground: null });
  return { input, paths, card };
}

test("移动单排在跟拍时按两份实测共同支持的宽度平移，入场、退场、时钟和卡面不变", () => {
  const { input, paths, card } = measuredRow();
  const before = structuredClone(input);
  const map = paths(), original = paths(input.formations.map(d => ({ ...d, shape: undefined })));
  const timeline = buildFormationTimeline(input.formations, input.segments, 20);
  const stage = (t: number, m = map) => stageAtTime(timeline, t, m);
  const width = (d: FormationDancer[]) => Math.max(...d.map(p => p.x)) - Math.min(...d.map(p => p.x));
  assert.equal(width(stage(card.videoTime, original).dancers), 60);
  assert.equal(width(stage(card.videoTime, paths(undefined, false)).dancers), 60);
  assert.ok(Math.abs(width(stage(card.videoTime).dancers) - 50) < 1e-6);
  const mirrored = mirrorTrajectories(map, true), reflected = mirrorTimeline(timeline, true);
  for (const t of [1, 5.7, 6, 6.1, 8, 11.6, 12.7, 13, 13.3, 19]) {
    const a = stage(t), b = stage(t, original), mirror = stageAtTime(reflected, t, mirrored);
    assert.equal(a.phase, b.phase);
    assert.equal(a.progress, b.progress);
    assert.deepEqual(a.moves.map(d => d.id), b.moves.map(d => d.id));
    assert.deepEqual(a.dancers.map(p => [p.id, p.y]), b.dancers.map(p => [p.id, p.y]));
    assert.ok(a.dancers.every((p, i) => Math.abs(p.x + mirror.dancers[i].x - 100) < 1e-6));
    if (t <= 6 || t >= 13) assert.deepEqual(a.dancers, b.dancers);
  }
  assert.deepEqual(input, before);
});

test("移动单排遇到整曲改号或已换回的局部改号，队列宽度保持，仍在换号边界处断开", () => {
  const {input,paths,card} = measuredRow();
  const timeline = buildFormationTimeline(input.formations,input.segments,20);
  const width = () => {
    const stage = stageAtTime(timeline,card.videoTime,paths()).dancers;
    return Math.max(...stage.map(q=>q.x))-Math.min(...stage.map(q=>q.x));
  };
  const identity = unseenDetour(5,1).identity;
  Object.assign(input,{identity});
  const local = {time:8,endTime:10,a:1,b:2};
  const wide = {time:0,a:1,b:2};
  const before = width();
  assert.ok(Math.abs(before-50)<1e-6);
  identity.corrections = [wide];
  assert.equal(width(),60); // 有历史、缺来源的旧稿
  identity.numberingBasis = {labels:0,clicks:0};
  assert.equal(width(),before);
  identity.corrections = [wide,wide];
  assert.equal(width(),before);
  identity.scopedSwaps = [local];
  assert.equal(width(),60);
  identity.scopedSwaps = [local,local];
  assert.equal(width(),before);
  // 本次重认已读入这个号，不能在过渡中把旧线索和新编号当作同一人。
  identity.scopedSwaps = [];
  identity.corrections = [local];
  identity.numberingBasis = {labels:0,clicks:1};
  assert.equal(width(),60);
});

test("横排已按新号排好，仅编号待确认时仍按实测宽度走，保留原提示", () => {
  const { input, paths, card } = measuredRow();
  const timeline = buildFormationTimeline(input.formations,input.segments,20);
  const reason = {kind:"renumbered" as const,dancerIds:[1,2],time:0,updated:true,before:{swaps:0}};
  for (const mode of ["updated","unmoved","prior","other","shape","no-history"]) {
    const cards = structuredClone(input.formations);
    const shown = cards[1];
    shown.needsReview = true;
    shown.reviewReasons = [{...reason,updated:mode==="unmoved"?undefined:true,before:mode==="prior"?undefined:reason.before}];
    if (mode==="other") shown.reviewReasons.push({kind:"occluded",dancerIds:[2]});
    const identity = unseenDetour(5,1).identity;
    identity.corrections = [{time:0,a:1,b:2}];
    identity.numberingBasis = {labels:0,clicks:0};
    Object.assign(input,{identity:mode==="no-history"?undefined:identity});
    card.needsReview = mode==="shape";
    const before = structuredClone(cards);
    const stage = stageAtTime(timeline,card.videoTime,paths(cards)).dancers;
    const width = Math.max(...stage.map(q=>q.x))-Math.min(...stage.map(q=>q.x));
    assert.ok(Math.abs(width-(mode==="updated"?50:60))<1e-6,mode);
    assert.deepEqual(cards,before);
  }
});

test("移动单排不能让超速退回直线的估位复活，改变更早的纵向走位", () => {
  const ids = Array.from({ length: 8 }, (_, i) => i + 1);
  const position = (id: number, t: number) => {
    const z = Math.max(0, Math.min(1, (t-2)/4));
    const x = 50 + (id-4.5)*5;
    const along = t < 5 ? 15 + 3*(5-Math.max(t,2)) : 15*(6-t);
    return { ...dancer(id, t <= 6 ? x + along - 10 : x + lerp(-10,0,(t-7)/4) + lerp(0,8,(t-13)/4),
      50 + (id === 1 ? 4*Math.sin(Math.PI*z) : id === 4 ? 36*(1-z) : id === 2 ? lerp(0,8,t-12) : 0)),
      trackId: "dancer-" + id, trackingState: "tracked" as const, identityConfidence: 1 };
  };
  const frames = framesOf(ids.map(id => ({ id, at: t => position(id,t) })), 20);
  const routeEvidence = [];
  for (const f of frames) {
    f.rawDetectionCount = f.detectionCount = ids.length;
    for (const p of f.persons) {
      const { x, y } = p.footPoint!;
      p.bbox = { x1: x-15, x2: x+15, y1: y-160, y2: y };
      p.keypoints = ["left_hip","right_hip","left_ankle","right_ankle"].map((name, i) =>
        ({ name, x: x+(i%2 ? 10 : -10), y: i < 2 ? y-90 : y, score: .98 }));
    }
    f.detectionCandidates = structuredClone(f.persons);
    if (f.timestamp >= 2.4 && f.timestamp <= 5.6) {
      f.persons.shift();
      routeEvidence.push({ time: f.timestamp, det: 0, dancer: 1 });
    }
  }
  const { run } = enteringHold("x");
  run.frames = frames;
  run.segments[0].endTime = 2;
  for (const c of run.formations) {
    c.rawDancers = ids.map(id => position(id,c.videoTime));
    c.dancers = structuredClone(c.rawDancers);
  }
  run.formations[0].dancers[3].x -= 12;
  const card = run.formations[1];
  Object.assign(card, { shape: "row", shapeRows: [8], templateId: "row-8" });
  for (const p of card.dancers) p.x = 50 + (p.id-4.5)*8;
  const identity = { method:"anchored-offline-colour-v1", detectionSource:"native", detectionFps:10, tracking:"auto",
    colourCues:true, anchorTimes:[1,11.6], usableClicks:[8,8], labelsBySource:{}, consistencyCuts:0, corrections:[],
    routeEvidence, precheck:{ S:null,C:0,U:0,X:0,comparablePairs:0,tier:"fair" } } as AutoFormationAnalysisRun["identity"];
  const paths = (cards: Formation[]) => buildTrajectories({ ...run, expectedPeople: 8, identity }, cards, null,
    { followVideo: true, ground: null });
  const baseline = paths(run.formations.map(c => ({ ...c, shape: undefined })));
  const p = baseline.get(transitionKey("0","1"))!.get(1)!;
  assert.ok(p.estimate);
  assert.ok(p.estimate.points.some((b,i,a) => i > 0 &&
    Math.hypot(b.x-a[i-1].x, b.y-a[i-1].y) > p.estimate!.maxSpeed * (b.t-a[i-1].t)));
  const timeline = buildFormationTimeline(run.formations, run.segments, 20);
  const at = (m: typeof baseline) => stageAtTime(timeline, 4, m).dancers.find(d => d.id === 1)!;
  assert.equal(at(baseline).y, 50);
  assert.equal(at(paths(run.formations)).y, 50);
});

test("移动单排在中途真的展开时不按代表帧收窄", () => {
  const { input, paths, card } = measuredRow();
  // 首尾向外走再回到原位。保留入口、代表帧和出口的原测量。
  for (const f of input.frames) {
    const k = Math.max(0, 1 - Math.abs(f.timestamp - 9));
    for (const p of f.persons) {
      const dx = k * (p.targetDancerId === 1 ? -60 : p.targetDancerId === 5 ? 60 : 0);
      p.footPoint!.x += dx;
      p.bbox!.x1 += dx;
      p.bbox!.x2 += dx;
    }
  }
  const baseline = paths(input.formations.map(d => ({ ...d, shape: undefined })));
  assert.ok(baseline.holds?.has(card.formationId));
  const actual = paths();
  assert.deepEqual(actual.holds, baseline.holds);
  assert.deepEqual(actual, baseline);
});

test("移动单排不以单份窄证据、被改的底稿、断帧或手改卡接入", () => {
  for (const mode of ["wide", "stale", "missing", "manual", "weak", "reorder", "exit", "unknown", "broken", "foot"] as const) {
    const { input, paths, card } = measuredRow();
    const cards = structuredClone(input.formations);
    if (mode === "wide") card.rawDancers = cards[1].rawDancers = structuredClone(card.dancers);
    if (mode === "stale") cards[1].rawDancers![1].x += .5;
    if (mode === "missing") input.frames[59].detectionCandidates = [];
    if (mode === "manual") cards[0].isManuallyEdited = true;
    if (mode === "weak") input.frames[59].persons[0].identityConfidence = .8;
    if (mode === "reorder") card.rawDancers![1].x = cards[1].rawDancers![1].x = 65;
    if (mode === "exit") cards[2].isManuallyEdited = true;
    if (mode === "unknown") card.rawDancers![0].unidentified = cards[1].rawDancers![0].unidentified = true;
    if (mode === "broken") input.frames.splice(60, 1);
    if (mode === "foot") {
      const f = input.frames[59];
      f.detectionCandidates = structuredClone(f.persons);
      f.persons[0].footPoint!.x += 20;
    }
    const baseline = paths(cards.map(d => ({ ...d, shape: undefined })));
    const actual = paths(cards);
    assert.deepEqual(actual, baseline, mode);
    assert.deepEqual(actual.holds, baseline.holds, mode);
  }
});

test("走入移动长卡时先接实测，保留原卡、镜像和另一端走出的位置", () => {
  for (const axis of ["x", "y"] as const) {
    const { run, get, spots, observed } = enteringHold(axis);
    const before = JSON.stringify(run);
    const now = get(), mirrored = get(undefined, true, true);
    for (const t of [6, 13]) {
      assert.deepEqual(now(t), spots.map(d => observed(d, t)));
      for (const i of [0, 4]) assert.ok(Math.abs(now(t - .001)[i][axis] - now(t + .001)[i][axis]) < .1);
    }
    assert.deepEqual(now(11.6), spots);
    assert.deepEqual(get(undefined, false)(6), spots);
    for (const t of [5.9, 6, 6.2, 11.6, 13]) {
      const a = now(t), b = mirrored(t);
      a.forEach((d, i) => {
        assert.ok(Math.abs(100 - d.x - b[i].x) < 1e-6);
        assert.equal(d.y, b[i].y);
      });
    }
    assert.equal(JSON.stringify(run), before);
  }
});

test("手改、删掉的过渡、短接和入口断帧都不挪动原来的长卡接入位置", () => {
  const { run, get, spots } = enteringHold("x");
  const oldStart = spots[0].x - 11;
  const manual = run.formations.map((c, i) => i === 0 ? { ...c, isManuallyEdited: true } : c);
  assert.equal(get(manual)(6)[0].x, oldStart);
  const identity = { removedSpans: [{ start: 2, end: 3 }] } as AutoFormationAnalysisRun["identity"];
  const paths = buildTrajectories({ ...run, identity }, run.formations, null, { followVideo: true, ground: null });
  const line = buildFormationTimeline(run.formations, run.segments, 20, identity?.removedSpans);
  assert.equal(stageAtTime(line, 6, paths).dancers[0].x, oldStart);
  run.segments[0].endTime = 3;
  assert.equal(get()(6)[0].x, oldStart);
  run.segments[0].endTime = 1.5;
  run.frames.splice(59, 1);
  assert.equal(get()(6)[0].x, oldStart);
});

test("长卡入口有匿名、借框或缺失端点时不把估计位置接成实测", () => {
  for (const mode of ["anonymous", "end", "borrowed", "track"] as const) {
    const { run, get, spots } = enteringHold("x");
    if (mode === "anonymous") {
      run.formations[0].dancers[2] = { ...dancer(-3, 63, 52), name: "?", unidentified: true };
    } else if (mode === "track") {
      run.formations[0].dancers[2].trackId = "other";
    } else {
      const frame = run.frames[mode === "end" ? 60 : 59];
      frame.detectionCandidates = frame.persons.slice(1);
    }
    // 缺一个人也不能让其他人挤到他留在卡面上的位置。
    const at = get()(6);
    for (const i of [0, 4]) assert.equal(at[i].x, spots[i].x - 11, mode);
  }
});

test("移动中的整排直接走入下一段时，真实起步不被两端重复缓动拖迟", () => {
  const { run, get, spots } = movingHold();
  const frames = framesOf(spots.map(d => ({ id: d.id, at(t: number) {
    const shift = lerp(-11, 0, (t - 3) / 4);
    const home = d.id === 2 ? 43 : d.id === 3 ? 50 : d.x;
    const leave = d.id === 2 ? lerp(0, 20, (t - 8.8) / 1) : 0;
    return { x: home + shift + leave, y: d.y + (d.id === 2 && t >= 8 ? 10 : 0) };
  }})), 16);
  frames.forEach(f => { f.detectionCandidates = f.persons; });
  run.frames = frames;
  Object.assign(run.segments[2], { startTime: 14, endTime: 16, representativeTime: 15 });
  run.formations[2] = { ...run.formations[2], videoTime: 15, dancers: spots.map(d =>
    d.id === 2 ? { ...d, x: 63, y: 62 } : d.id === 3 ? { ...d, x: 50 } : d) };
  const now = get(), mirror = get(undefined, true, true);
  assert.deepEqual(now(7.6), spots);
  const side = (t: number) => now(t)[1].x - now(t)[2].x;
  assert.ok(side(8.9) < 0);
  assert.ok(side(9.2) > 0, String(side(9.2)));
  assert.ok(mirror(9.2)[1].x < mirror(9.2)[2].x);
  assert.ok(now(9.2)[1].x - now(9)[1].x > 3);
  for (const t of [9, 14]) assert.ok(Math.abs(now(t-.001)[1].x - now(t+.001)[1].x) < .1);
  const hand = get(run.formations.map((f,i) => i === 2 ? { ...f, isManuallyEdited: true } : f));
  assert.ok(hand(9)[1].x < 45);
  assert.deepEqual(get(undefined, false)(8.9), spots);
  const identity = { removedSpans: [{ start: 10, end: 12 }] } as AutoFormationAnalysisRun["identity"];
  const paths = buildTrajectories({ ...run, identity }, run.formations, null, { followVideo: true, ground: null });
  const line = buildFormationTimeline(run.formations, run.segments, 16, identity?.removedSpans);
  assert.equal(line[2].afterDeleted, true);
  assert.deepEqual(stageAtTime(line, 9, paths).dancers, hand(9));
});

for (const axis of ["x", "y"] as const) {
  test(`整排移动接续时，一人在边缘短暂失跟后折返，${axis} 轴和镜像都不越出舞台`, () => {
    const { run, get, spots } = movingHold(axis);
    const edge = spots.map(d => d.id === 5 ? { ...d, [axis]: 96 } : d);
    run.formations[1].dancers = edge;
    run.formations[2] = { ...run.formations[2], videoTime: 15, dancers: edge.map(d => d.id === 5 ? { ...d, [axis]: 84 } : d) };
    Object.assign(run.segments[2], { startTime: 14, endTime: 16, representativeTime: 15 });
    run.frames = framesOf(edge.map(d => ({ id: d.id, at(t: number) {
      let value = d[axis] + lerp(-11, 0, (t - 3) / 3.5);
      if (d.id === 5 && t >= 8.6) {
        if (t <= 9) return null;
        value = t < 9.5 ? lerp(90, 99.8, (t - 9.1) / .4) : lerp(99.8, 84, (t - 10) / 2.5);
      }
      return { x: d.x, y: d.y, [axis]: value };
    }})), 16);
    for (const f of run.frames) {
      for (const p of f.persons) p.bbox.x2 = Math.min(1000, p.bbox.x2);
      f.detectionCandidates = f.persons;
    }
    const now = get(), mirrored = get(undefined, true, true);
    assert.equal(now(2.2)[4][axis], 85);
    assert.deepEqual(now(7.6), edge);
    assert.equal(now(9)[4].depthUncertain, true);
    assert.equal(now(14)[4][axis], 84);
    for (let frame = 85; frame <= 105; frame++) {
      const a = now(frame / FPS)[4], b = mirrored(frame / FPS)[4];
      assert.ok(Math.abs(a.x + b.x - 100) < 1e-6);
      assert.equal(a.y, b.y);
      assert.ok([a[axis], b[axis]].every(n => n >= 0 && n <= 100), `${axis} @ ${frame / FPS}: ${a[axis]}, ${b[axis]}`);
    }
  });
}

test("站定内短暂遮挡不投票但仍占总人数，漏帧不冒充实测", () => {
  const { get, run, spots } = movingHold();
  const tail = run.frames.filter(f => f.timestamp > 8.1 && f.timestamp <= 9);
  for (const f of tail) f.detectionCandidates = f.persons.slice(1);
  const at = get();
  assert.equal(at(2.2)[2].x, spots[2].x - 10);
  assert.equal(at(8.9)[0].depthUncertain, true);
  assert.ok(!at(8.9)[2].depthUncertain);
  for (const f of tail) f.detectionCandidates = f.persons.slice(2);
  assert.deepEqual(get()(2.2), spots);
});

test("站定跟随用本帧核实过的候选脚点，旧档人员脚点错位不能凭空拖动整排或盖掉真移动", () => {
  for (const mode of ["one", "all"] as const) {
    const { get, run } = movingHold("x", mode);
    const original = get();
    for (const f of run.frames) {
      if (f.timestamp < 2 || f.timestamp > 9) continue;
      // 原始框仍在，只有关联后的人员记录保留了错误的脚点。
      f.persons = f.persons.map((p, i) => ({
        ...p, footPoint: { x: mode === "all" && i === 0 ? NaN : p.footPoint.x + lerp(-110, 0, (f.timestamp - 3) / 3), y: p.footPoint.y },
      }));
    }
    const replay = get();
    for (const t of [2.2, 3.8, 5.5, 7.6, 8.9]) assert.deepEqual(replay(t), original(t), mode);
  }
});

test("站定跟随仍排除被前景遮住的实框，短洞恰好一秒时不受小数舍入影响", () => {
  for (const [first, count] of [[33, 10], [34, 10], [34, 11]]) {
    const { run, get, spots } = movingHold();
    for (const f of run.frames.slice(first, first + count)) {
      const p = f.persons[0];
      f.persons = [...f.persons, { ...p, trackId: "foreground", targetDancerId: 9,
        bbox: { ...p.bbox, y1: p.bbox.y1 + 10, y2: p.bbox.y2 + 10 } }];
    }
    const at = get();
    if (count === 11) assert.deepEqual(at(2.2), spots);
    else {
      assert.equal(at(2.2)[0].x, spots[0].x - 10);
      assert.equal(at(3.8)[0].depthUncertain, true);
    }
  }
});

test("站定边界四舍五入不丢明确列出的端点采样，原片真缺帧则保留原卡", () => {
  const { run, get, spots } = movingHold();
  const span = run.segments[1];
  span.sourceFrameTimestamps = run.frames.filter(f => f.timestamp >= 2 && f.timestamp <= 9).map(f => f.timestamp);
  const before = get()(2.2);
  span.startTime += .01;
  span.endTime -= .01;
  assert.equal(before[0].x,spots[0].x-10);
  assert.deepEqual(get()(2.2),before);
  run.frames.splice(20,1);
  assert.deepEqual(get()(2.2),spots);
});

test("站定两端或中间缺整张采样帧时都保留原卡，三毫秒抖动不改变判断", () => {
  for (const jitter of [0, .003]) {
    for (const index of [20, 45, 90]) {
      const { run, get, spots } = movingHold();
      run.frames[index - 1].timestamp += jitter;
      run.frames[index + 1].timestamp -= jitter;
      run.frames.splice(index, 1);
      assert.deepEqual(get()(2.2), spots, `${index} ±${jitter}`);
    }
  }
  const { run, get, spots } = movingHold();
  run.frames[20].timestamp += .003;
  run.frames[90].timestamp -= .003;
  assert.equal(get()(2.2)[0].x, spots[0].x - 10);
});

test("站定内单人动、往返、失跟、改时、改位和删段都不拖动整队", () => {
  for (const mode of ["one", "return"] as const) {
    const { get, spots } = movingHold("x", mode);
    assert.deepEqual(get()(3.5), spots);
  }
  const { run, get, spots } = movingHold();
  const edited = (patch: Partial<Formation>) => run.formations.map((f, i) => i !== 1 ? f : { ...f, ...patch });
  for (const change of [{ isManuallyEdited: true }, { startTime: 2.1 }, { endTime: 8.8 }, { videoTime: 7.3 },
    { dancers: spots.map(d => ({ ...d, x: d.x + 1 })) }]) {
    const cards = edited(change);
    assert.deepEqual(get(cards)(3.5), cards[1].dancers);
  }
  assert.deepEqual(get(run.formations.slice(1))(3.5), spots);
  run.frames.filter(f => f.timestamp >= 3 && f.timestamp <= 7).forEach(f => f.persons[0].trackingState = "lost");
  assert.deepEqual(get()(3.5), spots);
});


// 两张卡中间有人没认出来。检测框仍在，不能一开始换位就让他站到下张卡的终点。
function anonymousScene(reverse = false) {
  const named = (id: number, x: number) => ({ ...dancer(id, x, 50), trackId: "dancer-" + id });
  const ends = [[named(1, 20), named(2, 30)], [named(1, 50), { ...dancer(-9, 85, 50), name: "?", unidentified: true }]];
  if (reverse) ends.reverse();
  const { frames, formations, run } = scene([{ id: 1, at: () => ({ x: 21, y: 50 }) },
    { id: 2, at: t => ({ x: 40 + t, y: 50 }) }], { a: ends[0], b: ends[1] });
  for (const f of frames) {
    f.detectionCandidates = [...f.persons];
    f.detectionCount = f.rawDetectionCount = 2;
  }
  run.segments.forEach((s, i) => { s.representativeTime = formations[i].videoTime; });
  const source = { ...run, formations, expectedPeople: 2 };
  const sample = (t: number, shown = formations, followVideo = true, flip = false) => {
    const timeline = mirrorTimeline(buildFormationTimeline(shown, run.segments, 10), flip);
    const paths = mirrorTrajectories(buildTrajectories(source, shown, null, { ground: null, followVideo }), flip);
    return stageAtTime(timeline, t, paths);
  };
  return { frames, formations, source, sample };
}

test("缺号卡最后一人得到待核建议，原本看得到的同伴仍按当帧走位，空帧不补人", () => {
  for (const reverse of [false, true]) {
    const { sample, source, frames, formations } = anonymousScene(reverse);
    const i = reverse ? 0 : 1, card = formations[i], segment = source.segments[i];
    const prior = sample(5);
    assert.ok(prior.observed);
    const reason = [{ kind: "identity" as const, dancerIds: [2] }];
    Object.assign(card, { needsReview: true, reviewReasons: reason });
    card.dancers[1] = { ...dancer(2, 85, 50), trackId: "dancer-2", identityConfidence: .6 };
    Object.assign(segment, { needsReview: true, reviewReasons: reason, positionFrameTimestamps: [card.videoTime] });
    const read = sample(5);
    assert.ok(read.observed);
    assert.deepEqual(read.dancers[0], prior.dancers[0]);
    assert.deepEqual(read.dancers.map(p => [p.id,p.x]), [[1,21],[2,45]]);
    assert.deepEqual(sample(5, formations, true, true).dancers.map(p => p.x), [79,55]);
    assert.deepEqual(sample(card.videoTime).dancers, card.dancers);
    const empty = frames[50];
    empty.persons = [];
    empty.detectionCandidates = [];
    empty.rawDetectionCount = empty.detectionCount = 0;
    assert.equal(sample(5).observed?.missing, 2);
    assert.deepEqual(sample(5).dancers, []);
    assert.ok(!sample(5,formations,false).observed);
    for (const change of [{ isManuallyEdited:true }, { needsReview:false }, { startTime: 1 },
      { dancers:card.dancers.map(p => ({ ...p,identityConfidence:1 })) }]) {
      const shown = formations.map((f,j) => i === j ? { ...f,...change } : f);
      assert.ok(!sample(5,shown).observed);
    }
    segment.positionFrameTimestamps = [card.videoTime - .1,card.videoTime];
    assert.ok(!sample(5).observed);
  }
});

test("同步看有问号的过渡：切入、切出都取当帧，保留可用的单侧实名，不沿用终点", () => {
  for (const reverse of [false, true]) {
    const { sample, frames, formations } = anonymousScene(reverse);
    const original = JSON.stringify(formations);
    const shown = sample(5);
    assert.deepEqual(shown.dancers.map(p => [p.id, p.x]), [[1, 21], [2, 45]]);
    assert.equal(shown.phase, sample(5, formations, true, true).phase);
    assert.equal(sample(5, formations, true, true).dancers[1].x, 55);
    assert(!shown.moves.some(m => m.id === 2));
    // 按照两踝中点、较低的脚换算，和实测走位一致。保留弱框，不假定他就是 2。
    const box = frames[50].detectionCandidates![1];
    frames[50].detectionCandidates![1] = { ...box, confidence: .52, keypoints: [
      { name: "left_ankle", x: 430, y: 485, score: .96 }, { name: "right_ankle", x: 450, y: 490, score: .9 }] };
    const weak = sample(5).dancers[1];
    assert.deepEqual([weak.name, weak.x, weak.y, weak.depthUncertain, weak.unidentified], ["?", 44, 49, true, true]);
    assert(weak.id < 0 && !weak.trackId);
    frames[51].persons.pop();
    assert.notEqual(sample(5.1).dancers[1].id, weak.id, "问号不能因为同一帧内排序号相同就在两个人之间滑动");
    assert.equal(sample(5.2).dancers[1].unidentified, true, "刚交叉后单侧只有一个强实名也不接");
    assert.equal(JSON.stringify(formations), original);
    assert.deepEqual(sample(2).dancers, formations[0].dancers);
    assert.deepEqual(sample(8).dancers, formations[1].dancers);
  }
});

test("同步看有问号的过渡：当帧缺框和视频采样缺口不能补上下一卡的人", () => {
  const { frames, sample } = anonymousScene();
  frames[50].detectionCandidates!.pop();
  frames[50].detectionCount = frames[50].rawDetectionCount = 1;
  assert.deepEqual(sample(5).dancers.map(p => p.id), [1]);
  frames.splice(50, 1);
  assert.deepEqual(sample(5).dancers, []);
});

test("同步看有问号的过渡：不足两个采样间隔也按当帧显示，站定边界归卡", () => {
  const { sample, source, formations } = anonymousScene();
  source.segments[0].endTime = 4.92;
  source.segments[1].startTime = 5.08;
  assert.deepEqual(sample(4.92).dancers, formations[0].dancers);
  assert.deepEqual(sample(5.08).dancers, formations[1].dancers);
  assert.equal(sample(5).dancers[1].x, 45);
  assert.equal(sample(5).observed?.missing, 0);
});

test("同步看有问号的过渡：多出的镜像残边、重复框不补人，刚合框时不猜单侧编号", () => {
  const { frames, sample } = anonymousScene();
  const edge = { ...person(9, 7, 400), bbox: { x1: 0, x2: 18, y1: 200, y2: 400 }, confidence: .95 };
  const box = frames[50].detectionCandidates![1];
  frames[50].detectionCandidates = [edge, box, box];
  frames[50].rawDetectionCount = frames[50].detectionCount = 3;
  const duplicate = sample(5);
  assert.equal(duplicate.dancers.length, 1);
  assert.equal(duplicate.dancers[0].unidentified, true);
  assert.equal(duplicate.observed?.missing, 1);
  frames[50].detectionCandidates = [box];
  frames[50].rawDetectionCount = frames[50].detectionCount = 1;
  frames[49].detectionCandidates!.push(person(9, 451, 500));
  assert.equal(sample(5).dancers[0].unidentified, true, "上帧有两个几乎重合的候选");
  for (const f of frames) {
    f.detectionCandidates = [];
    f.rawDetectionCount = f.detectionCount = 0;
  }
  assert.equal(sample(5).observed?.missing, 2, "明确检测为零不能显示两个目标点");
});

test("同步看有问号的过渡：直线、手改、改时间、跨删除、识别来源不符或没有原框，沿用编排", () => {
  const { frames, formations, source, sample } = anonymousScene();
  const end = (shown = formations, follow = true) => sample(5, shown, follow).dancers[1];
  assert.equal(end(formations, false).x, 85);
  const edit = (change: Partial<Formation>) => [{ ...formations[0], ...change }, formations[1]];
  assert.equal(end(edit({ isManuallyEdited: true })).x, 85);
  assert.equal(end(edit({ startTime: .2, endTime: 2.1 })).x, 85);
  assert.equal(end(edit({ dancers: formations[0].dancers.map(d => ({ ...d, x: d.x + 1 })) })).x, 85);
  source.formations = [formations[0], { ...formations[0], formationId: "deleted" }, formations[1]];
  assert.equal(end().x, 85);
  source.formations = formations;
  for (const f of frames) delete f.detectionCandidates;
  assert.equal(end().x, 85);
});

test("开场实测只显示确认的原框，0 秒借位标疑问，不改首卡和镜像时间", () => {
  const frames = framesOf([{ id: 1, at: () => ({ x: 21, y: 60 }) },
    { id: 2, at: t => t >= .6 ? { x: 66, y: 40 } : null }], 3);
  for (const f of frames) {
    f.detectionCandidates = [...f.persons];
    f.rawDetectionCount = f.detectionCount = f.persons.length;
  }
  frames[0].detectionCandidates = [];
  frames[0].rawDetectionCount = frames[0].detectionCount = 0;
  frames[5].persons.push(frames[6].persons[1]); // 只有借框，不能提前出现。
  const a: Formation = { formationId: "A", name: "A", videoTime: 1.5, isAIGenerated: true, isManuallyEdited: false,
    dancers: [1, 2].map(id => ({ ...dancer(id, id * 40, 50), trackId: "dancer-" + id })) };
  const segments = [{ linkedFormationId: "A", startTime: 1, endTime: 2, representativeTime: 1.5 }] as AutoFormationAnalysisRun["segments"];
  const input = { frames, segments, formations: [a], sampleFps: FPS };
  const edited = { ...a, isManuallyEdited: true, dancers: a.dancers.map(d => ({ ...d, x: d.x - 5 })) };
  const before = structuredClone(edited);
  const timeline = buildFormationTimeline([edited], segments);
  const paths = buildTrajectories(input, [edited], null, { followVideo: true, ground: null });
  const at = (t: number) => stageAtTime(timeline, t, paths);
  assert.deepEqual(at(.5).dancers.map(d => d.id), [1]);
  assert.equal(at(.5).phase, "before");
  assert.equal(at(.5).block, null);
  assert.equal(at(.5).moves.length, 0);
  assert.equal(nextStepFor(timeline, at(.5), .5, 2, paths, true), null);
  assert.equal(at(0).dancers[0].depthUncertain, true);
  assert.equal(at(.1).dancers[0].x, 21);
  assert.equal(stageAtTime(mirrorTimeline(timeline, true), .1, mirrorTrajectories(paths, true)).dancers[0].x, 79);
  assert.deepEqual(at(.6).dancers.map(d => d.id), [1, 2]);
  assert.deepEqual(at(1).dancers, before.dancers);
  assert.deepEqual(edited, before);
  assert.deepEqual(stageAtTime(timeline, .1).dancers, before.dancers);
  const noOpening = (source: typeof input & Partial<Pick<AutoFormationAnalysisRun, "identity">>, followVideo = true) => {
    const map = buildTrajectories(source, [edited], null, { followVideo, ground: null });
    assert.deepEqual(stageAtTime(timeline, .1, map).dancers, before.dancers);
  };
  noOpening(input, false);
  noOpening({ ...input, frames: frames.map(f => ({ ...f, detectionCandidates: undefined })) });
  noOpening({ ...input, identity: { removedSpans: [{ start: .2, end: .4 }] } as AutoFormationAnalysisRun["identity"] });
  const missing = { ...input, frames: frames.filter(f => f.timestamp < .3 || f.timestamp > .7) };
  const gap = buildTrajectories(missing, [edited], null, { followVideo: true, ground: null });
  assert.equal(stageAtTime(timeline, .5, gap).dancers.length, 0);
  const conflict = { ...input, frames: [{ ...frames[0], persons: [person(1, 170, 610)] }, ...frames.slice(1)] };
  const unmatched = buildTrajectories(conflict, [edited], null, { followVideo: true, ground: null });
  assert.equal(stageAtTime(timeline, 0, unmatched).dancers.length, 0);
  const lost = { ...input, frames: [{ ...frames[0], persons: [{ ...frames[0].persons[0], trackingState: "lost" as const }] }, ...frames.slice(1)] };
  const invisible = buildTrajectories(lost, [edited], null, { followVideo: true, ground: null });
  assert.equal(stageAtTime(timeline, 0, invisible).dancers.length, 0);
  const blank = { ...input, frames: frames.map(f => f.timestamp >= 1 ? f :
    { ...f, persons: [], detectionCandidates: [], rawDetectionCount: 0, detectionCount: 0 }) };
  const silent = buildTrajectories(blank, [edited], null, { followVideo: true, ground: null });
  assert.equal(stageAtTime(timeline, 0, silent).opening, "unknown");
  assert.deepEqual(stageAtTime(timeline, .8, silent).dancers, []);
  assert.deepEqual(stageAtTime(timeline, 1, silent).dancers, before.dancers);
  const extra = { ...person(2, 460, 420), trackId: "dancer-1" };
  const confused = { ...input, frames: frames.map(f => f.timestamp === .2 ? { ...f, persons: [...f.persons, extra] } : f) };
  const duplicate = buildTrajectories(confused, [edited], null, { followVideo: true, ground: null });
  assert.deepEqual(stageAtTime(timeline, .2, duplicate).dancers, []);
  noOpening({ ...input, frames: [{ ...frames[0], timestamp: .5 }, ...frames.slice(1)] });
  for (const protectedCard of [
    { ...edited, isAIGenerated: false }, { ...edited, startTime: .4, endTime: 2 },
    { ...edited, isManuallyEdited: false },
    { ...edited, dancers: edited.dancers.slice(1) }, { ...edited, videoTime: 1.6 },
    { ...edited, dancers: edited.dancers.map(d => ({ ...d, trackId: "dancer-" + (3 - d.id) })) },
  ]) {
    const preserved = buildTrajectories(input, [protectedCard], null, { followVideo: true, ground: null });
    assert.deepEqual(stageAtTime(buildFormationTimeline([protectedCard], segments), .1, preserved).dancers, protectedCard.dancers);
  }
});

test("开场只给实名之间接连看清的无主实框画问号，原编号、镜像和首卡不变", () => {
  const frames = framesOf([{ id: 1, at: () => ({ x: 20, y: 60 }) }, { id: 4, at: () => ({ x: 80, y: 55 }) }], 2);
  const box = (x: number) => ({ ...person(2, x, 450), confidence: .8, keypoints: [
    { name: "left_ankle", x: x - 10, y: 450, score: .8 }, { name: "right_ankle", x: x + 10, y: 448, score: .8 },
  ] });
  for (const [i, frame] of frames.entries()) {
    frame.persons[0].confidence = .55; // 已有实名不受问号的分数门槛影响。
    const extra = i === 2 ? [box(420), box(590)] : i === 3 ? [box(580), box(430)] : [];
    frame.detectionCandidates = [...frame.persons, ...extra];
    frame.rawDetectionCount = frame.detectionCount = frame.detectionCandidates.length;
  }
  const a: Formation = { formationId: "A", name: "A", videoTime: 1.5, isAIGenerated: true, isManuallyEdited: false,
    dancers: [1, 2, 3, 4].map(id => ({ ...dancer(id, id * 20, 50), trackId: "dancer-" + id })) };
  const edited = { ...a, isManuallyEdited: true, dancers: a.dancers.map(d => ({ ...d, y: 48 })) };
  const segments = [{ linkedFormationId: "A", startTime: 1, endTime: 2, representativeTime: 1.5 }] as AutoFormationAnalysisRun["segments"];
  const timeline = buildFormationTimeline([edited], segments);
  const paths = (list = frames, expectedPeople = 4) => buildTrajectories({
    frames: list, segments, formations: [a], sampleFps: FPS, expectedPeople,
  }, [edited], null, { followVideo: true, ground: null });
  const before = structuredClone(frames);
  const first = stageAtTime(timeline, .2, paths()), next = stageAtTime(timeline, .3, paths());
  const anonymous = first.dancers.filter(d => d.unidentified);
  assert.deepEqual(anonymous.map(d => [d.x, d.y]), [[42, 45], [59, 45]]);
  assert.ok(anonymous.every(d => d.id < 0 && d.name === "?" && !d.trackId && d.depthUncertain && d.identityConfidence === 0));
  assert.equal(new Set([...anonymous, ...next.dancers.filter(d => d.unidentified)].map(d => d.id)).size, 4);
  assert.deepEqual(first.dancers.filter(d => !d.unidentified), stageAtTime(timeline, .2, paths(frames, 5)).dancers);
  assert.deepEqual(first.dancers.slice(0, 2).map(d => d.id), [1, 4]);
  assert.deepEqual(first.moves, []);
  const mirror = stageAtTime(mirrorTimeline(timeline, true), .2, mirrorTrajectories(paths(), true));
  assert.deepEqual(mirror.dancers.map(d => d.x), [80, 20, 58, 41]);
  assert.deepEqual(stageAtTime(timeline, 1, paths()).dancers, edited.dancers);
  assert.deepEqual(frames, before);

  const reject = (pair: (i: number) => ReturnType<typeof box>[]) => {
    const list = frames.map((f, i) => {
      if (i !== 2 && i !== 3) return f;
      const detectionCandidates = [...f.persons, ...pair(i)];
      return { ...f, detectionCandidates, rawDetectionCount: detectionCandidates.length, detectionCount: detectionCandidates.length };
    });
    const map = paths(list);
    for (const t of [.2, .3]) assert.deepEqual(stageAtTime(timeline, t, map).dancers.map(d => d.id), [1, 4]);
  };
  reject(i => [box(100 + i), box(900 + i)]); // 队外镜像
  reject(i => [box(420 + i), box(425 + i)]); // 同一人两框
  reject(i => i === 2 ? [box(420)] : []); // 孤帧
  reject(() => [box(420)]); // 完全重复的观测不能证明连续
  reject(i => [{ ...box(420 + i), confidence: .799 }]);
  reject(i => [{ ...box(420 + i), keypoints: box(420 + i).keypoints.slice(0, 1) }]);
  reject(i => [box(420 + i), box(520 + i), box(620 + i)]); // 检测数超过名单
});

test("靠近标定边界时短遮挡的补点不能越出舞台，实测和另一轴保持不变", () => {
  const frames = framesOf([{ id:1, at:t => Math.abs(t-5)<.25 ? null :
    { x:50+(t-5)*6.5, y:40+Math.max(0,Math.abs(t-5)-.25)*6 } }]);
  const before = structuredClone(frames);
  for (const axis of ["x","y"] as const) for (const edge of [0,100]) {
    const other = axis==="x" ? "y" : "x";
    function project(x:number,y:number) {
      const d=(y-400)/10;
      const pos=edge===0 ? d : 100-d;
      return axis==="y" ? { x:x/10,y:pos } : { x:pos,y:x/10 };
    }
    const a=project(305,565), b=project(695,565);
    const path=dancerTrajectory(frames,1,2,8,.1,project,frames[0].imageSize,a,b,a,b,16,undefined,true);
    assert.equal(path.videoClock,true);
    assert.deepEqual(path.start,a);
    assert.deepEqual(path.end,b);
    const mid=path.points.find(p=>p.t===5)!;
    assert.equal(mid.kind,"filled");
    assert.equal(mid[axis],edge);
    assert.ok(Math.abs(mid[other]-50)<1e-6);
    for (const p of path.points) {
      assert.ok(p[axis]>=0 && p[axis]<=100);
      if (p.t===4 || p.t===6) {
        assert.equal(p.kind,"seen");
        assert.ok(Math.abs(Math.abs(p[axis]-edge)-4.5)<1e-6);
      }
    }
  }
  assert.deepEqual(frames,before);
});

test("a projection jump cannot discard the stable beginning of a video track attached to the first hold", () => {
  const frames = framesOf([{ id: 1, at: t => ({ x: 55 + Math.min(9, Math.max(0, (t - 2) * 9)), y: t < 4.5 ? 50 : 48 }) }]);
  // 画面只有 20 像素的脚高差。标定放大后，两个连续观察段之间留一个短的可疑区。
  const from = { x: 55, y: 60 }, to = { x: 64, y: 44 };
  const path = dancerTrajectory(frames, 1, 2, 8, .1, (x, y) => ({ x: x / 10, y: y >= 490 ? 60 : 44 }),
    frames[0].imageSize, from, to, from, to, 16, undefined, true);
  const before = samplePath(path, 3.8);
  assert.ok(before.x > 63 && before.y > 59, JSON.stringify(before));
  assert.equal(path.points.find(p => p.t === 3.8)?.kind, "seen");
  assert.ok(path.points.some(p => p.kind === "suspect" && Math.abs(p.t - 4.5) < .5));
});

// 5.8 秒漏一帧，支撑脚由左换右。身体中心只移 20 像素，两踝仍各在原位。
// 舞台脚点却跳了 14 格，后面两秒真的绕出去再回来，不能整段接成直线。
function supportSwitch(reverse = false) {
  const a = [dancer(1, 30, 50)], b = [dancer(1, 44, 50)];
  const { run, formations } = scene([], reverse ? { a: b, b: a } : { a, b });
  const at = (time: number) => run.frames[Math.round((reverse ? 10 - time : time) * FPS)];
  for (let k = 0; k <= 100; k++) {
    if (k === 58 || k === 74) continue;
    const after = k > 58;
    const x = 300 + Math.max(0, Math.min(k - 60, 74 - k)) * 25;
    const p = person(1, x + (after ? 140 : 0), 500);
    p.bbox = { x1: x - 30, x2: x + 150 + (after ? 40 : 0), y1: 300, y2: 500 };
    p.keypoints = [
      { name: "left_ankle", score: .9, x, y: after ? 460 : 500 },
      { name: "right_ankle", score: .9, x: x + 140, y: after ? 500 : 460 },
    ];
    at(k / FPS).persons = [p];
  }
  const paths = (followVideo = true) => buildTrajectories(run, formations, null, { ground: null, followVideo });
  const path = () => paths().get(transitionKey("A", "B"))!.get(1)!;
  return { at, path, paths, formations, run };
}

for (const reverse of [false, true]) {
  test(`跟视频看：换支撑脚后仍按视频绕行，接缝可疑，短遮挡只标补点（${reverse ? "反向" : "正向"}）`, () => {
    const { path, paths, formations, run } = supportSwitch(reverse);
    const p = path();
    const time = (t: number) => reverse ? 10 - t : t;
    const kind = (t: number) => p.points.find(q => Math.abs(q.t - time(t)) < 1e-6)?.kind;
    const timeline = buildFormationTimeline(formations, run.segments);
    const at = stageAtTime(timeline, time(6.7), paths()).dancers[0];
    assert.ok(at.x > 55, JSON.stringify(at));
    assert.equal(kind(6.7), "seen");
    assert.equal(kind(7.4), "filled");
    for (const t of [5.7, 5.8, 5.9]) assert.equal(kind(t), "suspect");
    assert.ok(stageAtTime(timeline, time(5.8), paths()).dancers[0].depthUncertain);
    assert.ok(maxStep(p) <= 4.01);
    const mirrored = stageAtTime(mirrorTimeline(timeline, true), time(6.7), mirrorTrajectories(paths(), true));
    assert.ok(Math.abs(at.x + mirrored.dancers[0].x - 100) < .01);
    formations[0].isManuallyEdited = true;
    assert.deepEqual(paths(), paths(false));
  });
}

test("跟视频看：前后投影跳变后的一次短遮挡不应抹掉余下两秒的横移", () => {
  const { run, formations, path } = supportSwitch();
  formations[1].dancers[0] = dancer(1, 30, 64);
  for (const frame of run.frames) {
    const p = frame.persons[0];
    if (!p) continue;
    const x = p.keypoints[0].x, y = frame.timestamp < 5.8 ? 500 : 640;
    frame.persons = [{ ...person(1, x, y), bbox: { x1: x - 40, x2: x + 40, y1: y - 300, y2: y } }];
  }
  const p = path();
  assert.ok(samplePath(p, 6.7).x > 42);
  assert.equal(p.points.find(q => q.t === 7.4)?.kind, "filled");
});

test("跟视频看：同号不等于同人，横跳时画面有竞争者、整个人跳走、漏号太久或没有站定依据都不接", () => {
  for (const reason of ["competing", "duplicate", "jump", "no-ankles", "both-ankles", "missing", "weak", "unanchored", "weak-end", "wrong-end"]) {
    const { at, path } = supportSwitch();
    if (reason === "competing") at(5.9).persons.push(person(2, 360, 500));
    if (reason === "duplicate") at(6.9).persons.push(person(1, 800, 500));
    if (reason === "jump") at(5.9).persons[0].bbox = { x1: 400, x2: 480, y1: 300, y2: 500 };
    if (reason === "no-ankles") at(5.9).persons[0].keypoints = [];
    if (reason === "both-ankles") at(5.9).persons[0].keypoints = [
      { name: "left_ankle", score: .9, x: 440, y: 500 }, { name: "right_ankle", score: .9, x: 550, y: 465 },
    ];
    if (reason === "missing") for (let k = 72; k <= 76; k++) at(k / FPS).persons = [];
    if (reason === "weak") at(6.3).persons[0].identityConfidence = .6;
    if (reason === "unanchored") for (let k = 81; k <= 100; k++) at(k / FPS).persons = [];
    if (reason === "weak-end") for (let k = 81; k <= 100; k++) at(k / FPS).persons[0].identityConfidence = .6;
    if (reason === "wrong-end") for (let k = 81; k <= 100; k++) at(k / FPS).persons = [person(1, 700, 500)];
    const p = path();
    assert.equal(p.points.find(q => q.t === 6.7)?.kind, "suspect", reason);
    assert.ok(samplePath(p, 6.7).x < 50, reason);
  }
});

test("when one person disappears during a measured transition, the fallback position is marked as an estimate", () => {
  const { run, formations } = scene([
    { id: 1, at: straight }, { id: 2, at: t => t > 2 && t < 8 ? null : ({ x: 50, y: 85 }) },
  ], { a: [dancer(1,20,50), dancer(2,40,85)], b: [dancer(1,80,50), dancer(2,60,85)] });
  const timeline = buildFormationTimeline(formations, run.segments);
  const paths = buildTrajectories(run, formations, null, { ground: null, followVideo: true });
  const at = stageAtTime(timeline, 5, paths);
  assert.equal(at.dancers[1].depthUncertain, true);
  assert.equal(Boolean(at.dancers[0].depthUncertain), false);
  assert.equal(stageAtTime(timeline, 5).dancers[1].depthUncertain, undefined);
});

test("video time keeps individual departure and does not send a stationary dancer to a different measured centre and back", () => {
  const { run, formations } = scene([
    { id: 1, at: t => ({ x: lerp(20, 60, (t - 5) / 2), y: 50 }) },
    { id: 2, at: () => ({ x: 80, y: 50 }) },
  ], { a: [dancer(1,20,50), dancer(2,90,50)], b: [dancer(1,60,50), dancer(2,90,50)] });
  const timeline = buildFormationTimeline(formations, run.segments);
  const paths = buildTrajectories(run, formations, null, { ground: null, followVideo: true });
  const at = (t: number) => stageAtTime(timeline, t, paths);
  const hint = nextStepFor(timeline, at(1), 1, 1, paths, true);
  assert.ok(hint?.kind === "move" && Math.abs(hint.at - 5) <= 0.2, `wrong departure: ${hint?.kind === "move" && hint.at}`);
  assert.equal(nextStepFor(timeline, at(1), 1, 2, paths, true)?.kind, "stay");
  for (const t of [3,4.5,5.5,7]) assert.equal(at(t).dancers[1].x, 90);
});

test("video time preserves a sustained front row excursion between identical cards even below the walking speed gate", () => {
  const front = (t: number) => ({ x: 38, y: 40 + Math.min(12, Math.max(0, Math.min(t - 2, 8 - t) * 6)) });
  const row = [dancer(1, 38, 40), dancer(2, 62, 46)];
  const { run, formations } = scene([{ id: 1, at: front }, { id: 2, at: () => ({ x: 62, y: 46 }) }], { a: row, b: row });
  const timeline = buildFormationTimeline(formations, run.segments);
  const options = { ground: null, followVideo: true };
  const paths = buildTrajectories(run, formations, null, options);
  const at = (t: number) => stageAtTime(timeline, t, paths).dancers[0];
  for (const t of [4.5, 5, 5.5]) {
    assert.ok(Math.abs(at(t).y - 52) < 0.5, `front dancer at ${t} s actually drawn at ${at(t).y}`);
  }
  assert.equal(at(2).y, 40);
  assert.equal(at(8).y, 40);
  const mirror = stageAtTime(mirrorTimeline(timeline, true), 5, mirrorTrajectories(paths, true)).dancers[0];
  assert.ok(Math.abs(mirror.x - 62) < 0.01 && Math.abs(mirror.y - 52) < 0.5);
  const manual = formations.map(f => ({ ...f, isManuallyEdited: true }));
  assert.deepEqual(buildTrajectories(run, manual, null, options), buildTrajectories(run, manual, null, { ground: null }));
});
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

test("跟视频看：整段只剩推算时也提示位置不确定，主动直线、删卡和手改不受影响", () => {
  const { run, formations } = scene([{ id: 1, at: (t) => t > 2 && t < 8 ? null : straight(t) }],
    { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] });
  const timeline = buildFormationTimeline(formations, run.segments);
  const options = { ground: null, followVideo: true };
  const paths = buildTrajectories(run, formations, null, options);
  const mid = stageAtTime(timeline, 7, paths).dancers[0];
  assert.ok(mid.x > 20 && mid.x < 80);
  assert.equal(mid.depthUncertain, true);
  assert.ok(!stageAtTime(timeline, 8, paths).dancers[0].depthUncertain);
  assert.ok(!stageAtTime(timeline, 7).dancers[0].depthUncertain);
  assert.ok(!stageAtTime([timeline[0], { ...timeline[1], afterDeleted: true }], 7, paths).dancers[0].depthUncertain);
  const manual = formations.map(f => ({ ...f, isManuallyEdited: true }));
  assert.ok(!stageAtTime(timeline, 7, buildTrajectories(run, manual, null, options)).dancers[0].depthUncertain);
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

test("时间线：有轨迹时两个队形之间没有空档，换位时人按轨迹走；没有轨迹时和原来完全一样", () => {
  const arc = (t: number) => {
    const k = Math.max(0, Math.min(1, (t - 2) / 6));
    return { x: 20 + 60 * k, y: 50 + 25 * Math.sin(Math.PI * k) };
  };
  const { formations, run, trajectories } = scene([{ id: 1, at: arc }], { a: [dancer(1, 20, 50)], b: [dancer(1, 80, 50)] });
  const timeline = buildFormationTimeline(formations, run.segments);
  const plain = timelineSegments(timeline, 10);
  assert.deepEqual(plain.map((s) => s.kind), ["hold", "gap", "move", "hold"]);
  // 只在真正走动的那几秒里换位，其余是原地（见 formationTimelineActive.test.ts）。
  assert.equal(phaseTotals(timeline, 10, trajectories).gap, 0);
  const moment = stageAtTime(timeline, 5, trajectories);
  assert.equal(moment.phase, "move");
  const { x, y } = moment.dancers[0];
  assert.ok(x > 40 && x < 60 && y > 65, `half way, round the arc: ${x}, ${y}`);
  const drawn = moment.moves[0].path!;
  assert.ok(drawn.length > 10, "moves carry the path to draw");
  assert.ok(Math.min(...drawn.map((p) => Math.hypot(p.x - x, p.y - y))) < 2, "and he is on it");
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
