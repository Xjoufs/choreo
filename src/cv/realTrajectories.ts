/**
 * 真实走位轨迹（设计稿 1.4，副方案 2.1–2.4）：从已保存的逐帧（10 Hz）编号和脚点现算，不存盘。
 *
 * 每段过渡 = 上一个队形站定段结束 → 下一个队形站定段开始（整段，不限 3 秒）。每个人：
 *   1. 取这段里这个人的检测：去掉丢失、低分（< 0.3）、被前面的人挡住一大半（> 60%）的帧；
 *      脚点用 bodyPoints.groundPointOf（有可靠的踝点用支撑脚，没有就 max(footPoint.y, bbox.y2)）；
 *      蹲下 / 起跳（框高不到 0.75 人高且脚点突然往上跳 > 0.08 人高）的帧去掉。
 *   2. 按步速切段：相邻两帧快过 3.5 人高 / 秒就断开；再挑一串前后接得上（≤ 2.5 人高 / 秒）的段，帧数最多的那串。
 *      没挑上的段：≤ 3 帧是尖刺（按短洞补，标 filled）；更长的是中途串号（切掉，这段标 suspect，直线连）。
 *   3. 每一段连续的点做对称平滑（3 帧中位数 + 5 帧二项式），不让圆点落后于视频。
 *   4. 换成舞台坐标（与队形同源：有校准用校准，没有用地面估计，估不出来按画面比例）。
 *   5. 补洞：≤ 1 秒三次 Hermite 平滑补；1–3 秒缓入缓出的直线补（都标 filled）；> 3 秒、有效帧 < 35%、
 *      可信（非 suspect）帧 < 50% → 这个人这段整段退回直线（fallback: "linear"）。
 *   6. 接到队形站位：起点、终点与队形站位的偏差沿整段线性分摊（零跳变，绕行形状保留）；偏差 > 35 格（手动大改过）退回直线。
 */
import { groundPointOf } from "./bodyPoints";
import { estimateGroundPlane, groundToStage, type GroundPlane } from "./groundPlane";
import { videoToStagePoint } from "../utils/stageCoords";
import type { StageCalibration } from "../types";
import type { Formation, FormationDancer } from "../types/formation";
import type { AutoFormationAnalysisRun, NativePoseFrameDetection, NativePosePerson } from "../types/nativePose";

export type TrajectoryPointKind = "seen" | "filled" | "suspect";

export interface TrajectoryPoint { t: number; x: number; y: number; kind: TrajectoryPointKind }

export interface TrajectoryPath {
  /** 从过渡开始到结束，按帧（0.1 秒）一个点；第一个点正好是 start、最后一个正好是 end。 */
  points: TrajectoryPoint[];
  /** 这个人这段不可靠：按直线走（时间线照旧「最后 3 秒直线换位」）。 */
  fallback?: "linear";
  /** 轨迹分摊到的起点 / 终点（舞台坐标）。时间线上的站位不同（原始站位、手动改过）时按差值再分摊一次。 */
  start: { x: number; y: number };
  end: { x: number; y: number };
}

/** 过渡编号 → 舞者编号 → 轨迹。 */
export type TrajectoryMap = Map<string, Map<number, TrajectoryPath>>;

export function transitionKey(fromFormationId: string, toFormationId: string): string {
  return `${fromFormationId}->${toFormationId}`;
}

/* ─── 常量（副方案 2.2–2.4） ─────────────────────────────── */

export const MIN_PERSON_CONFIDENCE = 0.3;
/** 被前面的人挡住超过这个比例的帧不用。 */
export const MAX_FOREGROUND_OVERLAP = 0.6;
/** 正常换位最快约 2.5 人高 / 秒（经验值）；接得上的两段之间不超过这个速度。 */
export const MAX_SPEED_BODY_PER_SECOND = 2.5;
/** 相邻两帧快过 3.5 人高 / 秒就断开（编号串了或一闪而过的错号）。 */
export const JUMP_SPEED_BODY_PER_SECOND = 3.5;
/** 断开判定的余量（人高）：脚点本身有几像素抖动。 */
const JUMP_SLACK_BODY = 0.15;
/** 段与段之间接得上的余量（人高）。 */
const JOIN_SLACK_BODY = 0.3;
/** 没挑上的段不超过这么多帧算尖刺（按短洞补），更长的算中途串号（suspect）。 */
export const SPIKE_MAX_FRAMES = 3;
export const SMOOTH_HOLE_SECONDS = 1;
export const LINEAR_HOLE_SECONDS = 3;
export const MIN_SEEN_SHARE = 0.35;
export const MIN_TRUSTED_SHARE = 0.5;
/** 端点和队形站位差得太多（手动大改过）时不分摊，退回直线。 */
export const MAX_ENDPOINT_SHIFT = 35;
/** 舞台上一个人高约多少格（与 groundPlane.MAX_UNITS_PER_BODY 同值），没有地面估计时舞台坐标里去尖刺用。 */
export const STAGE_BODY_UNITS = 16;
/** 蹲下 / 起跳：框高不到参考人高的这个比例、且脚点比邻近帧往上跳超过 0.08 人高的帧不用。 */
const CROUCH_RATIO = 0.75;
const CROUCH_JUMP = 0.08;

