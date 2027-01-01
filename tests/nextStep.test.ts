import assert from "node:assert/strict";
import test from "node:test";

import { buildFormationTimeline, stageAtTime } from "../src/cv/formationTimeline";
import { nextStepFor, routesFrom } from "../src/cv/nextStep";
import { mirrorTimeline } from "../src/cv/mirrorView";
import { mirrorTrajectories, transitionKey, type TrajectoryMap, type TrajectoryPath, type TrajectoryPoint } from "../src/cv/realTrajectories";
import { nextStepText } from "../src/text/nextStepText";
import type { Formation } from "../src/types/formation";
import { formatTenths, formatTimeRange } from "../src/utils/formatTime";

/** 盲审第七轮 1.3：只看一个人跟着练，站定的几秒里不知道下一步去哪、几点走。 */
type Spot = [id: number, x: number, y: number];
const formation = (id: string, startTime: number, endTime: number, spots: Spot[], unknown = 0): Formation => ({
  formationId: id, name: `队形 ${id}`, videoTime: startTime, startTime, endTime, isAIGenerated: true, isManuallyEdited: true,
  dancers: [
    ...spots.map(([dancer, x, y]) => ({ id: dancer, name: String(dancer), x, y })),
    ...Array.from({ length: unknown }, (_, index) => ({ id: 90 + index, name: "?", x: 50, y: 50, unidentified: true })),
  ],
});
// 1 号每次都走；2 号先不动、第二次才走；3 号一直不动；4 号第一次换位下场；5 号第二次换位上场。
const timeline = buildFormationTimeline([
  formation("a", 0, 5, [[1, 20, 50], [2, 40, 50], [3, 60, 50], [4, 80, 50]]),
  formation("b", 7, 12, [[1, 20, 80], [2, 41, 50], [3, 60, 50]]),
  formation("c", 14, 19, [[1, 70, 80], [2, 40, 20], [3, 60, 50], [5, 90, 90]]),
], undefined);
const at = (time: number, id: number, trajectories?: TrajectoryMap) =>
  nextStepFor(timeline, stageAtTime(timeline, time, trajectories), time, id, trajectories);
const said = (time: number, id: number) => { const step = at(time, id); return step && nextStepText(step, `${id} 号`); };

test("while standing still: where this dancer goes next and when, the very move that is drawn once it starts", () => {
  const step = at(2, 1);
  assert.equal(step?.kind, "move");
  assert.ok(step?.kind === "move");
  assert.equal(step.at, 5);
  assert.deepEqual(step.move, stageAtTime(timeline, 6).moves.find((move) => move.id === 1));
  assert.equal(said(2, 1), "0:05.0 走");
  assert.equal(at(6, 1), null, "already walking: the path itself is drawn");
  assert.equal(said(8, 1), "0:12.0 走");
});

test("a dancer who stays put next time is told so, with the time of the move after that, also while the others walk", () => {
  assert.equal(said(2, 2), "先不动，0:12.0 走", "a shift of one unit is not a move");
  assert.equal(said(6, 2), "先不动，0:12.0 走");
  assert.equal(said(8, 2), "0:12.0 走");
  assert.equal(said(2, 3), "后面都不动了");
});

test("leaving, entering and the last formation", () => {
  assert.equal(said(2, 4), "0:05.0 下场");
  assert.equal(said(8, 4), null, "gone");
  assert.equal(said(8, 5), "5 号 0:12.0 上场");
  assert.equal(said(2, 5), null, "not before the formation just ahead of it");
  assert.equal(said(15, 1), "最后一个队形");
  assert.equal(said(25, 1), null, "after the end there is nothing to announce");
});

test("with someone not recognised in the next formation, a missing number is not called an exit", () => {
  const unsure = buildFormationTimeline([formation("a", 0, 5, [[1, 20, 50], [2, 40, 50]]), formation("b", 7, 12, [[1, 20, 80]], 1)], undefined);
  assert.equal(nextStepFor(unsure, stageAtTime(unsure, 2), 2, 2), null);
});

