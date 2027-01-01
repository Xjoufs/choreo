import type { Formation, FormationDancer } from "../../types/formation";
import type { AutoFormationSegment, IdentityRunMeta } from "../../types/nativePose";
import { swapCovers, validEndTime } from "../swapRecords";
import { CALM_WINDOW_SECONDS } from "../holdSegmentation";

type Range = { start:number; end:number };
type Card = Range & { formationId:string };
export type LockedCard=Range & {index:number; dancers:FormationDancer[]; hand:boolean};
type Block = Card & { ownRange?:boolean; estimated?:boolean };

/**
 * 删段记录的唯一口径，读档清洗、首次调号补编号来源和跟看都用它（审查 D10k 第 2 轮建议 2）。
 * 删掉「存此刻」卡留下起止相同的一点，也是有效删段；反向、负起点和非有限值无效。
 */
export function validRemovedSpan(s:unknown): s is Range {
  const span=s as Partial<Range>|null|undefined;
  return Number.isFinite(span?.start) && span!.start!>=0 && Number.isFinite(span?.end) && span!.end!>=span!.start!;
}

// 两个必须保留的位置超出步速上限，只把夹在中间的这段还给编辑器。
export function unreachable(locks:LockedCard[],
    physical:(t:number,id:number)=>number, speed:number) {
  const previous=new Map<number,{index:number;t:number;d:FormationDancer;hand:boolean}>();
  const cuts:{lo:number;hi:number}[]=[];
  for (const {index,start,end,dancers,hand} of locks) for (const d of dancers) {
    if (d.id<1 || d.unidentified) continue;
    const p=previous.get(physical(start,d.id));
    if (p && (p.hand || hand) && Math.hypot(p.d.x-d.x,p.d.y-d.y)>(start-p.t)*speed+1e-6) {
      cuts.push({lo:p.index,hi:index});
    }
    previous.set(physical(end,d.id),{index,t:end,d,hand});
  }
  return cuts;
}

// 检查页换号会重新切段。手摆卡仍要留在时间线上，但它不一定还有对应采样。
// 只在可核实的两个邻居中间断开，不能为它编一段测量，也不能把后面的卡错配一位。
export function alignMeasurements(shown:Formation[],original:Formation[],spans:AutoFormationSegment[],meta?:IdentityRunMeta) {
  if (!original.length || original.length>shown.length || new Set(shown.map(f=>f.formationId)).size!==shown.length) return;
  const basis=meta?.numberingBasis;
  // 换回来会再切一次。虽然显示号已还原，仍需核对重算的卡与手改、删段。
  // 不合并相邻记录，不将两次各只覆盖一半的复核当作一次完整复核。
  const review=basis && meta?.corrections?.length && !meta.scopedSwaps?.length ?
    meta.corrections.slice(basis.labels) : [];
  const reviewed=(start:number,end:number)=>review.some(s=>s.placed===false && s.a!==s.b &&
    s.time>=0 && s.endTime===validEndTime(s.time,s.endTime) && swapCovers(s,start) && swapCovers(s,end));
  const anchors:Formation[]=[],indices:number[]=[],breaks:{lo:number;hi:number}[]=[];
  for (const [i,f] of shown.entries()) {
    const j=anchors.length;
    if (original[j]?.formationId===f.formationId) {
      anchors.push(f);
      indices.push(i);
      continue;
    }
    const left=spans[j-1],right=spans[j];
    if (!left || !right || indices[j-1]!==i-1 || !f.positionEdited || !f.isManuallyEdited || !f.isAIGenerated ||
        left.linkedFormationId!==original[j-1]?.formationId || right.linkedFormationId!==original[j]?.formationId ||
        f.vacated || f.rebuildOrigin || !reviewed(f.videoTime,f.videoTime)) return;
    const a=f.startTime??f.videoTime,b=f.endTime??f.videoTime;
    if ((f.startTime==null)!==(f.endTime==null) || (f.startTime!=null && b<=a) ||
        !(left.endTime<a && a<=f.videoTime && f.videoTime<=b && b<right.startTime)) return;
    breaks.push({lo:j-1,hi:j});
  }
  if (anchors.length!==original.length) return;
  const timeline=(line:Block[])=>{
    if (anchors.length===shown.length) return line;
    if (line.length!==shown.length || !line.every((b,i)=>b.formationId===shown[i].formationId)) return;
    for (const {lo,hi} of breaks) {
      const b=line[indices[lo]+1];
      if (!(line[indices[lo]].end<=b.start && b.start<=shown[indices[lo]+1].videoTime &&
          shown[indices[lo]+1].videoTime<=b.end && b.end<=line[indices[hi]].start)) return;
    }
    return indices.map(i=>line[i]);
  };
  return {anchors,breaks,timeline,reviewed};
}