/* ─── 小工具 ─────────────────────────────────────────────── */

const clamp100 = (value: number) => Math.min(100, Math.max(0, value));
const round2 = (value: number) => Math.round(value * 100) / 100;

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function overlapShare(person: NativePosePerson, others: NativePosePerson[]): number {
  const box = person.bbox;
  const area = Math.max(1e-6, (box.x2 - box.x1) * (box.y2 - box.y1));
  let worst = 0;
  for (const other of others) {
    if (other === person || other.bbox.y2 <= box.y2) continue; // 只算站在前面（框底更低）的人
    const w = Math.min(box.x2, other.bbox.x2) - Math.max(box.x1, other.bbox.x1);
    const h = Math.min(box.y2, other.bbox.y2) - Math.max(box.y1, other.bbox.y1);
    if (w > 0 && h > 0) worst = Math.max(worst, (w * h) / area);
  }
  return worst;
}

/* ─── 画面里的清洗（可单独调用：对照图把清洗后的路线画回视频） ─────────── */

export interface ImageObservation { t: number; x: number; y: number; height: number }

export interface CleanedImageTrack {
  /** 留下来的点（已平滑，画面像素）。 */
  kept: ImageObservation[];
  /** 被判成中途串号切掉的时段（秒）。 */
  suspectSpans: Array<{ start: number; end: number }>;
  /** 被判成尖刺去掉的帧时刻。 */
  spikeTimes: number[];
  refHeight: number;
}

/** 一个人在一段时间里的检测（去掉丢失、低分、被挡、蹲下 / 起跳的帧）。 */
export function observationsOf(frames: NativePoseFrameDetection[], dancerId: number, t0: number, t1: number): ImageObservation[] {
  const out: ImageObservation[] = [];
  for (const frame of frames) {
    if (frame.timestamp < t0 - 1e-6 || frame.timestamp > t1 + 1e-6) continue;
    const person = frame.persons.find((item) => item.targetDancerId === dancerId);
    if (!person || person.trackingState === "lost" || !(person.confidence >= MIN_PERSON_CONFIDENCE)) continue;
    const box = person.bbox;
    if (!box || ![box.x1, box.y1, box.x2, box.y2].every(Number.isFinite) || box.y2 <= box.y1) continue;
    if (overlapShare(person, frame.persons) > MAX_FOREGROUND_OVERLAP) continue;
    const ground = groundPointOf(person);
    if (!Number.isFinite(ground.x) || !Number.isFinite(ground.y)) continue;
    out.push({ t: frame.timestamp, x: ground.x, y: ground.y, height: box.y2 - box.y1 });
  }
  return out;
}

function smoothRun(run: ImageObservation[]): ImageObservation[] {
  if (run.length < 3) return run;
  const med = (values: number[], i: number) => {
    const window = values.slice(Math.max(0, i - 1), Math.min(values.length, i + 2));
    return median(window);
  };
  const xs = run.map((p) => p.x);
  const ys = run.map((p) => p.y);
  const mx = xs.map((_, i) => (i === 0 || i === xs.length - 1 ? xs[i] : med(xs, i)));
  const my = ys.map((_, i) => (i === 0 || i === ys.length - 1 ? ys[i] : med(ys, i)));
  const kernel = [1, 4, 6, 4, 1];
  const smooth = (values: number[], i: number) => {
    // 对称窗口：靠边时缩小半径，保证零相位、端点不动。
    const radius = Math.min(2, i, values.length - 1 - i);
    if (radius === 0) return values[i];
    const weights = radius === 2 ? kernel : [1, 2, 1];
    let sum = 0;
    let total = 0;
    for (let k = -radius; k <= radius; k += 1) { sum += values[i + k] * weights[k + radius]; total += weights[k + radius]; }
    return sum / total;
  };
  return run.map((point, i) => ({ ...point, x: smooth(mx, i), y: smooth(my, i) }));
}