test("失跟补位不能当作上下场目标或预告，也不说所有人都没动", () => {
  const a = formation("a", 0, 5, [[1, 20, 50]]);
  const b = formation("b", 7, 12, [[1, 20, 50], [2, 50, 50]]);
  b.dancers[1].trackingState = "lost";
  const c = formation("c", 14, 19, [[1, 20, 50]]);
  const list = buildFormationTimeline([a, b, c], undefined);
  for (const [id, time] of [["a", 2], ["b", 8]] as const) {
    assert.equal(nextStepFor(list, stageAtTime(list, time), time, 2), null);
    assert.deepEqual(routesFrom(list, id), { formationId: id, moves: [] });
  }
  const prior = formation("prior", 0, 5, [[1, 20, 50], [2, 50, 50]]);
  const continued = buildFormationTimeline([prior, b, c], undefined);
  assert.equal(nextStepFor(continued, stageAtTime(continued, 2), 2, 2), null);
});

test("two formations back to back: he jumps there on the stage, so it is still announced", () => {
  const touching = buildFormationTimeline([formation("a", 0, 5, [[1, 20, 50]]), formation("b", 5, 9, [[1, 80, 50]])], undefined);
  const step = nextStepFor(touching, stageAtTime(touching, 2), 2, 1);
  assert.ok(step?.kind === "move");
  assert.deepEqual([step.at, step.move.to], [touching[0].end, { x: 80, y: 50 }]);
});

test("with real paths each dancer is given the moment he himself starts, and keeps it until then", () => {
  const point = (t: number, x: number, y: number): TrajectoryPoint => ({ t, x, y, kind: "seen" });
  const walk = (points: TrajectoryPoint[]): TrajectoryPath => ({ points, activePoints: points, start: points[0], end: points[points.length - 1],
    moves: [{ start: points[0].t, end: points[points.length - 1].t }], leaveAt: points[0].t, arriveAt: points[points.length - 1].t });
  // 2 号在 5.2 秒先走，1 号到 5.9 秒才走。
  const own = buildFormationTimeline([formation("a", 0, 5, [[1, 20, 50], [2, 40, 50]]), formation("b", 8, 12, [[1, 20, 80], [2, 40, 20]])], undefined);
  const trajectories: TrajectoryMap = new Map([[transitionKey("a", "b"), new Map([
    [1, walk([point(5.9, 20, 50), point(6.5, 20, 65), point(7.4, 20, 80)])],
    [2, walk([point(5.2, 40, 50), point(6, 40, 35), point(7, 40, 20)])],
  ])]]);
  const ask = (time: number, id: number) => nextStepFor(own, stageAtTime(own, time, trajectories), time, id, trajectories);
  const first = ask(2, 1);
  assert.ok(first?.kind === "move");
  assert.equal(first.at, 5.9);
  assert.equal(first.move.path?.length, 3);
  const second = ask(2, 2);
  assert.ok(second?.kind === "move" && second.at === 5.2);
  assert.equal(stageAtTime(own, 5.5, trajectories).phase, "move");
  const waiting = ask(5.5, 1);
  assert.ok(waiting?.kind === "move" && waiting.at === 5.9, "others are walking, he is not yet");
  assert.equal(ask(6, 1), null);
});

