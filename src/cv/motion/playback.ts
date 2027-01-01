import type { Formation, FormationDancer as Dancer } from "../../types/formation";
import { rawRemovedSpans, withoutRemovedSpanRecords } from "../slotOccupancy";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection as Frame, NativePosePerson } from "../../types/nativePose";
import type { GroundPlane } from "../groundPlane";
import { GUESSED_IDENTITY_CONFIDENCE } from "../identityFrames";
import { CALM_WINDOW_SECONDS } from "../holdSegmentation";
import { numberBeforeSwaps } from "../swapRecords";
import { hungarian } from "../formationTemplates";
import type { ObservationRun } from "./observations";
import { alignMeasurements, editRegions, unreachable, type LockedCard } from "./editRegions";
import { reconstruct, type Position, type Settings } from "./reconstruct";

type Run=ObservationRun & Pick<AutoFormationAnalysisRun,"segments"> & Partial<Pick<AutoFormationAnalysisRun,"formations">>;
type Point={x:number;y:number};
type Span={start:number;end:number;formationId:string};
type Fixed=Span & { dancers:Dancer[] };
type Window=Span & { estimated?:boolean; ownRange?:boolean };
export type Motion={
  mirrored:boolean;
  anchors?:Formation[];
  regions?:Pick<NonNullable<ReturnType<typeof editRegions>>,"covers"|"projection">;
  camera:{ width:number; focal:number; centreDepth:number };
  edits:ReadonlyMap<number,NativePosePerson[]>;
  leg:(id:number,from:number,to:number)=>Position[] | undefined;
  /** 只供造型复测，按识别时的原号取样。画线和播放始终用 leg。 */
  poseSamples?:(original:number,from:number,to:number)=>Position[]|undefined;
  /** 手摆前的运动时钟，只量起止，不用于替换坐标。 */
  clockLeg?:(id:number,from:number,to:number)=>Position[] | undefined;
  steps:(id:number,from:number,to:number)=>{start:number;end:number}[];
  show:(timeline:Window[],time:number,old:Dancer[],mirrored:boolean)=>Dancer[];
};
const separation=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y);

function closest(t:number[],time:number) {
  let lo=0,hi=t.length-1;
  while (hi-lo>1) {
    const mid=(lo+hi)>>>1;
    if (t[mid]<time) lo=mid;
    else hi=mid;
  }
  return time-t[lo]<=t[hi]-time ? lo : hi;
}

function sample(path:Position[], time:number) {
  if (time<=path[0].t) return path[0];
  if (time>=path[path.length-1].t) return path[path.length-1];
  let lo=0,hi=path.length-1;
  while (hi-lo>1) {
    const mid=(lo+hi)>>>1;
    if (path[mid].t<=time) lo=mid;
    else hi=mid;
  }
  const a=path[lo],b=path[hi],f=(time-a.t)/(b.t-a.t);
  return { t:time,x:a.x+f*(b.x-a.x),y:a.y+f*(b.y-a.y),estimated:f<.5 ? a.estimated : b.estimated };
}

// 贴近步速上限时，逐边投影可能迟迟收不完。只处理仍超速的区间。
// 一侧自由时从锁点向外收；两侧锁住时用同一比例靠近等速直线。
// 由三角不等式，超量 / (超量 + 直线余量) 足以使该边可达。
function finishLockedPath(path:Position[],budget:number[],speed:number) {
  const trim=(i:number,j:number)=>{
    const d=separation(path[i],path[j]),limit=budget[Math.max(i,j)];
    if (d<=limit+1e-7) return;
    const a=path[i],b=path[j];
    b.x=a.x+(b.x-a.x)*limit/d;
    b.y=a.y+(b.y-a.y)*limit/d;
    b.estimated=true;
  };
  let start=0;
  for (let end=0;end<path.length;end++) {
    if (!path[end].locked && Number.isFinite(budget[end+1])) continue;
    const a=path[start],b=path[end];
    if (!b.locked) {
      for (let j=start;j<end;j++) trim(j,j+1);
    } else if (!a.locked) {
      for (let j=end;j>start;j--) trim(j,j-1);
    } else if (end>start+1) {
      const duration=b.t-a.t,spare=speed-separation(a,b)/duration;
      if (spare < -1e-7) return false;
      let blend=0;
      for (let j=start+1;j<=end;j++) {
        const p=path[j-1],q=path[j],excess=separation(p,q)-budget[j];
        if (excess>1e-7) blend=Math.max(blend,excess/(excess+Math.max(0,spare)*(q.t-p.t)));
      }
      if (blend) for (let j=start+1;j<end;j++) {
        const p=path[j],u=(p.t-a.t)/duration;
        p.x+=blend*(a.x+u*(b.x-a.x)-p.x);
        p.y+=blend*(a.y+u*(b.y-a.y)-p.y);
        p.estimated=true;
      }
    }
    start=Number.isFinite(budget[end+1]) ? end : end+1;
  }
  return path.every((p,i)=>!i || separation(path[i-1],p)<=budget[i]+1e-7);
}

