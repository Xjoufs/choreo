import type {RawFrame, Source} from './rawObservations.ts';

export type Point={x:number;y:number};
export type StageSetup={stageCorners?:Point[];roiPolygon?:Point[]};
export type AnonymousPosition=Point&{source:Source;confidence:number;frameDetectionIndex:number};
export type PositionFrame={frameIndex:number;timestamp:number;coordinates:string;excludedByROI:number;positions:AnonymousPosition[]};
const epsilon=1e-12;
const cross=(a:Point,b:Point,c:Point)=>(b.x-a.x)*(c.y-a.y)-(b.y-a.y)*(c.x-a.x);

function validatePolygon(points:Point[]) {
  if(points.length<3||!points.every(p=>Number.isFinite(p.x)&&Number.isFinite(p.y))) throw Error('Finite polygon required');
  const signs=points.map((p,i)=>cross(p,points[(i+1)%points.length],points[(i+2)%points.length]));
  if(signs.some(s=>Math.abs(s)<epsilon)||!signs.every(s=>Math.sign(s)===Math.sign(signs[0])))
    throw Error('Ordered convex nondegenerate polygon required');
}
function inside(p:Point,polygon:Point[]) {
  const sides=polygon.map((a,i)=>cross(a,polygon[(i+1)%polygon.length],p));
  return sides.every(s=>s>=-epsilon)||sides.every(s=>s<=epsilon);
}
function homography(corners:Point[]) {
  if(corners.length!==4)throw Error('Exactly four ordered stage corners required');
  validatePolygon(corners);
  const targets=[{x:0,y:0},{x:1,y:0},{x:1,y:1},{x:0,y:1}];
  const matrix:number[][]=[];
  for(let i=0;i<4;i++){
    const {x,y}=corners[i],u=targets[i].x,v=targets[i].y;
    matrix.push([x,y,1,0,0,0,-u*x,-u*y,u],[0,0,0,x,y,1,-v*x,-v*y,v]);
  }
  for(let col=0;col<8;col++){
    let pivot=col;for(let i=col+1;i<8;i++)if(Math.abs(matrix[i][col])>Math.abs(matrix[pivot][col]))pivot=i;
    if(Math.abs(matrix[pivot][col])<epsilon)throw Error('Singular stage projection');
    [matrix[col],matrix[pivot]]=[matrix[pivot],matrix[col]];
    const scale=matrix[col][col];matrix[col]=matrix[col].map(v=>v/scale);
    for(let row=0;row<8;row++)if(row!==col){const factor=matrix[row][col];matrix[row]=matrix[row].map((v,i)=>v-factor*matrix[col][i]);}
  }
  const h=matrix.map(row=>row[8]);
  return (p:Point)=>{
    const denominator=h[6]*p.x+h[7]*p.y+1;
    if(Math.abs(denominator)<epsilon)throw Error('Position lies on projection horizon');
    return {x:(h[0]*p.x+h[1]*p.y+h[2])/denominator,y:(h[3]*p.x+h[4]*p.y+h[5])/denominator};
  };
}
export function framePositions(frame:RawFrame, setup:StageSetup|null = null): PositionFrame {
  const project=setup?.stageCorners?homography(setup.stageCorners):
    (p:Point)=>({x:p.x/frame.imageSize.width,y:p.y/frame.imageSize.height});
  const roi=setup?.roiPolygon??setup?.stageCorners;
  if(roi)validatePolygon(roi);
  const positions:AnonymousPosition[]=[],coordinates=setup?.stageCorners?'rectified-unit-square-not-meters':'image-normalized-perspective-uncorrected';
  let excludedByROI=0;
  for(const d of frame.detections){
    const p=d.position;
    if(![p.x,p.y].every(Number.isFinite))throw Error('Finite position required');
    if(roi&&!inside(p,roi)){excludedByROI++;continue;}
    positions.push({...project(p),source:p.source,confidence:p.confidence,frameDetectionIndex:d.detectionIndex});
  }
  return {frameIndex:frame.frameIndex,timestamp:frame.timestamp,coordinates,excludedByROI,positions};
}