// 盲审第十轮 3.4：六个人前后差几百毫秒起步，牌子上全写着「0:12 走」，照着教会一起出发。
test("people who start a few tenths apart are given different times; someone whose own start was not seen gets only 'about'", () => {
  const point = (t: number, x: number, y: number): TrajectoryPoint => ({ t, x, y, kind: "seen" });
  const walk = (points: TrajectoryPoint[]): TrajectoryPath => ({ points, activePoints: points, start: points[0], end: points[points.length - 1],
    moves: [{ start: points[0].t, end: points[points.length - 1].t }], leaveAt: points[0].t, arriveAt: points[points.length - 1].t });
  const spots: Spot[] = [[1, 20, 50], [2, 40, 50], [3, 60, 50], [4, 80, 50]];
  const there: Spot[] = [[1, 20, 80], [2, 40, 20], [3, 60, 80], [5, 90, 90]];
  const recognised = (id: string, start: number, end: number, list: Spot[]): Formation => ({ ...formation(id, start, end, list), startTime: undefined, endTime: undefined, isManuallyEdited: false });
  // 识别出来的两个队形：1 号 5.2 秒起步，2 号 5.4 秒；3 号没量到走动；4 号下场，5 号上场。
  const own = buildFormationTimeline([recognised("a", 0, 5, spots), recognised("b", 8, 12, there)],
    [{ linkedFormationId: "a", startTime: 0, endTime: 5 }, { linkedFormationId: "b", startTime: 8, endTime: 12 }]);
  const trajectories: TrajectoryMap = new Map([[transitionKey("a", "b"), new Map([
    [1, walk([point(5.2, 20, 50), point(6.5, 20, 65), point(7.4, 20, 80)])],
    [2, walk([point(5.4, 40, 50), point(6, 40, 35), point(7, 40, 20)])],
  ])]]);
  const says = (id: number) => { const step = nextStepFor(own, stageAtTime(own, 2, trajectories), 2, id, trajectories); return step && nextStepText(step, `${id} 号`); };
  assert.deepEqual([1, 2, 3, 4, 5].map(says), ["0:05.2 走", "0:05.4 走", "约 0:05 走", "约 0:05 下场", "5 号 约 0:05 上场"]);
  // 按直线走位看（没有量到的走位）时大家就是一起动身，写的就是舞台上动身的那一刻，不说「约」。
  const plain = nextStepFor(own, stageAtTime(own, 2), 2, 3);
  assert.ok(plain && !/约/.test(nextStepText(plain, "3 号")), plain ? nextStepText(plain, "3 号") : "nothing");
});

// 第十轮复查 2.1：视频作品打开「直线走位」，六个人又全写「0:12.2 走」，会当成各人真的起步的时刻。
test("in a piece recognised from a video, a start nobody measured is 'about', also when moves are shown as straight lines", () => {
  const recognised = (id: string, start: number, end: number, list: Spot[]): Formation => ({ ...formation(id, start, end, list), startTime: undefined, endTime: undefined, isManuallyEdited: false });
  const hold = (id: string, startTime: number, endTime: number) => ({ linkedFormationId: id, startTime, endTime });
  const here: Spot[] = [[1, 20, 50], [2, 40, 50], [4, 80, 50]], there: Spot[] = [[1, 20, 80], [2, 40, 50], [5, 90, 90]], after: Spot[] = [[1, 20, 80], [2, 40, 20], [5, 90, 90]];
  const says = (blocks: ReturnType<typeof buildFormationTimeline>, time: number, fromVideo: boolean) => [1, 2, 4, 5].map((id) => {
    const step = nextStepFor(blocks, stageAtTime(blocks, time), time, id, undefined, fromVideo);
    return step && nextStepText(step, `${id} 号`);
  });
  const holds = [hold("a", 0, 5.2), hold("b", 8, 12.4), hold("c", 15, 19)];
  const seen = buildFormationTimeline([recognised("a", 0, 5, here), recognised("b", 8, 12, there), recognised("c", 15, 19, after)], holds);
  assert.deepEqual(says(seen, 2, true), ["约 0:05 走", "先不动，约 0:12 走", "约 0:05 下场", "5 号 约 0:05 上场"]);
  assert.deepEqual(says(seen, 2, false), ["0:05.2 走", "先不动，0:12.4 走", "0:05.2 下场", "5 号 0:05.2 上场"], "arranged by hand: everybody really does set off together");
  // 上一个队形的结束是人定的：那一刻就是大家走的时刻，照写。改过识别出来的队形、自己加的队形都一样。
  const ended = buildFormationTimeline([formation("a", 0, 4.3, here), recognised("b", 8, 12, there)], holds);
  assert.deepEqual(says(ended, 2, true), ["0:04.3 走", "后面都不动了", "0:04.3 下场", "5 号 0:04.3 上场"]);
  const added = buildFormationTimeline([formation("mine", 0, 4.3, here), recognised("b", 8, 12, there)], holds);
  assert.equal(says(added, 2, true)[0], "0:04.3 走");
});