// 把每一段投影到可达范围。人手锁住的点和终点不能动，不能以改用户的卡片换取平滑。
function constrain(path:Position[], speed:number, covers:(from:number,to:number)=>boolean, hand:boolean) {
  const budget=path.map((p,i)=>i && covers(path[i-1].t,p.t) ? (p.t-path[i-1].t)*speed : Infinity);
  for (let pass=0;pass<600;pass++) {
    let maximum=0;
    for (let i=1;i<path.length;i++) {
      const a=path[i-1],b=path[i];
      if (a.locked && b.locked) continue;
      const d=separation(a,b), excess=d-budget[i];
      if (excess<=1e-8) continue;
      const weight=a.locked ? 0 : b.locked ? 1 : .5;
      const dx=excess*(b.x-a.x)/d,dy=excess*(b.y-a.y)/d;
      a.x+=weight*dx;
      a.y+=weight*dy;
      b.x-=(1-weight)*dx;
      b.y-=(1-weight)*dy;
      if (weight>0) a.estimated=true;
      if (weight<1) b.estimated=true;
      maximum=Math.max(excess,maximum);
    }
    if (maximum<1e-7) return true;
  }
  return hand && finishLockedPath(path,budget,speed);
}

// 有问号时必须逐一匹配，不能拿同一条新轨迹顶替两个真实的匿名位置。
function accountsFor(anonymous:Dancer[], extra:Dancer[], radius:number) {
  if (!anonymous.length) return true;
  if (extra.length<anonymous.length) return false;
  const cost=extra.map((_,i)=>extra.map(p=>i>=anonymous.length ? 0 : separation(anonymous[i],p)<=radius ? 0 : 1));
  return hungarian(cost).every((j,i)=>!cost[i][j]);
}

// 原始站位是一个实测时刻。把它与逐帧轨迹的差值平滑摊在同一个取位半窗内，
// 两端斜率为零。遇到另一处锁定就收短，不改变换位时钟或相邻手摆。
function blendSnapshot(path:Position[], at:number, from:Point) {
  const centre=path[at], dx=centre.x-from.x, dy=centre.y-from.y;
  if (!dx && !dy) return;
  for (const dir of [-1,1]) {
    let j=at+dir;
    const distance=(i:number)=>Math.abs(path[i].t-centre.t);
    while (path[j] && !path[j].locked && distance(j)<CALM_WINDOW_SECONDS) j+=dir;
    const width=path[j]?.locked ? Math.min(distance(j),CALM_WINDOW_SECONDS) : CALM_WINDOW_SECONDS;
    for (let k=at+dir;k!==j;k+=dir) {
      const u=distance(k)/width, w=1-u*u*(3-2*u);
      path[k].x+=dx*w;
      path[k].y+=dy*w;
    }
  }
}