/** 清洗一个人一段的画面轨迹：去蹲跳、按步速去尖刺 / 切串号、对称平滑。 */
export function cleanImageTrack(observations: ImageObservation[], step: number): CleanedImageTrack {
  const empty: CleanedImageTrack = { kept: [], suspectSpans: [], spikeTimes: [], refHeight: 0 };
  if (observations.length === 0) return empty;
  const refHeight = median(observations.map((o) => o.height));
  // 蹲下 / 起跳：框明显变矮、脚点突然往上跳。
  const steady = observations.filter((o, i) => {
    if (o.height >= CROUCH_RATIO * refHeight) return true;
    const near = observations.slice(Math.max(0, i - 3), i + 4).filter((_, k) => k !== Math.min(3, i)).map((p) => p.y);
    return !(near.length > 0 && o.y < median(near) - CROUCH_JUMP * refHeight);
  });
  if (steady.length === 0) return { ...empty, refHeight };
  // 按步速切段。
  const pieces: ImageObservation[][] = [[steady[0]]];
  for (let i = 1; i < steady.length; i += 1) {
    const a = steady[i - 1];
    const b = steady[i];
    const dt = Math.max(step, b.t - a.t);
    const limit = (JUMP_SPEED_BODY_PER_SECOND * dt + JUMP_SLACK_BODY) * refHeight;
    if (Math.hypot(b.x - a.x, b.y - a.y) > limit) pieces.push([]);
    pieces[pieces.length - 1].push(b);
  }
  // 挑一串前后接得上的段，帧数最多（动态规划，段数很少）。
  const joins = (a: ImageObservation[], b: ImageObservation[]) => {
    const end = a[a.length - 1];
    const start = b[0];
    const dt = Math.max(step, start.t - end.t);
    return Math.hypot(start.x - end.x, start.y - end.y) <= (MAX_SPEED_BODY_PER_SECOND * dt + JOIN_SLACK_BODY) * refHeight;
  };
  const best = pieces.map((piece) => piece.length);
  const prev = pieces.map(() => -1);
  for (let j = 0; j < pieces.length; j += 1) {
    for (let i = 0; i < j; i += 1) {
      if (joins(pieces[i], pieces[j]) && best[i] + pieces[j].length > best[j]) {
        best[j] = best[i] + pieces[j].length;
        prev[j] = i;
      }
    }
  }
  let last = 0;
  best.forEach((value, index) => { if (value > best[last]) last = index; });
  const chosen = new Set<number>();
  for (let k = last; k >= 0; k = prev[k]) chosen.add(k);
  const kept: ImageObservation[] = [];
  const suspectSpans: Array<{ start: number; end: number }> = [];
  const spikeTimes: number[] = [];
  pieces.forEach((piece, index) => {
    if (chosen.has(index)) { kept.push(...piece); return; }
    if (piece.length <= SPIKE_MAX_FRAMES) spikeTimes.push(...piece.map((p) => p.t));
    else suspectSpans.push({ start: piece[0].t, end: piece[piece.length - 1].t });
  });
  // 每一段连续的点各自平滑（洞两边不互相拖）。
  const runs: ImageObservation[][] = [];
  for (const point of kept) {
    const run = runs[runs.length - 1];
    if (run && point.t - run[run.length - 1].t <= 1.5 * step) run.push(point);
    else runs.push([point]);
  }
  return { kept: runs.flatMap(smoothRun), suspectSpans, spikeTimes, refHeight };
}

/* ─── 舞台坐标、补洞、接端点 ─────────────────────────────── */

type Knot = { t: number; x: number; y: number };

function hermite(a: Knot, b: Knot, ta: { x: number; y: number }, tb: { x: number; y: number }, t: number): { x: number; y: number } {
  const span = b.t - a.t;
  const s = (t - a.t) / span;
  const h00 = 2 * s ** 3 - 3 * s ** 2 + 1;
  const h10 = s ** 3 - 2 * s ** 2 + s;
  const h01 = -2 * s ** 3 + 3 * s ** 2;
  const h11 = s ** 3 - s ** 2;
  return {
    x: h00 * a.x + h10 * span * ta.x + h01 * b.x + h11 * span * tb.x,
    y: h00 * a.y + h10 * span * ta.y + h01 * b.y + h11 * span * tb.y,
  };
}