test("造型中的个人起步沿用原动作，已在走的人不会被提示等到卡尾再走", () => {
  const auto=(id:string,t:number,x:number):Formation=>({
    formationId:id,name:id,videoTime:t,dancers:[{id:1,name:"1",x,y:50}],isAIGenerated:true,isManuallyEdited:false,
  });
  const a=auto("A",1,10),b=auto("B",3.1,35),c=auto("C",7,75);
  const spans=[{linkedFormationId:"A",startTime:0,endTime:2},{linkedFormationId:"B",startTime:3,endTime:3.3},
    {linkedFormationId:"C",startTime:6,endTime:8}];
  const line=buildFormationTimeline([a,b,c],spans);
  const path=(t:number,u:number,start:number,end:number):TrajectoryPath=>{
    const points:TrajectoryPoint[]=[t,(t+u)/2,u].map(v=>({x:v*10,y:50,kind:"seen",t:v}));
    return {points,start:points[0],end:points[2],activePoints:points,continuous:true,videoClock:true,
      moves:[{start,end}],leaveAt:start,arriveAt:end,poseInterval:{start:2,end:6,moves:[{start:3.1,end:4.5}]}};
  };
  const map:TrajectoryMap=new Map([[transitionKey("B","C"),new Map([[1,path(3.3,6,3.3,4.5)]])]]);
  map.holds=new Map([["B",new Map([[1,path(3,3.3,3.1,3.3)]])]]);
  map.motion={edits:new Map(),camera:{width:1000,focal:800,centreDepth:40},mirrored:false,
    steps:()=>[],show:(_line,_t,old)=>old,
    leg:(_id,start,end)=>[start,(start+end)/2,end].map(t=>({t,x:t*10,y:50,estimated:false}))};
  const ask=(t:number,l=line)=>nextStepFor(l,stageAtTime(l,t,map),t,1,map,true);
  const step=ask(3.02);
  assert.ok(step?.kind==="move");
  assert.equal(step.at,3.1);
  assert.equal(step.move.path?.[0].t,3.1);
  assert.equal(step.move.path?.[step.move.path.length-1].t,4.5);
  assert.equal(ask(3.1),null);
  assert.equal(ask(3.2),null);
  assert.equal(ask(3.3),null);
  assert.equal(ask(3.4),null);
  const fixed=buildFormationTimeline([a,{...b,startTime:2.7,endTime:3.5,isManuallyEdited:true},c],spans);
  const changed=ask(3.02,fixed);
  if (changed?.kind==="move") assert.notEqual(changed.at,3.1);
});

