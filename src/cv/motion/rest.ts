import type { Formation, FormationDancer, FormationReviewReason } from "../../types/formation";
import type { AutoFormationSegment as Segment, NativePosePoint as Point } from "../../types/nativePose";
import { median } from "../../utils/collections";
import { getDepthLayerForStageY } from "../../utils/depthUncertainty";
import { regularizeFormation } from "../formationShape";
import { groundPosition, type GroundPlane } from "../groundPlane";
import { contactDepth } from "./fit";
import { DEPTH_MARGIN, NET_SPEED_LIMIT, ORDER_MARGIN, SAME_FORMATION_DISTANCE, SWAY_FEET_LEVEL_RATIO } from "../holdSegmentation";
import { SHORT_TRANSITION_STAND_SPREAD_BODY, type TrajectoryPoint } from "../realTrajectories";
import { planted, type Pose } from "./stance";

export type Stop = { card: Formation; segment: Segment; speed: number };
const EPS = 1e-6;
const distance = (a: Point,b: Point) => Math.hypot(a.x-b.x,a.y-b.y);

// 双时钟共用的空档比最初测得的站定短时，窗外腾空会拖动平滑后的纵轴。
// 只复测同一个落地窗的深度速度，原水平路径、卡片位置和走位时钟都不改。
function groundedSpeed(group:Pose[],i:number,path:TrajectoryPoint[],ground:GroundPlane,imageHeight:number) {
  if (ground.source!=="fitted" || !(imageHeight>0) || path.some(p=>p.kind!=="seen")) return;
  const actors=group.map(f=>f.actors[i]),height=median(actors.map(a=>a.height));
  const spread=SHORT_TRANSITION_STAND_SPREAD_BODY,level=SWAY_FEET_LEVEL_RATIO*height;
  const fixed=(a:number[])=>Math.max(...a)-Math.min(...a)<=spread*height;
  const floor=actors.map(a=>a.floor);
  if (!fixed(floor) || !fixed(actors.map(a=>a.hip.x)) || !fixed(actors.map(a=>a.person.bbox.y2)) ||
      actors.some(a=>a.person.identityConfidence!==1 || a.feet.length!==2 || a.feet[0].name===a.feet[1].name ||
        a.feet.some(p=>Math.abs(p.y-a.floor)>level)) || !planted(actors,height,spread)) return;
  const z=(y:number)=>groundPosition(ground,ground.centreX,y,imageHeight).z;
  const depth=contactDepth(group.map(f=>f.t),floor,height);
  const last=path.length-1,dt=path[last].t-path[0].t,units=ground.unitsPerBody;
  const dx=(j:number,k:number)=>(path[j].x-path[k].x)/units;
  // 经过任一实测点再到终点的两段直线之和，是整条路径长度的下界。
  // 首尾重合也不能抹去中间的折返，逐帧抖动则不必一路相加。
  const seen=floor.map(z);
  if (seen.some((v,j)=>Math.hypot(dx(0,j),v-seen[0])+Math.hypot(dx(j,last),v-seen[last])>
      NET_SPEED_LIMIT*dt)) return;
  const error=path.map((p,j)=>Math.abs((p.y-50)/units+z(depth[j])-ground.middleDepth));
  const peak=Math.max(...error);
  if (!(peak<=SAME_FORMATION_DISTANCE && peak===Math.max(error[0],error[last]) &&
      Math.min(error[0],error[last])<=spread && peak>spread)) return;
  let total=0;
  for (let j=1;j<=last;j++) total+=Math.hypot(dx(j,j-1),z(depth[j])-z(depth[j-1]));
  return total/dt;
}

