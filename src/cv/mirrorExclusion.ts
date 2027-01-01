import type { MirrorExclusion, NativePoseBBox, NativePosePoint as Point } from "../types";
import { anchorBoxesAt, type IdentityVideo, type AnchorClicks } from "./identity";
import type { VideoDetectionResult } from "../types/videoDetection";

const corners = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
function cross(a: Point, b: Point, p: Point) {
  return (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
}
export function extendLine(a: Point, b: Point): [Point, Point] | null {
  const dx = b.x - a.x, dy = b.y - a.y;
  const hits = [];
  for (const t of [-a.x / dx, (1 - a.x) / dx, -a.y / dy, (1 - a.y) / dy]) {
    const x = a.x + t * dx, y = a.y + t * dy;
    if (x >= -1e-9 && x <= 1 + 1e-9 && y >= -1e-9 && y <= 1 + 1e-9) hits.push({ t, x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) });
  }
  hits.sort((p,q) => p.t - q.t);
  if (hits.length < 2 || hits[0].t === hits[hits.length - 1].t) return null;
  return [hits[0], hits[hits.length - 1]].map(({x,y}) => ({x,y})) as [Point, Point];
}
export function inMirror(point: Point, mirror: MirrorExclusion): boolean {
  return cross(mirror.a, mirror.b, point) * cross(mirror.a, mirror.b, mirror.sidePoint) > 0;
}
declare const normalizedUnit: unique symbol;
/**
 * 归一化的人框（0–1，和镜子线、点名的点同一套坐标）。字段和像素框一模一样，所以单独打个记号：
 * 盲测 1.2 是划线页把归一化框连同像素尺寸一起交给分侧判断，框又被除了一次，全缩到左上角，
 * 「是不是选反了」正好说反。现在要像素尺寸的那条路不对外，归一化这条路只收带记号的框。
 */
export type NormalizedBox = NativePoseBBox & { readonly [normalizedUnit]: true };
type ImageSize = { width: number; height: number };

/** 人站在哪一侧只看脚下（框底边中点）；单位跟着框走，两种框都从这里取。 */
function feet(box: NativePoseBBox): Point {
  return { x: (box.x1 + box.x2) / 2, y: box.y2 };
}
/** 归一化框在不在镜子那一侧（点名页、划线页画出来的框）。 */
export function boxInMirror(box: NormalizedBox, mirror: MirrorExclusion) {
  return inMirror(feet(box), mirror);
}
/** 检测结果里的像素框在不在镜子那一侧：先按画面尺寸换成 0–1 再判。 */
function pixelBoxInMirror(box: NativePoseBBox, size: ImageSize, mirror: MirrorExclusion) {
  const at = feet(box);
  return inMirror({ x: at.x / size.width, y: at.y / size.height }, mirror);
}
export function filterMirrorDetections(data: VideoDetectionResult, mirror: MirrorExclusion | null): VideoDetectionResult {
  if (!mirror) return data;
  return { ...data, frames: data.frames.map(f => ({ ...f, detections: f.detections.filter(d => !pixelBoxInMirror(d.bbox, data.imageSize, mirror)) })) };
}
/**
 * 自动提示「可能有镜子」的门限：框数多于人数、且画面左缘 / 右缘（框中心 x < 0.15 / > 0.85）有框的帧，
 * 某一侧占全片帧数 ≥ MIRROR_HINT_MIN_SHARE，且比另一侧多出全片帧数的 MIRROR_HINT_MIN_GAP 以上，才提示那一侧。
 * 只是提示，用户仍要自己确认划线。原门限 30% / 20%：开发片里镜墙倒影只在少数时刻露出（SHOOTING STAR 右侧镜墙
 * 12% 帧），只有一份片子会提示；2026-12-31 按开发片诊断放宽到 8% / 5%。
 */