test("造型插在起步前，个人和完整预告保留同一落点、时刻和镜像",()=>{
  const forms=[1,3.1,7].map((videoTime,i)=>({
    formationId:String(i),name:String(i),videoTime,isAIGenerated:true,isManuallyEdited:false,
    dancers:[{id:1,name:"1",x:i===2 ? 70 : 10,y:50}],
  }));
  const spans=[[0,2],[3,3.3],[6,8]].map(([startTime,endTime],i)=>({linkedFormationId:String(i),startTime,endTime}));
  const line=buildFormationTimeline(forms,spans);
  for (const when of [3.2,3.3,4]) {
    const sample=(t:number)=>({t,x:10+60*Math.max(0,Math.min(1,(t-when)/(5-when))),y:50,estimated:false});
    const leg=(_id:number,a:number,b:number)=>[...new Set([a,when,5,b].filter(t=>t>=a && t<=b))].sort((x,y)=>x-y).map(sample);
    const path=(a:number,b:number):TrajectoryPath=>{
      const points=leg(1,a,b).map(p=>({...p,kind:"seen" as const}));
      const leaveAt=Math.max(a,when);
      return {points,activePoints:points,start:points[0],end:points[points.length-1],continuous:true,videoClock:true,
        ...(leaveAt<b ? {leaveAt,arriveAt:Math.min(b,5),moves:[{start:leaveAt,end:Math.min(b,5)}]} : {}),
        poseInterval:{start:2,end:6,moves:[{start:when,end:5}]}};
    };
    const map:TrajectoryMap=new Map([
      [transitionKey("0","1"),new Map([[1,path(2,3)]])],[transitionKey("1","2"),new Map([[1,path(3.3,6)]])],
    ]);
    map.holds=new Map([["1",new Map([[1,path(3,3.3)]])]]);
    map.motion={edits:new Map(),camera:{width:1000,focal:800,centreDepth:40},mirrored:false,
      steps:()=>[],show:(_line,_t,old)=>old,leg};
    for (const mirror of [false,true]) {
      const l=mirrorTimeline(line,mirror),m=mirrorTrajectories(map,mirror);
      const ask=(t:number)=>nextStepFor(l,stageAtTime(l,t,m),t,1,m,true);
      const target=mirror ? 30 : 70;
      for (const t of [1,3.1]) {
        const s=ask(t);
        assert.ok(s?.kind==="move",JSON.stringify(s));
        assert.equal(s.at,when);
        assert.equal(s.guess,false);
        assert.equal(s.move.to.x,target);
        assert.equal(s.move.path?.[s.move.path.length-1]?.t,6);
        assert.deepEqual(routesFrom(l,t===1?"0":"1",m)?.moves,[s.move]);
      }
      assert.equal(ask(when),null);
    }
    const manual=buildFormationTimeline([forms[0],{...forms[1],startTime:2.8,endTime:3.4,isManuallyEdited:true},forms[2]],spans);
    const s=nextStepFor(manual,stageAtTime(manual,1,map),1,1,map,true);
    assert.notEqual(s?.kind,"move");
    // 在中途姿势之前刚走完，不能据这一段没有量到下一步就预告整段不动。
    for (const p of [map.holds.get("1")!.get(1)!,map.get(transitionKey("1","2"))!.get(1)!]) {
      p.poseInterval!.moves=[{start:2.1,end:2.9}];
      delete p.moves; delete p.leaveAt; delete p.arriveAt;
      for (const q of p.points) q.x=10;
    }
    assert.equal(nextStepFor(line,stageAtTime(line,3.1,map),3.1,1,map,true),null);
  }
});

test("同一刻的造型标到实际落点，不把它显示成同秒起止的站定段", () => {
  assert.equal(formatTimeRange(92.35,92.35),"1:32.35");
  assert.equal(formatTimeRange(92,92),"1:32");
  assert.equal(formatTimeRange(92.1,92.5),"1:32.1–1:32.5");
  assert.equal(formatTimeRange(92.1,95.6),"1:32–1:35");
});

test("the time is written to a tenth, also on the whole second, and rounds over the minute", () => {
  assert.deepEqual([12.4, 12.55, 5, 59.96, 0].map(formatTenths), ["0:12.4", "0:12.6", "0:05.0", "1:00.0", "0:00.0"]);
});