// 两种场景共用同一判据。整窗检查移动速度，窗内真正停下的各帧检查支撑脚、投影和前后左右。
export function measureRest(group: Pose[], inner: Pose[], paths: TrajectoryPoint[][], ground: GroundPlane,
    witness?:{time:number;imageHeight:number}) {
  const start=inner[0].t,end=inner[inner.length-1].t;
  const rep=inner.reduce((a,b)=>Math.abs(2*a.t-start-end)<=Math.abs(2*b.t-start-end)?a:b);
  const first=group[0].t, last=group[group.length-1].t;
  const units=ground.unitsPerBody;
  let speed=0;
  const cast: { point: TrajectoryPoint; hip: number; project: number; height: number; foot: Point }[]=[];
  for (const [i,path] of paths.entries()) {
    const slice=path.filter(p=>p.t>=first-EPS && p.t<=last+EPS);
    if (slice.length!==group.length || slice.some((p,j)=>Math.abs(p.t-group[j].t)>EPS)) return;
    let travel=0;
    for (let j=1;j<slice.length;j++) travel+=distance(slice[j-1],slice[j]);
    let rate=travel/((last-first)*units);
    if (rate>NET_SPEED_LIMIT && witness && inner.some(f=>f.t===witness.time)) {
      rate=groundedSpeed(group,i,slice,ground,witness.imageHeight) ?? rate;
    }
    if (!(rate<=NET_SPEED_LIMIT)) return;
    speed=Math.max(speed,rate);
    const body=inner.map(f=>f.actors[i]);
    const height=median(body.map(p=>p.height));
    const foot=planted(body,height,SHORT_TRANSITION_STAND_SPREAD_BODY);
    if (!foot) return;
    const hip=median(body.map(p=>p.hip.x));
    const point=slice[group.indexOf(rep)];
    const project=ground.centreX+(point.x-50)*ground.focal/(ground.middleDepth*units+50-point.y);
    if (!(Math.abs(project-hip)<=ORDER_MARGIN*height)) return;
    cast.push({point,hip,project,height,foot});
  }
  for (const [i,a] of cast.entries()) for (const b of cast.slice(i+1)) {
    const h=(a.height+b.height)/2, dx=a.hip-b.hip,dy=a.foot.y-b.foot.y;
    if (Math.abs(dx)>ORDER_MARGIN*h && ((a.point.x-b.point.x)*dx<=0 || (a.project-b.project)*dx<=0)) return;
    if (Math.abs(dy)>DEPTH_MARGIN*h && (a.point.y-b.point.y)*dy<=0) return;
  }
  return {start,end,rep,cast,speed,inner};
}

export type Rest = NonNullable<ReturnType<typeof measureRest>>;

type Snapshot = Omit<Rest,"cast"> & { cast: {point:TrajectoryPoint}[] };
export function restCard(to: Formation, rest: Snapshot, source:"motion"|"loose"|"pose", postureIds?: number[]): Stop {
  const {start,end,rep,cast,speed,inner}=rest;
  // 取同一条连续路径上的位置，不用新的模板端点牵动原走位。沿用原目标卡的身份置信度上限。
  const dancers: FormationDancer[]=to.dancers.map(d=>{
    const {x,y,kind}=cast[d.id-1].point;
    const confidence=Math.min(d.identityConfidence??1,...inner.map(f=>f.actors[d.id-1].person.identityConfidence));
    return {id:d.id,name:d.name,...(d.color?{color:d.color}:{}),trackId:"dancer-"+d.id,trackingState:"tracked",
      x,y,depthLayer:getDepthLayerForStageY(y),depthUncertain:kind!=="seen",identityConfidence:confidence};
  });
  const reasons: FormationReviewReason[]=[];
  const reason=(kind: FormationReviewReason["kind"], ds: FormationDancer[])=>{
    if (ds.length) reasons.push({kind,dancerIds:ds.map(d=>d.id).sort((a,b)=>a-b)});
  };
  reason("identity",dancers.filter(d=>d.identityConfidence!==1));
  reason("occluded",dancers.filter(d=>d.depthUncertain));
  if (postureIds?.length) reasons.push({kind:"posture",dancerIds:postureIds});
  const shape=regularizeFormation(dancers,undefined,undefined,undefined,{strictJudgment:true,useStageDepth:true});
  if (!shape.confident) reason("shape",dancers);
  const needsReview=!!reasons.length,review={needsReview,...(needsReview?{reviewReasons:reasons}:{})};
  const prefix={motion:"auto-stop-",loose:"auto-width-",pose:"auto-pose-"};
  const id=prefix[source]+Math.round(rep.t*1000);
  const card: Formation={formationId:id,videoTime:rep.t,name:shape.label,shape:shape.shape,shapeRows:shape.rows,
    templateId:shape.templateId,dancers,rawDancers:dancers,isAIGenerated:true,isManuallyEdited:false,...review};
  const confidence=Math.min(...inner.flatMap(f=>f.actors.map(a=>a.person.confidence)));
  const segment: Segment={segmentId:"segment-"+id,linkedFormationId:id,startTime:start,endTime:end,representativeTime:rep.t,
    sourceFrameTimestamps:inner.map(f=>f.t),positionFrameTimestamps:[rep.t],holdSource:source,
    confidence,lowConfidence:false,expectedPeople:dancers.length,detectedPeople:dancers.length,dancers,...review};
  return {card,segment,speed};
}
