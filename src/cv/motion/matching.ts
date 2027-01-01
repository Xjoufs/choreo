import { hungarian } from "../formationTemplates";
import type { GroundPlane } from "../groundPlane";
import { ELIMINATION_TRACK_MIN_SCORE, GUESSED_IDENTITY_CONFIDENCE, INFERRED_IDENTITY_CONFIDENCE } from "../identityFrames";
import { fitTrack, type Sample } from "./fit";

type Choice = { id:number; box:Sample; margin:number; left?:Sample; right?:Sample };
type Gap = { id:number; height:number; distance:number; left?:Sample; right?:Sample };
type Axis = ReturnType<typeof fitTrack>;

const total = (matrix:number[][]) => {
  const assignment=hungarian(matrix);
  return { assignment, cost:assignment.reduce((s,j,i)=>s+matrix[i][j],0) };
};

function localCost(v:Sample, a:Sample, b:Sample, height:number) {
  const u=(v.t-a.t)/(b.t-a.t);
  const delta=(field:"x"|"y"|"h"|"centreY"|"bottom")=>v[field]-(a[field]+u*(b[field]-a[field]));
  const length=Math.sqrt((v.t-a.t)*(b.t-v.t));
  return Math.hypot(delta("x"),.8*delta("y"),.6*delta("bottom"),.38*delta("h"),.6*delta("centreY"))/
    (height*Math.max(.07,length));
}

// 每一行只对当帧缺席的编号和未占用的原框分配，保留弃选列。
// 对两次分配都要看整行最优与禁止该边后的最优差值，不能让两人用同一框。
function assign(t:number[],rows:Sample[][],lines:Sample[][],predicted:Axis[],plane:GroundPlane,
                minScore:number,guide?:Sample[][]) {
  const byId:Choice[][]=lines.map(()=>[]);
  const indices=lines.map(()=>0), hints=lines.map(()=>0);
  for (const [i,row] of rows.entries()) {
    const free=row.filter(v=>!v.id && v.hip && v.hip.score>=ELIMINATION_TRACK_MIN_SCORE && v.box.confidence>=minScore);
    if (!free.length) continue;
    const gaps:Gap[]=[];
    for (let id=1;id<lines.length;id++) {
      const line=lines[id];
      while (line[indices[id]]?.i<i) indices[id]++;
      const right=line[indices[id]], left=line[indices[id]-1];
      if (right?.i===i) continue;
      const distance=Math.min(t[i]-(left?.t??-Infinity),(right?.t??Infinity)-t[i]);
      if (distance>(left && right ? 3 : 2)) continue;
      const axis=predicted[id], size=(axis.y[i]-plane.horizonY)*plane.slope;
      const height=Math.max(.65*axis.height,Math.min(1.35*axis.height,size));
      gaps.push({ id,left,right,distance,height });
      if (guide) while (guide[id][hints[id]]?.i<i) hints[id]++;
    }
    if (!gaps.length) continue;
    const cost=({id,distance,height:h}:Gap,v:Sample) => {
      const axis=predicted[id], spread=Math.min(.5,.08+.35*distance);
      const global=Math.hypot((v.x-axis.x[i])/h/spread,(v.y-axis.y[i])/h/.14,
        Math.max(0,Math.abs(1-v.h/h)-.2)/.5)+(1-v.box.confidence)*.45;
      if (!guide) return global;
      const line=guide[id], at=hints[id];
      // 去掉这一格的推断再验证，不能拿自己作证。
      const a=line[at-1], b=line[at+(line[at]?.i===i ? 1 : 0)];
      if (!a || !b || v.t-a.t>.31 || b.t-v.t>.31) return global;
      return .35*global+.65*Math.min(3.5,localCost(v,a,b,h));
    };
    const n=free.length+gaps.length;
    const prices=Array.from({length:n},(_,a)=>Array.from({length:n},(_,b)=>
      a>=gaps.length ? 0 : b>=free.length ? 1.35 : cost(gaps[a],free[b])));
    const best=total(prices);
    for (const [a,gap] of gaps.entries()) {
      const b=best.assignment[a];
      if (b>=free.length) continue;
      const value=prices[a][b];
      prices[a][b]=1e6;
      const margin=total(prices).cost-best.cost;
      prices[a][b]=value;
      if (margin>=.15) byId[gap.id].push({id:gap.id,box:free[b],margin,left:gap.left,right:gap.right});
    }
  }
  return byId;
}