test("a walk shorter than a second is announced at the moment he really starts on the stage", () => {
  const point = (t: number, x: number): TrajectoryPoint => ({ t, x, y: 50, kind: "seen" });
  const points = [point(7.6, 20), point(7.8, 40)];
  // 只看到 0.2 秒的走动，舞台上放慢到 1 秒走完，又不能晚于 8 秒到位：7 秒就得动身。
  const short = buildFormationTimeline([formation("a", 0, 5, [[1, 20, 50]]), formation("b", 8, 12, [[1, 40, 50]])], undefined);
  const trajectories: TrajectoryMap = new Map([[transitionKey("a", "b"), new Map([[1, { points, activePoints: points, start: points[0], end: points[1],
    moves: [{ start: 7.6, end: 7.8 }], leaveAt: 7.6, arriveAt: 7.8 } as TrajectoryPath]])]]);
  const step = nextStepFor(short, stageAtTime(short, 2, trajectories), 2, 1, trajectories);
  assert.ok(step?.kind === "move");
  assert.ok(Math.abs(step.at - 7) < 1e-9, String(step.at));
  const x = (time: number) => stageAtTime(short, time, trajectories).dancers[0].x;
  assert.equal(x(step.at - 0.01), 20);
  assert.ok(x(step.at + 0.05) > 20);
});

test("先到位后换号时，下一段提示和完整路线都从屏幕选中人的位置出发",()=>{
  const line=buildFormationTimeline([
    formation("a",0,2,[[1,20,50],[2,70,50]]),
    formation("b",10,12,[[1,50,50],[2,40,50]]),
    formation("c",15,17,[[1,50,50],[2,13,50]]),
  ],[]);
  const route=(x:number,y:number):TrajectoryPath=>{
    const points=[{x,y:50,t:2,kind:"seen" as const},{x:y,y:50,t:4,kind:"seen" as const}];
    return {points,start:points[0],end:points[1],activePoints:points,moves:[{start:2,end:4}],
      leaveAt:2,arriveAt:4,videoClock:true};
  };
  const key=transitionKey("a","b"),tracks:TrajectoryMap=new Map([[key,new Map([[1,route(20,40)],[2,route(70,50)]])]]);
  line[0].endMoved=true;
  tracks.labelCuts=new Map([[key,{a:1,b:2,time:6}]]);
  for (const time of [5,5.99,6,6.01,10.5]) {
    const moment=stageAtTime(line,time,tracks),id=time<6?1:2;
    assert.equal(moment.block?.formationId,"b");
    const current=moment.dancers.find(d=>d.id===id)!;
    assert.equal(current.x,40);
    const step=nextStepFor(line,moment,time,id,tracks);
    assert.ok(step?.kind==="move",time+" "+JSON.stringify(step));
    assert.deepEqual([step.move.id,step.move.from.x,step.move.to.x],[id,current.x,13]);
    const travel=routesFrom(line,"b",tracks,time)!.moves;
    assert.deepEqual(travel.map(m=>[m.id,m.from.x,m.to.x]),[[id,current.x,13]]);
    assert.equal(nextStepFor(line,moment,time,3-id,tracks)?.kind,"stay");
  }
});

test("过了检查页换号切点，下一步就按当前画面的号看同一个人的路线",()=>{
  const line=buildFormationTimeline([
    formation("a",0,2,[[1,20,50],[2,70,50]]),
    formation("b",10,12,[[1,50,50],[2,40,50]]),
  ],[]);
  const route=(x:number,y:number,t:number):TrajectoryPath=>{
    const points=[{x,y:50,t,kind:"seen" as const},{x:y,y:50,t:t+2,kind:"seen" as const}];
    return {points,start:points[0],end:points[1],activePoints:points,moves:[{start:t,end:t+2}],leaveAt:t,arriveAt:t+2};
  };
  const key=transitionKey("a","b"),tracks:TrajectoryMap=new Map([[key,new Map([[1,route(20,40,2)],[2,route(70,50,8)]])]]);
  tracks.labelCuts=new Map([[key,{a:1,b:2,time:3}]]);
  const prompt=(t:number,id:number)=>nextStepFor(line,stageAtTime(line,t,tracks),t,id,tracks);
  for (const t of [2.91,3,3.01,5,7]) {
    const late=t<3?2:1;
    const step=prompt(t,late);
    assert.ok(step?.kind==="move",String(t));
    assert.equal(step.move.id,late);
    assert.equal(step.at,8);
    assert.equal(step.move.from.x,70);
    assert.equal(step.move.to.x,50);
    assert.equal(prompt(t,3-late),null);
  }
  assert.equal(stageAtTime(line,9,tracks).dancers.find(p=>p.id===1)?.x,60);
  assert.equal(routesFrom(line,"a",tracks)?.moves.find(m=>m.id===2)?.to.x,50);
});