const smoothstep = (k: number) => k * k * (3 - 2 * k);

function velocityAt(knots: Knot[], index: number, toward: -1 | 1): { x: number; y: number } {
  // 洞口一侧的速度（用洞外那一侧的相邻点），洞口另一侧没有点时为 0。
  const other = knots[index - toward];
  const here = knots[index];
  if (!other || Math.abs(here.t - other.t) < 1e-9 || Math.abs(here.t - other.t) > 0.35) return { x: 0, y: 0 };
  return { x: (here.x - other.x) / (here.t - other.t), y: (here.y - other.y) / (here.t - other.t) };
}

export interface BuildTrajectoriesOptions {
  /** 端点用原始站位（rawDancers）而不是标准队形。 */
  useRaw?: boolean;
  /** 地面估计（缺省：没有手动校准时从逐帧估计；传 null 表示不估、按画面比例）。 */
  ground?: GroundPlane | null;
}

function positionOf(formation: Formation, id: number, useRaw: boolean): FormationDancer | undefined {
  const list = useRaw ? (formation.rawDancers ?? formation.dancers) : formation.dancers;
  return list.find((dancer) => dancer.id === id);
}

function linearPath(t0: number, t1: number, start: { x: number; y: number }, end: { x: number; y: number }): TrajectoryPath {
  return {
    points: [{ t: t0, x: start.x, y: start.y, kind: "filled" }, { t: t1, x: end.x, y: end.y, kind: "filled" }],
    fallback: "linear",
    start: { x: start.x, y: start.y },
    end: { x: end.x, y: end.y },
  };
}

/** 一个人一段过渡的轨迹（已接到起点 start、终点 end）。 */
export function dancerTrajectory(
  frames: NativePoseFrameDetection[],
  dancerId: number,
  t0: number,
  t1: number,
  step: number,
  toStage: (x: number, y: number, frame: { width: number; height: number }) => { x: number; y: number },
  imageSize: { width: number; height: number },
  rawStart: { x: number; y: number },
  rawEnd: { x: number; y: number },
  start: { x: number; y: number },
  end: { x: number; y: number },
  /** 舞台上一个人高多少格（地面估计的 unitsPerBody；没有时 16）：舞台坐标里再按步速去一次尖刺用。 */
  bodyUnits = STAGE_BODY_UNITS,
): TrajectoryPath {
  const total = Math.max(1, Math.round((t1 - t0) / step) + 1);
  const cleaned = cleanImageTrack(observationsOf(frames, dancerId, t0, t1), step);
  // 换成舞台坐标后再按步速清一次：站在后面的人，画面里几像素的抖动（蹲下、框底跳）在舞台上会被透视放大成十几格。
  const onStage = cleanImageTrack(
    cleaned.kept.map((o) => ({ t: o.t, ...toStage(o.x, o.y, imageSize), height: bodyUnits })), step);
  const suspectSpans = [...cleaned.suspectSpans, ...onStage.suspectSpans];
  const seenShare = onStage.kept.length / total;
  const suspectFrames = suspectSpans.reduce((sum, span) => sum + Math.round((span.end - span.start) / step) + 1, 0);
  if (seenShare < MIN_SEEN_SHARE || (total - suspectFrames) / total < MIN_TRUSTED_SHARE) return linearPath(t0, t1, start, end);
  // 舞台坐标的「节点」：看到的点 + 两端。两端 1 秒内看得到人时从看到的第一个 / 最后一个点出发（端点偏差交给分摊）；
  // 更久看不到时用原始站位顶上、按洞补。
  const knots: Array<Knot & { seen: boolean }> = onStage.kept.map((o) => ({ t: o.t, x: o.x, y: o.y, seen: true }));
  if (knots.length === 0) return linearPath(t0, t1, start, end);
  const first = knots[0];
  if (first.t > t0 + step / 2) {
    knots.unshift(first.t - t0 <= SMOOTH_HOLE_SECONDS ? { t: t0, x: first.x, y: first.y, seen: false } : { t: t0, x: rawStart.x, y: rawStart.y, seen: false });
  }
  const lastKnot = knots[knots.length - 1];
  if (lastKnot.t < t1 - step / 2) {
    knots.push(t1 - lastKnot.t <= SMOOTH_HOLE_SECONDS ? { t: t1, x: lastKnot.x, y: lastKnot.y, seen: false } : { t: t1, x: rawEnd.x, y: rawEnd.y, seen: false });
  }
  const inSuspect = (t: number) => suspectSpans.some((span) => t >= span.start - step / 2 && t <= span.end + step / 2);
  const points: TrajectoryPoint[] = [];
  for (let k = 0; k < knots.length; k += 1) {
    const knot = knots[k];
    points.push({ t: knot.t, x: knot.x, y: knot.y, kind: knot.seen ? "seen" : "filled" });
    const next = knots[k + 1];
    if (!next) break;
    const gap = next.t - knot.t;
    if (gap <= 1.5 * step) continue;
    if (gap > LINEAR_HOLE_SECONDS + 1e-6) return linearPath(t0, t1, start, end);
    const suspect = inSuspect((knot.t + next.t) / 2);
    const va = velocityAt(knots, k, 1);
    const vb = velocityAt(knots, k + 1, -1);
    for (let t = knot.t + step; t < next.t - step / 2; t += step) {
      const tt = Math.round(t * 1000) / 1000;
      let p: { x: number; y: number };
      if (!suspect && gap <= SMOOTH_HOLE_SECONDS + 1e-6) p = hermite(knot, next, va, vb, tt);
      else {
        const k2 = suspect ? (tt - knot.t) / gap : smoothstep((tt - knot.t) / gap);
        p = { x: knot.x + (next.x - knot.x) * k2, y: knot.y + (next.y - knot.y) * k2 };
      }
      points.push({ t: tt, x: p.x, y: p.y, kind: suspect ? "suspect" : "filled" });
    }
  }
  return anchoredPath({ points, start: { x: points[0].x, y: points[0].y }, end: { x: points[points.length - 1].x, y: points[points.length - 1].y } }, start, end);
}