export function videoMotion(run:Run, shown:Formation[], ground:GroundPlane, cfg:Settings,
    opening?:{ samples:Array<{ t:number;dancers:Dancer[] }> }, useRaw?:boolean|"alreadyApplied",
    seam?:(formationId:string,time:number,d:Dancer)=>Dancer):Motion|undefined {
  if (!run.formations?.length || !run.segments?.length || ground.source!=="fitted") return;
  const alignment=alignMeasurements(shown,run.formations,run.segments,run.identity);
  if (!alignment) return;
  const {anchors:forms}=alignment;
  const byKey=new Map(run.segments.map(s=>[s.linkedFormationId,s]));
  const spans:Span[]=[], fixed:Fixed[]=[];
  const snapshots=new Map<number,Dancer[]>();
  const confirmed=new Map<number,Set<number>>();
  const cast=new Map<number,Dancer>();
  for (const [i,f] of forms.entries()) {
    const s=byKey.get(f.formationId),original=run.formations[i];
    // 改时间会把代表帧夹到新的区间内，改回原范围后也未必回到原时刻。
    // 采样来源按识别时刻检查，显示时刻另外由 editRegions 核对。
    const own=f.startTime!=null && f.endTime!=null;
    if (!s || !f.isAIGenerated || f.formationId!==original.formationId || (!own && f.videoTime!==original.videoTime) ||
        !(s.startTime<=original.videoTime && s.endTime>=original.videoTime) ||
        (i && s.startTime<spans[i-1].end)) return;
    const span={ start:s.startTime,end:s.endTime,formationId:f.formationId };
    spans.push(span);
    // 确认只覆盖这张卡代表帧上已有的人，不替临时补位或前后帧消除估位提示。
    if (f.confirmed && !f.needsReview && !own && s.holdSource==="pose") {
      confirmed.set(f.videoTime,new Set(f.dancers.filter(d=>!d.unidentified && d.trackingState!=="lost").map(d=>d.id)));
    }
    // 视图用于提示手摆的半格容差不能用于决定能否改动坐标，哪怕只有 0.01 格也要锁住。
    if (f.isManuallyEdited || original.isManuallyEdited) fixed.push({...span,dancers:f.dancers});
    else if (useRaw && f.rawDancers) {
      const raw=useRaw===true ? f.rawDancers : f.dancers;
      // 失跟留下的旧位没有独立观测，不能让人折返去碰它。
      snapshots.set(f.videoTime,raw.filter(d=>d.trackingState!=="lost"));
    }
    for (const d of f.dancers) if (d.id>0 && !d.unidentified && !cast.has(d.id)) cast.set(d.id,d);
  }
  const start=spans[0].start, end=spans[spans.length-1].end;
  // 地面、身高、采样和原始身份按完整视频测一次。删卡约束在放行走位、画面
  // 号码和显示位置之前分别检查，不改存档的删段记录或恢复已删除的队形。
  // D11a（R5b）：删段只经 slotOccupancy 的唯一入口读取，两处存放位置结果相同。
  const source=withoutRemovedSpanRecords(run);
  const result=reconstruct(source,ground,start,end,cfg);
  if (!result) return;
  const { t,tracks:measured,swaps,steps:footwork }=result;
  const physical=(time:number,id:number)=>numberBeforeSwaps(swaps,time,id);
  const conflicts=fixed.length ? unreachable(forms.flatMap<LockedCard>((f,index)=>{
    const card=fixed.find(q=>q.formationId===f.formationId);
    if (card) return [{index,start:card.start,end:card.end,dancers:card.dancers,hand:true}];
    const raw=snapshots.get(f.videoTime);
    if (raw) return [{index,start:f.videoTime,end:f.videoTime,dancers:raw,hand:false}];
    return index===forms.length-1 ? [{index,start:end,end,dancers:f.dancers,hand:false}] : [];
  }),physical,ground.unitsPerBody*cfg.speed) : [];
  const regions=editRegions(spans,alignment,rawRemovedSpans(run) as Array<{start:number;end:number}>,conflicts);
  if (!regions) return;
  const {contains,covers,matches,partial}=regions;
  if (regions.partial) {
    // 接点以外的手改由原编辑路径显示，不让它改变另一段的采样。
    for (const t of snapshots.keys()) if (contains(t)) snapshots.delete(t);
    for (let j=fixed.length-1;j>=0;j--) if (contains(fixed[j].start)) fixed.splice(j,1);
    for (const {index,time} of regions.seams) {
      const f=forms[index];
      const dancers=useRaw===true && !f.isManuallyEdited && f.rawDancers ? f.rawDancers : f.dancers;
      const visible=seam ? dancers.map(d=>seam(f.formationId,time,d)) : dancers;
      const unknown=visible.filter(d=>d.unidentified || d.id<1);
      let lock=visible;
      // 只对唯一缺位、同帧有支持且相邻的轨迹接上这个点。卡上仍是问号，
      // 不生成编号，不更改轨迹的可见区间，也不拿锁点本身为下一帧作证。
      if (unknown.length===1 && visible.length===measured.size && !f.isManuallyEdited) {
        const missing=Array.from({length:measured.size},(_,i)=>i+1)
          .filter(id=>!visible.some(d=>d.id===id && !d.unidentified));
        if (missing.length===1) {
          const id=missing[0],track=measured.get(physical(time,id));
          if (track?.supported[closest(t,time)] && time>=track.first && time<=track.last &&
              separation(sample(track.path,time),unknown[0])<=cfg.near*ground.unitsPerBody) {
            lock=visible.map(d=>d===unknown[0] ? {...d,id,unidentified:undefined} : d);
          }
        }
      }
      fixed.push({start:time,end:time,formationId:f.formationId,dancers:lock});
    }
  }
  // 手摆约束只影响要画的轨迹。邻卡中的走位时钟还要知道加约束之前的同一条轨迹。
  // 两者共用原视频测量和匹配，不重新解算人物，也不修改未加锁的样本。
  function place(fixed:Fixed[],snapshots:Map<number,Dancer[]>,last:Dancer[]) {
    const tracks=new Map([...measured].map(([id,track])=>[id,{...track}]));
    const times=[...new Set([...t.filter(s=>s<end-1e-6),end,...snapshots.keys(),...fixed.flatMap(s=>[s.start,s.end])])].sort((a,b)=>a-b);
    const locks=times.map(time=>{
      const card=fixed.find(s=>time>=s.start-1e-6 && time<=s.end+1e-6);
      const dancers=card?.dancers??snapshots.get(time)??(time===end ? last : []);
      return new Map(dancers.filter(d=>d.id>0 && !d.unidentified).map(d=>[physical(time,d.id),d]));
    });
    let keepOpening=false;
    const speed=ground.unitsPerBody*cfg.speed;
    for (const [id,track] of tracks) {
      const path=times.map((time,i)=>{
        const locked=locks[i].get(id);
        return locked ? { t:time,x:locked.x,y:locked.y,estimated:false,locked:true } : {...sample(track.path,time),t:time};
      });
      if (snapshots.size) for (const [i,p] of path.entries()) {
        if (p.locked && snapshots.has(p.t)) blendSnapshot(path,i,sample(track.path,p.t));
      }
      for (let i=1;i<path.length && times[i]<start;i++) {
        if (!path[i].locked && !path[i-1].locked &&
            separation(path[i-1],path[i])>cfg.jump*ground.unitsPerBody*(times[i]-times[i-1])) keepOpening=true;
      }
      if (!constrain(path,speed,covers,fixed.length>0)) return;
      track.path=path;
    }
    if (keepOpening && opening?.samples.length) {
      const grid=opening.samples.map(s=>s.t);
      for (const [id,track] of tracks) {
        // 开场已交回原有观测。只让它最后一个有效位置约束后续，
        // 否则开场中途的一次丢帧或旧跳号就可能让后半首根本无解。
        let boundary=0;
        for (let j=0;j<track.path.length && track.path[j].t<start;j++) {
          const p=track.path[j], moment=opening.samples[closest(grid,p.t)];
          const old=moment.dancers.find(d=>!d.unidentified && physical(p.t,d.id)===id);
          if (!old || Math.abs(moment.t-p.t)>.55/run.sampleFps) continue;
          Object.assign(p,{x:old.x,y:old.y,locked:true});
          boundary=j;
        }
        if (!constrain(track.path.slice(boundary),speed,covers,fixed.length>0)) return;
      }
    }
    return {tracks,keepOpening};
  }
  const placed=place(fixed,snapshots,forms[forms.length-1].dancers);
  if (!placed) return;
  const {tracks,keepOpening}=placed;
  function show(timeline:Window[],time:number,old:Dancer[],mirrored:boolean) {
    if (!old.length || !Number.isFinite(time) || time<t[0] || time>t[t.length-1] || time>=end ||
        (keepOpening && time<start) || fixed.some(s=>time>=s.start && time<=s.end) ||
        contains(time) || !matches(timeline)) return old;
    const index=closest(t,time);
    const present=new Set(old.filter(d=>!d.unidentified).map(d=>d.id));
    const anonymous=old.filter(d=>d.id<1 || d.unidentified);
    const position=(id:number)=>{
      const track=tracks.get(physical(time,id));
      if (!track) return;
      const p=sample(track.path,time);
      return {x:mirrored ? 100-p.x : p.x,y:p.y,estimated:p.estimated,track};
    };
    const extra:Dancer[]=[];
    for (let id=1;id<=tracks.size;id++) {
      if (present.has(id)) continue;
      const p=position(id);
      if (!p?.track.supported[index] || (time<start && (time<p.track.first || time>p.track.last))) continue;
      const label=cast.get(id);
      extra.push({id,name:label?.name??String(id),...(label?.color ? {color:label.color} : {}),
        trackId:"dancer-"+id,x:p.x,y:p.y,trackingState:"tracked",identityConfidence:GUESSED_IDENTITY_CONFIDENCE,
        depthUncertain:true});
    }
    // 接点会改变要画的位置。匿名框与实测轨迹的对应只看锁定之前的观测，
    // 防止接点把无关候选拉进门限，或把原来对应的候选暂时挤出去。
    const evidence=partial && anonymous.length ? extra.map(d=>{
      const p=sample(measured.get(physical(time,d.id))!.path,time);
      return {...d,x:mirrored ? 100-p.x : p.x,y:p.y};
    }) : extra;
    const fill=extra.length && (!anonymous.length || present.size+extra.length===tracks.size &&
      accountsFor(anonymous,evidence,cfg.near*ground.unitsPerBody));
    const dancers:Dancer[]=[];
    for (const d of old) {
      if (d.unidentified || d.id<1) {
        if (!fill) dancers.push(d);
        continue;
      }
      const p=position(d.id);
      if (p && (snapshots.has(time) || confirmed.get(time)?.has(d.id)) && d.trackingState!=="lost") dancers.push({...d,x:p.x,y:p.y});
      else dancers.push(p ? {...d,x:p.x,y:p.y,depthUncertain:!!d.depthUncertain || p.estimated} : d);
    }
    if (fill) dancers.push(...extra);
    return dancers;
  }
  function leg(id:number,from:number,to:number,source=tracks) {
    const owner=physical(from,id);
    // 不把人工改号的边界解释成同一人在一帧之内横穿舞台。
    if (swaps.some(s=>[s.time,s.endTime].some(x=>x!==undefined && x>from && x<=to && physical(x,id)!==owner))) return;
    return sampleOwner(owner,from,to,source);
  }
  function sampleOwner(owner:number,from:number,to:number,source=tracks) {
    const track=source.get(owner);
    if (!track || from<t[0] || to>t[t.length-1] || to<=from || !covers(from,to)) return;
    const path=track.path, points=[sample(path,from)];
    let lo=0,hi=path.length;
    while (lo<hi) {
      const mid=(lo+hi)>>>1;
      if (path[mid].t<=from+1e-6) lo=mid+1;
      else hi=mid;
    }
    for (let j=lo;j<path.length && path[j].t<to-1e-6;j++) points.push(path[j]);
    points.push(sample(path,to));
    return points;
  }
  const camera={width:run.frames[0].imageSize.width,focal:ground.focal,centreDepth:ground.middleDepth*ground.unitsPerBody};
  let reference:ReturnType<typeof place>|null=null;
  function clockLeg(id:number,from:number,to:number) {
    if (reference===null) {
      const raw=new Map<number,Dancer[]>();
      const cards=run.formations!,last=cards[cards.length-1];
      if (useRaw) for (const f of cards) {
        if (f.rawDancers) raw.set(f.videoTime,f.rawDancers.filter(d=>d.trackingState!=="lost"));
      }
      reference=place([],raw,useRaw && last.rawDancers ? last.rawDancers : last.dancers);
    }
    return reference && leg(id,from,to,reference.tracks);
  }
  function steps(id:number,from:number,to:number) {
    const owner=physical(from,id);
    if (!covers(from,to)) return [];
    return (footwork.get(owner)??[]).filter(m=>m.end>from+1e-6 && m.start<to-1e-6 && covers(m.start,m.end) &&
      physical(m.start,id)===owner && physical(m.end,id)===owner);
  }
  const edits=regions.partial ? new Map([...result.edits].filter(([i])=>!contains(run.frames[i].timestamp))) : result.edits;
  return { show,leg,steps,...(fixed.length ? {clockLeg} : {}),mirrored:false,edits,camera,
    ...(swaps.length ? {poseSamples:sampleOwner} : {}),
    ...(forms.length===shown.length ? {} : {anchors:forms}),
    ...(regions.partial ? {regions:{covers,projection:regions.projection}} : {}) };
}

/** 画面号码和舞台选用同一个候选，不把复核建议写回识别结果。 */
export function motionVideoFrames(frames:Frame[], motion?:Motion) {
  if (!motion?.edits.size) return frames;
  const shown=frames.slice();
  for (const [i,patch] of motion.edits) {
    const frame=frames[i];
    const existing=frame.persons.filter(p=>!patch.some(q=>p.targetDancerId===q.targetDancerId || p.trackId===q.trackId));
    shown[i]={...frame,needsReview:true,persons:existing.concat(patch).sort((a,b)=>a.targetDancerId!-b.targetDancerId!)};
  }
  return shown;
}