// 人改过起止以后，量到的走位换算到新的时间里走（盲审第七轮 2.2）。预告的那一刻要跟着换算，不能还报量到的时刻。
test("whatever was done to the times, the announced moment is the one at which he starts to move on the stage", () => {
  const measured = (id: string, time: number, spots: Spot[]): Formation => ({ ...formation(id, time, time, spots), startTime: undefined, endTime: undefined, isManuallyEdited: false });
  const from: Spot[] = [[1, 20, 50], [2, 60, 60], [3, 30, 20]];
  const to: Spot[] = [[1, 80, 50], [2, 70, 60], [3, 40, 20]];
  const holds = [{ linkedFormationId: "a", startTime: 0, endTime: 2 }, { linkedFormationId: "b", startTime: 10, endTime: 12 }];
  // 1 号 4–6 秒走；2 号 7.0–7.3 秒只走了 0.3 秒；3 号挪了位置但没有量到走动。
  const walk = (x0: number, x1: number, y: number, start: number, end: number): TrajectoryPath => {
    const x = (t: number) => x0 + (x1 - x0) * Math.max(0, Math.min(1, (t - start) / (end - start)));
    const sampled = (a: number, b: number): TrajectoryPoint[] => Array.from({ length: Math.round((b - a) * 10) + 1 }, (_, index) => {
      const t = Math.round((a + index / 10) * 1000) / 1000;
      return { t, x: x(t), y, kind: "seen" };
    });
    return { points: sampled(2, 10), activePoints: sampled(start, end), start: { x: x0, y }, end: { x: x1, y }, moves: [{ start, end }], leaveAt: start, arriveAt: end };
  };
  const trajectories: TrajectoryMap = new Map([[transitionKey("a", "b"), new Map([[1, walk(20, 80, 50, 4, 6)], [2, walk(60, 70, 60, 7, 7.3)]])]]);
  const own = (item: Formation, startTime: number, endTime: number): Formation => ({ ...item, startTime, endTime });
  const [a, b] = [measured("a", 1, from), measured("b", 11, to)];
  const cases: Array<[string, Formation[]]> = [
    ["as measured", [a, b]], ["ends earlier", [own(a, 0, 1.2), b]], ["ends later", [own(a, 0, 5), b]], ["the next one starts earlier", [a, own({ ...b, videoTime: 8 }, 6.5, 12)]],
  ];
  for (const [name, formations] of cases) for (const id of [1, 2, 3]) {
    const blocks = buildFormationTimeline(formations, holds);
    const time = blocks[0].start;
    const step = nextStepFor(blocks, stageAtTime(blocks, time, trajectories), time, id, trajectories);
    assert.ok(step?.kind === "move", `${name} ${id}`);
    const spot = (t: number) => stageAtTime(blocks, t, trajectories).dancers.find((dancer) => dancer.id === id)!;
    const home = from.find((item) => item[0] === id)!;
    const label = `${name} ${id} at ${step.at.toFixed(2)}`;
    assert.ok(Math.abs(spot(step.at - 0.02).x - home[1]) < 0.05, `${label}: still there just before, ${spot(step.at - 0.02).x}`);
    assert.ok(Math.abs(spot(step.at + 0.4).x - home[1]) > 0.05, `${label}: on his way just after, ${spot(step.at + 0.4).x}`);
  }
});