/**
 * 把轨迹的起点 / 终点挪到新的 from / to：偏差沿时间线性分摊（u = 0 时全给起点，u = 1 时全给终点），中间的弯不变。
 * 偏差超过 MAX_ENDPOINT_SHIFT 时退回直线。
 */
export function anchoredPath(path: TrajectoryPath, from: { x: number; y: number }, to: { x: number; y: number }): TrajectoryPath {
  const points = path.points;
  if (points.length === 0) return path;
  const t0 = points[0].t;
  const t1 = points[points.length - 1].t;
  if (path.fallback) return linearPath(t0, t1, from, to);
  const d0 = { x: from.x - path.start.x, y: from.y - path.start.y };
  const d1 = { x: to.x - path.end.x, y: to.y - path.end.y };
  if (Math.hypot(d0.x, d0.y) > MAX_ENDPOINT_SHIFT || Math.hypot(d1.x, d1.y) > MAX_ENDPOINT_SHIFT) return linearPath(t0, t1, from, to);
  const span = t1 - t0;
  const moved = points.map((point, index) => {
    if (index === 0) return { ...point, x: from.x, y: from.y };
    if (index === points.length - 1) return { ...point, x: to.x, y: to.y };
    const u = span > 0 ? (point.t - t0) / span : 0;
    return {
      ...point,
      x: round2(clamp100(point.x + (1 - u) * d0.x + u * d1.x)),
      y: round2(clamp100(point.y + (1 - u) * d0.y + u * d1.y)),
    };
  });
  return { points: moved, start: { x: from.x, y: from.y }, end: { x: to.x, y: to.y } };
}

/** 轨迹在时刻 t 的位置（相邻两点线性插值；超出范围取端点）。 */
export function samplePath(path: TrajectoryPath, t: number): { x: number; y: number } {
  const points = path.points;
  if (points.length === 0) return { x: path.start.x, y: path.start.y };
  if (t <= points[0].t) return { x: points[0].x, y: points[0].y };
  const last = points[points.length - 1];
  if (t >= last.t) return { x: last.x, y: last.y };
  let lo = 0;
  let hi = points.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (points[mid].t <= t) lo = mid; else hi = mid;
  }
  const a = points[lo];
  const b = points[hi];
  const k = b.t > a.t ? (t - a.t) / (b.t - a.t) : 0;
  return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
}

/** 轨迹的起止时刻。 */
export function pathSpan(path: TrajectoryPath): { start: number; end: number } {
  return { start: path.points[0]?.t ?? 0, end: path.points[path.points.length - 1]?.t ?? 0 };
}