// 删的是站定和到达这张卡的路线，原视频没有被剪短。只在相邻自动卡之间
// 交回原来的编辑时钟。左右各保留一个确定的接点，保证进出时同一个坐标。
export function editRegions(cards:Card[], alignment:NonNullable<ReturnType<typeof alignMeasurements>>,
    removed:readonly Range[],conflicts:ReturnType<typeof unreachable>) {
  const last=cards.length-1;
  const {anchors:forms,reviewed}=alignment;
  const breaks=conflicts.concat(alignment.breaks).map(b=>({...b}));
  for (const s of removed) {
    if (!validRemovedSpan(s)) return;
    const right=cards.findIndex(c=>c.start>=s.end);
    const hi=right<0 ? last+1 : right;
    if (hi>0 && cards[hi-1].end>s.start) {
      // 复核区内允许重新识别出删过的站定。必须能唯一定位到含整个旧删段的
      // 新自动卡，且代表帧也落在旧段内。只避开这一带，不替用户确认或清除删除记录。
      const i=hi-1,c=cards[i],f=forms[i];
      if (i===0 || i===last || c.start>s.start || c.end<s.end || !reviewed(s.start,s.end) ||
          f.isManuallyEdited || f.startTime!=null || f.endTime!=null || f.videoTime<s.start || f.videoTime>s.end) return;
      breaks.push({lo:i-1,hi:i+1});
      continue;
    }
    breaks.push({lo:Math.max(0,hi-1),hi:Math.min(last,hi)});
  }
  for (const [i,f] of forms.entries()) {
    const {startTime:a,endTime:b}=f;
    if (a==null && b==null) continue;
    if (a==null || b==null || !Number.isFinite(a) || !Number.isFinite(b) ||
        a<0 || b<=a || a>f.videoTime || b<f.videoTime ||
        (i>0 && a<=forms[i-1].videoTime) || (i<last && b>=forms[i+1].videoTime)) return;
    breaks.push({lo:Math.max(0,i-1),hi:Math.min(last,i+1)});
  }
  const ranges:typeof breaks=[];
  for (const b of breaks.sort((a,b)=>a.lo-b.lo)) {
    const previous=ranges[ranges.length-1];
    if (previous && previous.hi>=b.lo) previous.hi=Math.max(b.hi,previous.hi);
    else ranges.push(b);
  }
  const seams:{index:number;time:number}[]=[];
  const gaps=ranges.map(({lo,hi})=>{
    const start=lo>0 ? cards[lo].start : -Infinity;
    const end=hi<last ? cards[hi].end : Infinity;
    if (lo>0) seams.push({index:lo,time:start});
    if (hi<last) seams.push({index:hi,time:end});
    return {start,end};
  });
  if (gaps.length && !seams.length) return;
  const contains=(time:number)=>gaps.some(g=>time>=g.start && time<=g.end);
  const covers=(from:number,to:number)=>!gaps.some(g=>to>g.start && from<g.end);
  const matches=(line:Block[])=>{
    const timeline=alignment.timeline(line);
    return !!timeline && timeline.length===cards.length && cards.every((s,i)=>{
    const b=timeline[i];
    return s.formationId===b.formationId && (contains(s.start) ||
      (!b.ownRange && !b.estimated && b.start===s.start && b.end===s.end));
  }) && seams.every(({index:i,time:t})=>cards[i].start===t ? timeline[i].start===t : timeline[i].end===t);
  };
  // 只在接缝附近逐步切换到编辑器的平面坐标。编辑区内保持原来画法。
  const projection=(time:number)=>{
    let distance=Infinity;
    for (const g of gaps) distance=Math.min(distance,Math.max(g.start-time,time-g.end,0));
    const u=Math.min(1,distance/CALM_WINDOW_SECONDS);
    return u*u*(3-2*u);
  };
  return {partial:gaps.length>0,contains,covers,matches,projection,seams};
}