function connected(a:Sample | undefined,b:Sample | undefined,step:number,speed:number) {
  return !!a && !!b && b.t>a.t && b.t-a.t<=1.5*step+1e-6 &&
    Math.hypot(a.x-b.x,a.centreY-b.centreY,.5*(a.bottom-b.bottom))<=speed*(b.t-a.t)*Math.min(a.h,b.h);
}

function groups(list:Choice[],step:number,speed:number) {
  const result:Choice[][]=[];
  for (const p of list) {
    const last=result[result.length-1];
    if (last && connected(last[last.length-1].box,p.box,step,speed)) last.push(p);
    else result.push([p]);
  }
  return result;
}

const byTime=(a:Sample,b:Sample)=>a.i-b.i;
export function matchGaps(t:number[], rows:Sample[][], lines:Sample[][], plane:GroundPlane, step:number, speed:number) {
  const predicted=lines.map((line,id)=>id ? fitTrack(t,line) : undefined);
  if (predicted.some(v=>v && (!v.x.every(Number.isFinite)||!v.y.every(Number.isFinite)))) return;
  const gather=(minScore:number)=>{
    const run=(guide?:Sample[][])=>assign(t,rows,lines,predicted as Axis[],plane,minScore,guide);
    let offers=run();
    for (let round=0;round<2;round++) {
      const hints=lines.map((line,id)=>line.concat(offers[id].map(o=>o.box)).sort(byTime));
      offers=run(hints);
    }
    return offers;
  };
  const regular=gather(.5), owner=new Map<Sample,number>();
  const filled=lines.map((line,id)=>{
    const current=line.slice();
    for (const o of regular[id]) owner.set(o.box,id);
    for (const group of groups(regular[id],step,speed)) {
      if (group.length<3) continue;
      for (const {box} of group) current.push({ ...box,id,estimated:true,confidence:GUESSED_IDENTITY_CONFIDENCE });
    }
    return current.sort(byTime);
  });
  // 较弱的检测只补横向几何，不能分配新号码或决定纵深，且不能与上面较强的匹配互抢。
  const extra:Sample[][]=lines.map(()=>[]);
  for (const [id,choices] of gather(.35).entries()) {
    const known=new Map(regular[id].map(p=>[p.box.i,p.box]));
    const guide=new Map(filled[id].map(v=>[v.i,v]));
    const compatible=choices.filter(({box})=>(!known.has(box.i)||known.get(box.i)===box) &&
      (!owner.has(box)||owner.get(box)===id));
    for (const group of groups(compatible,step,speed)) {
      const firm=group.filter(o=>o.margin>=.5 && known.get(o.box.i)===o.box);
      if (firm.length<2 || group.some(o=>rows[o.box.i].length>=lines.length)) continue;
      const a=group[0], b=group[group.length-1];
      const attached=connected(guide.get(a.box.i-1),a.box,step,speed) ||
        connected(b.box,guide.get(b.box.i+1),step,speed);
      const bracketed=a.left && b.right && a.left.confidence>=INFERRED_IDENTITY_CONFIDENCE &&
        b.right.confidence>=INFERRED_IDENTITY_CONFIDENCE && b.right.t-a.left.t<=3;
      if (!attached && !bracketed && group.length<3) continue;
      const first=firm[0].box.i, last=firm[firm.length-1].box.i;
      for (const {box} of group) {
        if (guide.has(box.i) || box.i<first-1 || box.i>last+1) continue;
        if (box.box.confidence<.5 && !attached && (box.i<=first || box.i>=last)) continue;
        extra[id].push(box);
      }
    }
  }
  return { filled,extra };
}