/** 一段过渡里有没有可用（不是全部退回直线）的轨迹。 */
export function hasUsableTrajectory(paths: ReadonlyMap<number, TrajectoryPath> | undefined): boolean {
  if (!paths) return false;
  for (const path of paths.values()) if (!path.fallback && path.points.length >= 2) return true;
  return false;
}

/**
 * 全曲的真实轨迹：formations 按时间排序，相邻两个都有识别出来的站定段（站定段包含队形时刻，与时间线同一规则）才算。
 * 手工项目（没有逐帧数据或站定段）返回空表，时间线照旧直线。
 */
export function buildTrajectories(
  run: Pick<AutoFormationAnalysisRun, "frames" | "segments" | "sampleFps">,
  formations: Formation[],
  calibration: StageCalibration | null,
  options: BuildTrajectoriesOptions = {},
): TrajectoryMap {
  const out: TrajectoryMap = new Map();
  const frames = Array.isArray(run.frames) ? [...run.frames].sort((a, b) => a.timestamp - b.timestamp) : [];
  if (frames.length < 2 || formations.length < 2) return out;
  const step = 1 / (run.sampleFps > 0 ? run.sampleFps : 10);
  const spans = new Map((run.segments ?? []).map((segment) => [segment.linkedFormationId, segment]));
  const ordered = formations.filter((formation) => Number.isFinite(formation.videoTime)).sort((a, b) => a.videoTime - b.videoTime);
  const ground = options.ground !== undefined ? options.ground
    : calibration?.calibrated ? null : estimateGroundPlane(frames);
  const toStage = (x: number, y: number, size: { width: number; height: number }) => {
    const p = ground ? groundToStage(ground, x, y, size.height) : videoToStagePoint(x, y, size.width, size.height, calibration);
    return { x: clamp100(p.x), y: clamp100(p.y) };
  };
  const imageSize = frames[0].imageSize;
  const bodyUnits = ground?.unitsPerBody && ground.unitsPerBody > 0 ? ground.unitsPerBody : STAGE_BODY_UNITS;
  const useRaw = options.useRaw === true;
  const holdOf = (formation: Formation) => {
    const span = spans.get(formation.formationId);
    return span && Number.isFinite(span.startTime) && Number.isFinite(span.endTime) &&
      span.startTime <= formation.videoTime + 1e-6 && span.endTime >= formation.videoTime - 1e-6 ? span : null;
  };
  for (let i = 1; i < ordered.length; i += 1) {
    const from = ordered[i - 1];
    const to = ordered[i];
    const a = holdOf(from);
    const b = holdOf(to);
    if (!a || !b) continue;
    const t0 = a.endTime;
    const t1 = b.startTime;
    if (!(t1 - t0 >= 2 * step)) continue;
    // 只取这段（前后各多一帧）的帧，省得每个人都扫全曲。
    const lo = lowerBound(frames, t0 - step);
    const hi = lowerBound(frames, t1 + step + 1e-6);
    const window = frames.slice(lo, hi);
    const paths = new Map<number, TrajectoryPath>();
    for (const dancer of to.dancers) {
      const startStd = positionOf(from, dancer.id, useRaw);
      const endStd = positionOf(to, dancer.id, useRaw);
      const rawStart = positionOf(from, dancer.id, true);
      const rawEnd = positionOf(to, dancer.id, true);
      if (!startStd || !endStd || !rawStart || !rawEnd) continue;
      paths.set(dancer.id, dancerTrajectory(window, dancer.id, t0, t1, step, toStage, imageSize, rawStart, rawEnd, startStd, endStd, bodyUnits));
    }
    out.set(transitionKey(from.formationId, to.formationId), paths);
  }
  return out;
}

function lowerBound(frames: NativePoseFrameDetection[], time: number): number {
  let lo = 0;
  let hi = frames.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (frames[mid].timestamp < time) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/** 镜像看：轨迹 x 翻转（x → 100 − x）。不翻时原样返回同一张表。 */
export function mirrorTrajectories(map: TrajectoryMap, mirrored: boolean): TrajectoryMap {
  if (!mirrored) return map;
  const flip = <P extends { x: number; y: number }>(point: P): P => ({ ...point, x: 100 - point.x });
  const out: TrajectoryMap = new Map();
  for (const [key, paths] of map) {
    out.set(key, new Map([...paths].map(([id, path]) => [id, {
      ...path, points: path.points.map(flip), start: flip(path.start), end: flip(path.end),
    }])));
  }
  return out;
}