const MIRROR_HINT_MIN_SHARE = 0.08;
const MIRROR_HINT_MIN_GAP = 0.05;
export function suggestMirrorSide(data: VideoDetectionResult, expectedPeople: number): "left" | "right" | null {
  let left = 0, right = 0;
  for (const f of data.frames) {
    if (f.detections.length <= expectedPeople) continue;
    const xs = f.detections.map(d => (d.bbox.x1 + d.bbox.x2) / (2 * data.imageSize.width));
    if (xs.some(x => x < .15)) left++;
    if (xs.some(x => x > .85)) right++;
  }
  if (Math.max(left, right) < data.frames.length * MIRROR_HINT_MIN_SHARE || Math.abs(left-right) <= data.frames.length * MIRROR_HINT_MIN_GAP) return null;
  return left > right ? "left" : "right";
}
export function mirrorSideTooThin(m: MirrorExclusion) {
  const poly: Point[] = [];
  for (let i=0; i<4; i++) {
    const a=corners[i], b=corners[(i+1)%4], u=cross(m.a,m.b,a), v=cross(m.a,m.b,b);
    if (u>=0) poly.push(a);
    if (u*v<0) poly.push({ x:a.x+(b.x-a.x)*u/(u-v), y:a.y+(b.y-a.y)*u/(u-v) });
  }
  const area = Math.abs(poly.reduce((sum,p,i)=>{const q=poly[(i+1)%poly.length];return sum+p.x*q.y-p.y*q.x},0))/2;
  return cross(m.a,m.b,m.sidePoint) === 0 || Math.min(area,1-area)<.03-1e-9;
}
/** 选的这一侧框住了画面里一半以上的人（多半选反了）。画面里一个框都没有时说不上「大部分人」。 */
export function mirrorCoversMost(boxes: NormalizedBox[], mirror: MirrorExclusion) {
  return boxes.filter(b=>boxInMirror(b,mirror)).length > boxes.length/2;
}

function classifiedBoxes(raw: VideoDetectionResult, time: number, line: MirrorExclusion | null) {
  if (!line || !raw.frames.length) return [];
  const frame = raw.frames.reduce((a,b) => Math.abs(a.timestamp-time) <= Math.abs(b.timestamp-time) ? a : b);
  const size = raw.imageSize;
  // 灰框必须正好是 filterMirrorDetections 去掉的那些，所以和它走同一条像素的路。
  return frame.detections.map(({bbox:b}) => ({ inMirror:pixelBoxInMirror(b,size,line),
    x1:b.x1/size.width, x2:b.x2/size.width, y1:b.y1/size.height, y2:b.y2/size.height
  } as NormalizedBox & { inMirror: boolean }));
}

export function mirrorBoxes(raw: VideoDetectionResult, time: number, line: MirrorExclusion | null): NormalizedBox[] {
  return classifiedBoxes(raw,time,line).filter(b=>b.inMirror);
}

export function hitBoxes<T extends NativePoseBBox>(point: Point, boxes: T[]) {
  return boxes.filter(b => point.x >= b.x1 && point.x <= b.x2 && point.y >= b.y1 && point.y <= b.y2);
}

export function onlyMirrorHit(point: Point, boxes: (NativePoseBBox & {inMirror?:boolean})[]) {
  const hits = hitBoxes(point,boxes);
  return hits.length>0 && hits.every(b=>b.inMirror);
}

export function normalizeBoxes(
  boxes: Array<{ bbox: [number, number, number, number] }>,
  imageSize: { width: number; height: number },
): NormalizedBox[] {
  if (!(imageSize.width > 0) || !(imageSize.height > 0)) return [];
  return boxes.map(({ bbox }) => ({
    x1: bbox[0] / imageSize.width, y1: bbox[1] / imageSize.height,
    x2: bbox[2] / imageSize.width, y2: bbox[3] / imageSize.height,
  } as NormalizedBox));
}

/**
 * 某个点名时刻（原截图那一帧）过滤后还剩的框。原帧的框全被镜子线划掉时，不就近借用半个采样周期内的邻帧
 * （那一帧是另一张画面，坐标会落到别人身上，审查第 3 轮必须改 1），返回 null。
 */
export function ownAnchorBoxes(video: IdentityVideo, raw: VideoDetectionResult, pts: number) {
  const own = raw.frames.length ? raw.frames.reduce((x,y) => Math.abs(x.timestamp-pts) <= Math.abs(y.timestamp-pts) ? x : y) : null;
  const frame = anchorBoxesAt(video,pts);
  if (!frame || (own && Math.abs(frame.pts-own.timestamp) > 1e-6)) return null;
  return frame;
}

export function cleanClicks(clicks: AnchorClicks[], raw: VideoDetectionResult, line: MirrorExclusion | null, video: IdentityVideo) {
  if (!line) return clicks;
  return clicks.map(c => {
    // 历史点绑定它原来的采样帧：原帧的框全被镜子线划掉时，认人会就近借用邻帧（半个采样周期内），
    // 点会落到另一个人身上（审查第 3 轮必须改 1）。这时这次点名在原帧已没有可点的人，整组点都作废。
    const frame = ownAnchorBoxes(video,raw,c.pts);
    if (!frame) return {...c,points:[]};
    const boxes = [...normalizeBoxes(frame?.boxes ?? [],raw.imageSize), ...mirrorBoxes(raw,frame?.pts ?? c.pts,line)];
    return {...c,points:c.points.filter(p => !onlyMirrorHit(p,boxes))};
  });
}

