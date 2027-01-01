import { median } from "../../utils/collections";
import { ELIMINATION_TRACK_MIN_SCORE, INFERRED_IDENTITY_CONFIDENCE, OVERLAP_FOOT_THRESHOLD } from "../identityFrames";
import type { Observation } from "./observations";

export type Sample = Observation & {
  y: number; centreY: number; ankleX?: number; overlap: number;
  confidence: number; estimated: boolean;
};

// 在原视频时钟上拟合一条轴。观测、速度、加速度三项只连接相邻三格，
// 正规方程只需两条副对角线，分解和回代均为 O(帧数)，不建立整曲方阵。
function solve(t: number[], values: Float64Array, weights: Float64Array, acceleration: number, speed: number) {
  const n=t.length, diag=new Float64Array(n), sub=new Float64Array(n), second=new Float64Array(n);
  const result=new Float64Array(n);
  for (let i=0;i<n;i++) {
    diag[i]+=weights[i]+1e-8;
    result[i]=weights[i]*values[i];
    if (!i) continue;
    const h=t[i]-t[i-1], v=speed/h;
    diag[i]+=v;
    diag[i-1]+=v;
    sub[i]-=v;
    if (i<2) continue;
    const g=t[i-1]-t[i-2], a=2*acceleration/(h+g);
    const left=1/g, right=1/h, mid=-left-right;
    diag[i-2]+=a*left*left;
    diag[i-1]+=a*mid*mid;
    diag[i]+=a*right*right;
    second[i]=a*left*right;
    sub[i-1]+=a*left*mid;
    sub[i]+=a*mid*right;
  }
  // Cholesky 分解并解下三角。
  for (let i=0;i<n;i++) {
    if (i>1) {
      second[i]/=diag[i-2];
      sub[i]-=second[i]*sub[i-1];
      result[i]-=second[i]*result[i-2];
    }
    if (i>0) {
      sub[i]/=diag[i-1];
      result[i]-=sub[i]*result[i-1];
    }
    diag[i]=Math.sqrt(diag[i]-sub[i]*sub[i]-second[i]*second[i]);
    result[i]/=diag[i];
  }
  for (let i=n-1;i>=0;i--) {
    if (i+1<n) result[i]-=sub[i+1]*result[i+1];
    if (i+2<n) result[i]-=second[i+2]*result[i+2];
    result[i]/=diag[i];
  }
  return result;
}

function axis(t:number[], size:number, depth:boolean, guide:boolean) {
  const x=new Float64Array(t.length), w=new Float64Array(t.length);
  const acceleration=depth ? .016 : guide ? .002 : .0005;
  const velocity=depth ? .018 : .004;
  const scale=(depth ? .025 : .06)*size;
  return {
    add(i:number,value:number,weight:number) {
      if (!Number.isFinite(value) || !(weight>0)) return;
      w[i]+=weight;
      x[i]+=(value-x[i])*(weight/w[i]);
    },
    fit() {
      let solution=solve(t,x,w,acceleration,velocity);
      const robust=new Float64Array(w.length);
      for (let pass=0;pass<3;pass++) {
        for (let i=0;i<w.length;i++) {
          const delta=(x[i]-solution[i])/scale;
          robust[i]=w[i]/Math.sqrt(1+delta*delta);
        }
        solution=solve(t,x,robust,acceleration,velocity);
      }
      return solution;
    },
  };
}

// 全窗均为直接测到的落脚点，使用同一个深度拟合器，隔离窗外起跳和下一步。
export function contactDepth(times:number[], floor:number[], height:number) {
  const y=axis(times,height,true,false);
  floor.forEach((v,i)=>y.add(i,v,1));
  return y.fit();
}

// 髋、框心和双踝按 3:2:1 合成横向支点。脚不可见时退回髋，不把伸手或踢腿等同于整个人移动。
function horizontal(p:Sample) {
  const centre=(p.box.bbox.x1+p.box.bbox.x2)/2;
  return p.x+(centre-p.x)/3+((p.ankleX??p.x)-p.x)/6;
}

export function fitTrack(t:number[], own:Sample[], extra?:Sample[]) {
  const guide=extra===undefined, height=median(own.map(p=>p.h));
  const x=axis(t,height,false,guide), y=axis(t,height,true,guide);
  for (const p of own) {
    const certainty=p.confidence===1 ? 1 : p.confidence>=INFERRED_IDENTITY_CONFIDENCE ? .7 : .4;
    const weight=certainty*(p.box.confidence>=ELIMINATION_TRACK_MIN_SCORE ? 1 : .4);
    const overlap=p.overlap>OVERLAP_FOOT_THRESHOLD;
    x.add(p.i,guide ? p.x : horizontal(p),weight*(p.hip ? 1 : .25)*(overlap ? .5 : 1));
    // 用于寻找候选时防止前人脚点拉偏预测。最终落地时身体重叠不等于脚也被挡。
    const depthWeight=(guide && overlap ? .06 : 1)*(p.ankleX===undefined ? .5 : 1)*
      (p.h<.7*height || p.h>1.45*height ? .3 : 1);
    y.add(p.i,p.y,weight*depthWeight);
  }
  for (const p of extra??[]) x.add(p.i,horizontal(p),1);
  return { x:x.fit(), y:y.fit(), height };
}
