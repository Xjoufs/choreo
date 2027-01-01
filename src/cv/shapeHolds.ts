/**
 * 形状队形标记（D10o，由 D10n2 的形状队形补充层改造）：队形由舞者之间的相对站位定义，跳、律动、整体一起移动时队形都没有消失。
 * 主分段的站定判断按净速收卡（NET_SPEED_LIMIT 不放宽），这类段落进卡与卡之间的空档。这里在空档里按「相对站位稳定」再找一次，
 * 但**默认不出卡**：只返回标记（ShapeFormationHint），时间轴上画成虚线块；用户点选并确认后才由 promoteShapeHint 升成正式卡。
 *
 * 标记不存盘，每次从逐帧结果、现有站定段、删段、对调记录现算（纯函数，不改 run）：
 * - 默认态（不点标记）的卡、段、过渡、路线、待确认数、存档、pipelineSnapshot 与没有这一层时逐字节相同；
 * - 升卡后新段占住这一段，标记自然消失；撤销后段没了，标记自然回来；删掉升出的卡记入 removedSpans，标记不再出现。
 *
 * 1. 逐帧站位：框来源随人走（person.boxSource，D10x/D10y）并统一走 cv/slotOccupancy：
 *    - 已确认身份（置信 1、跟踪中、不待复核）且通过 isOwnMeasuredPerson（boxSource === "own" 且非零非退化框、非原点脚点、非同帧重复框）
 *      的人作为实名证据（conf = true）；
 *    - boxSource === "borrowed" 只按框接续 0.5 秒内某号最后已知站位（loose，conf = false），永不据此给号；
 *    - 缺失或非法 boxSource（旧档、外部档、损坏）若几何有效且非同帧重复框，仍以 conf = false 参与形状几何（出匿名位 "?"），绝不当实名证据。
 *    用户删过卡的时段（resolveRemovedSpans）当屏障。
 * 2. 形状残差：两组站位取共同号（≥ max(2, ⌈K/2⌉)），各减共同号质心（只扣整体平移），残差 = 各人位置差的平均值。
 * 3. 分段：段首 ≤ 5 个有效帧的逐号中位站位为参照，往后逐帧比残差（平均 ≤ SAME_FORMATION_DISTANCE、单人 ≤ 0.5 人高、不换序）。
 *    只有缺采（没帧、人不够、比不了）才可跨过，最长 0.5 秒；看得见但站位不同的帧连续 2 帧就断开（短暂离队再归位不被桥接吞掉，R5），
 *    跨过的空当里有删段（不论删段里有没有采样帧）也断开（R6）。段长 ≥ 1 秒；首尾偏离段中位形状的帧剪掉；
 *    段内前/中/后三分之一两两比较并查单人单向漂移，持续变化的是过渡，不出标记。
 * 4. 合并：相邻两段间隔 ≤ 2 秒、形状同、中间没有删段（含无帧删段，R6）、没有看得见的不同站位 → 一段。
 * 5. 只标空档：与现有站定段有任何接触的不要；落在 / 跨过删段、对调过编号的时段不标。与相邻卡站位相同的不标（并进原有卡）。
 * 6. 标记内容：代表帧 = 段内与段中位形状残差最小的帧；段内出现不到一半的人留空；代表帧有实框确认、且确认帧 ≥ 标记起止内
 *    **全部采样帧**（缺人、借框、松接、没人的帧都算分母，R1）一半的人用号，其余出匿名位。
 *    站位 = 代表时刻 ±0.25 秒内各帧扣整体平移对齐到代表帧后的中位数。
 * 不按片名、人数、时刻区别对待；全部阈值沿用 D10n2 在开发片上定下的常量。
 */
import type { StageCalibration } from "../types";
import type { Formation, FormationDancer, FormationReviewReason } from "../types/formation";
import type { AutoFormationAnalysisRun as Run, AutoFormationSegment as Segment, FormationTransition,
  NativePoseFrameDetection as Frame, NativePosePerson as Person, ShapeFormationHint } from "../types/nativePose";
import { availableFormationId, FORMATION_MIN_GAP } from "../utils/addFormation";
import { median } from "../utils/collections";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { videoToStagePoint } from "../utils/stageCoords";
import { buildFormationTransitions } from "./autoFormationAnalysis";
import { regularizeFormation } from "./formationShape";
import { estimateGroundPlane, groundToStage, type GroundPlane } from "./groundPlane";
import { ADJACENT_FORMATION_DISTANCE, DEPTH_WEIGHT, ORDER_MARGIN, SAME_FORMATION_DISTANCE, referenceHeights, smoothFootPoints } from "./holdSegmentation";
import { hasDuplicatePersonBBox, hasValidPersonGeometry, isShapeCardId, observationFor, resolveRemovedSpans, SHAPE_CARD_ID_PREFIX, SHAPE_SCOPE, usableShapeGeometry } from "./slotOccupancy";

export { isShapeCardId };

/** 形状队形的最短时长（秒）。 */
const SHAPE_HOLD_MIN_SECONDS = 1;
/** 缺采可跨过的最长时长；未确认的人接续最近已知站位的最长间隔（同 CORE_BRIDGE_MAX_SECONDS）。 */
const SHAPE_HOLD_BRIDGE_SECONDS = 0.5;
/** 未确认的人接续最近已知站位的代价上限（同 unidentifiedHolds 的 matchPlaces）；另一号 / 另一框的代价在 1.2 倍以内算争不清，不接。 */
const SHAPE_HOLD_LINK_COST = 0.35;
const SHAPE_HOLD_LINK_RIVAL = 1.2;
/** 相邻两段 / 两卡最多隔这么多秒才比是不是同一队形（同 MERGE_GAP_SECONDS）。 */
const SHAPE_HOLD_MERGE_GAP_SECONDS = 2;
/** 段首参照取前几帧。 */
const SHAPE_HOLD_REFERENCE_FRAMES = 5;
/** 比较两卡站位时取代表时刻前后这么多秒内的观测。 */
const SHAPE_HOLD_NEIGHBOUR_SECONDS = 0.55;
/** 单人扣整体平移后离参照 / 段内前后各三分之一的站位最多差这么多人高。 */
const SHAPE_HOLD_PERSON_MAX = 0.5;
/** 段内前、中、后三分之一的形状两两比较，平均差超过同一队形的门槛就是在持续变化（过渡）。 */
const SHAPE_HOLD_STEADY_MEAN = SAME_FORMATION_DISTANCE;
/** 单人在段内单向漂移且首尾差到这么多人高，也算持续换位 / 换排（过渡）。 */
const SHAPE_HOLD_DRIFT_PERSON = 0.2;
/** 两人前后差在这以内算同排，超过两倍算分排（人高 × DEPTH_WEIGHT 单位）。 */
const SHAPE_HOLD_ROW_MARGIN = 0.1;
/** 卡面站位取代表时刻前后这么多秒内（扣整体平移对齐到代表帧）的中位数。 */
const SHAPE_HOLD_CARD_SECONDS = 0.25;
/** R5：看得见但站位不同的帧连续这么多帧就断开（单帧当噪声跨过）。 */
const SHAPE_HOLD_OFF_FRAMES = 2;
/** 时间轴上最多标这么多条（按 confidence 从高到低；不占 maxFormations）。 */
const SHAPE_HINT_DISPLAY_MAX = 30;

const EPS = 1e-6;


interface Spot { px: number; py: number; h: number; conf: boolean; rx: number; ry: number; x: number; y: number; person: Person }
interface FramePlaces { t: number; frame: Frame; pos: Map<number, Spot>; barrier: boolean }
type Layout = Map<number, { x: number; y: number }>;
interface Residual { res: number; max: number; ca: { x: number; y: number }; cb: { x: number; y: number } }
interface ShapeSegment { idx: number[]; start: number; end: number; M: Layout }
interface Candidate { idx: number[]; rep: number; start: number; end: number; t: number; base?: boolean }
interface Span { start: number; end: number }

/** 身份已确认（置信 1、跟踪中、不待复核）。 */
const identified = (p: Person) => (p.targetDancerId ?? 0) > 0 && (p.identityConfidence ?? 0) >= 1 - 1e-9 &&
  p.trackingState === "tracked" && !p.needsReview;

/**
 * D10x/D10y：框的来源与测量有效性统一由 cv/slotOccupancy 裁决：
 * - "own" 且测量有效（非零非退化框、非原点脚点、非同帧重复框）：参与形状几何且可作实名证据（conf: true）；
 * - "borrowed"：明确借框，只走 loose 续接，绝不当实名证据；
 * - 缺失或非法（旧档、外部档、损坏）：若测量几何有效且非重复框，仍按匿名位参与形状几何（conf: false），绝不当实名证据。
 */
const geometryBox = (p: Person, frame: Frame): boolean => usableShapeGeometry(p, frame);

function framePlaces(sorted: Frame[], barrier: (t: number) => boolean): FramePlaces[] {
  const smoothed = smoothFootPoints(sorted);
  const tall = referenceHeights(sorted);
  const last = new Map<number, { t: number; x: number; y: number; h: number }>();
  const direct = (p: Person, frame: Frame) => identified(p) && geometryBox(p, frame);
  return sorted.map((frame) => {
    const pos = new Map<number, Spot>();
    if (barrier(frame.timestamp)) { last.clear(); return { t: frame.timestamp, frame, pos, barrier: true }; }
    const sm = smoothed.get(frame), th = tall.get(frame);
    const foot = (p: Person) => (p.targetDancerId !== undefined ? sm?.get(p.targetDancerId) : undefined) ?? p.footPoint;
    const heightOf = (p: Person) => th?.get(p.targetDancerId!) ?? (p.bbox.y2 - p.bbox.y1);
    for (const p of frame.persons) {
      if (!direct(p, frame) || pos.has(p.targetDancerId!)) continue;
      const q = foot(p);
      pos.set(p.targetDancerId!, { px: q.x, py: q.y, h: heightOf(p), conf: observationFor(SHAPE_SCOPE, frame, p).named, rx: p.footPoint.x, ry: p.footPoint.y, x: 0, y: 0, person: p });
    }
    // 借框、弱号、lost、无号：只按有效几何框接续最近已知站位，只作几何参考，不赋号（出标记时至多生成带 fromDancerId 的匿名占位）。
    const loose = frame.persons.filter((p) => !direct(p, frame) && hasValidPersonGeometry(p) && !hasDuplicatePersonBBox(p, frame.persons));
    const cands: Array<{ p: Person; id: number; c: number; q: { x: number; y: number } }> = [];
    for (const p of loose) {
      const q = (p.targetDancerId !== undefined && p.targetDancerId > 0 ? sm?.get(p.targetDancerId) : undefined) ?? p.footPoint;
      for (const [id, l] of last) {
        if (pos.has(id) || frame.timestamp - l.t > SHAPE_HOLD_BRIDGE_SECONDS + EPS) continue;
        const c = Math.hypot(q.x - l.x, 3 * (q.y - l.y)) / l.h;
        if (c <= SHAPE_HOLD_LINK_COST) cands.push({ p, id, c, q });
      }
    }
    cands.sort((a, b) => a.c - b.c);
    const used = new Set<Person>();
    for (const c of cands) {
      if (used.has(c.p) || pos.has(c.id)) continue;
      if (cands.some((o) => o !== c && !used.has(o.p) && !pos.has(o.id) && ((o.id === c.id && o.p !== c.p) || (o.p === c.p && o.id !== c.id)) &&
        o.c <= c.c * SHAPE_HOLD_LINK_RIVAL)) continue;
      used.add(c.p);
      pos.set(c.id, { px: c.q.x, py: c.q.y, h: last.get(c.id)!.h, conf: false, rx: c.p.footPoint.x, ry: c.p.footPoint.y, x: 0, y: 0, person: c.p });
    }
    for (const [id, v] of pos) last.set(id, { t: frame.timestamp, x: v.px, y: v.py, h: v.h });
    const H = pos.size ? median([...pos.values()].map((v) => v.h)) : NaN;
    for (const v of pos.values()) { v.x = v.px / H; v.y = DEPTH_WEIGHT * v.py / H; }
    return { t: frame.timestamp, frame, pos, barrier: false };
  });
}

/** 只扣整体平移的形状残差（平均与单人最大）；共同号不够返回 null。 */
function shapeResidual(a: Layout, b: Layout, minIds: number): Residual | null {
  const ids = [...a.keys()].filter((id) => b.has(id));
  if (ids.length < minIds) return null;
  const n = ids.length;
  let ax = 0, ay = 0, bx = 0, by = 0;
  for (const id of ids) { ax += a.get(id)!.x; ay += a.get(id)!.y; bx += b.get(id)!.x; by += b.get(id)!.y; }
  ax /= n; ay /= n; bx /= n; by /= n;
  let sum = 0, max = 0;
  for (const id of ids) {
    const d = Math.hypot((a.get(id)!.x - ax) - (b.get(id)!.x - bx), (a.get(id)!.y - ay) - (b.get(id)!.y - by));
    sum += d; max = Math.max(max, d);
  }
  return { res: sum / n, max, ca: { x: ax, y: ay }, cb: { x: bx, y: by } };
}

function medianLayout(list: Layout[]): Layout {
  const acc = new Map<number, { x: number[]; y: number[] }>();
  for (const m of list) for (const [id, v] of m) {
    const a = acc.get(id) ?? { x: [], y: [] };
    a.x.push(v.x); a.y.push(v.y); acc.set(id, a);
  }
  const out: Layout = new Map();
  for (const [id, a] of acc) out.set(id, { x: median(a.x), y: median(a.y) });
  return out;
}

function alignTo(pos: Layout, ref: Layout, minIds: number): Layout | null {
  const r = shapeResidual(pos, ref, minIds);
  if (!r) return null;
  const m: Layout = new Map();
  for (const [id, v] of pos) m.set(id, { x: v.x - r.ca.x + r.cb.x, y: v.y - r.ca.y + r.cb.y });
  return m;
}

function orderSwapped(a: Layout, b: Layout): boolean {
  const ids = [...a.keys()].filter((id) => b.has(id));
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const d0 = a.get(ids[i])!.x - a.get(ids[j])!.x, d1 = b.get(ids[i])!.x - b.get(ids[j])!.x;
    if (Math.abs(d0) > ORDER_MARGIN && Math.abs(d1) > ORDER_MARGIN && d0 * d1 < 0) return true;
  }
  return false;
}

/** 排结构：两人由同排变成分前后（或反过来）、前后互换。 */
function rowsChanged(a: Layout, b: Layout): boolean {
  const ids = [...a.keys()].filter((id) => b.has(id));
  const m = SHAPE_HOLD_ROW_MARGIN;
  for (let i = 0; i < ids.length; i++) for (let j = i + 1; j < ids.length; j++) {
    const d0 = a.get(ids[i])!.y - a.get(ids[j])!.y, d1 = b.get(ids[i])!.y - b.get(ids[j])!.y;
    if ((Math.abs(d0) < m && Math.abs(d1) > 2 * m) || (Math.abs(d1) < m && Math.abs(d0) > 2 * m) ||
      (d0 * d1 < 0 && Math.min(Math.abs(d0), Math.abs(d1)) > m)) return true;
  }
  return false;
}

function sameShape(pos: Layout, ref: Layout, minIds: number): Residual | null {
  const r = shapeResidual(pos, ref, minIds);
  return r && r.res <= SAME_FORMATION_DISTANCE && r.max <= SHAPE_HOLD_PERSON_MAX && !orderSwapped(pos, ref) ? r : null;
}

/** 看得见（人够、能和参照比）但站位不同：离队、走位。缺采（没人、人不够）不算。 */
const observedOff = (pos: Layout, ref: Layout, minIds: number) =>
  pos.size >= minIds && !!shapeResidual(pos, ref, minIds) && !sameShape(pos, ref, minIds);

function steadyThroughout(kept: number[], fp: FramePlaces[], ref: Layout, minIds: number): boolean {
  const n = kept.length;
  if (n < 3) return true;
  const part = (a: number, b: number) => medianLayout(kept.slice(a, Math.max(a + 1, b))
    .map((k) => alignTo(fp[k].pos, ref, minIds)).filter((m): m is Layout => !!m));
  const parts = [part(0, Math.ceil(n / 3)), part(Math.floor(n / 3), Math.ceil(2 * n / 3)), part(Math.floor(2 * n / 3), n)];
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
    const r = shapeResidual(parts[i], parts[j], minIds);
    if (r && (r.res > SHAPE_HOLD_STEADY_MEAN || r.max > SHAPE_HOLD_PERSON_MAX)) return false;
    if (rowsChanged(parts[i], parts[j]) || orderSwapped(parts[i], parts[j])) return false;
  }
  const [head, mid, tail] = parts;
  const ids = [...head.keys()].filter((id) => mid.has(id) && tail.has(id));
  if (ids.length < minIds) return true;
  const centre = (m: Layout) => ({ x: ids.reduce((sum, id) => sum + m.get(id)!.x, 0) / ids.length, y: ids.reduce((sum, id) => sum + m.get(id)!.y, 0) / ids.length });
  const [ch, cm, ct] = [centre(head), centre(mid), centre(tail)];
  const gap = (a: Layout, ca: { x: number; y: number }, b: Layout, cb: { x: number; y: number }, id: number) =>
    Math.hypot((a.get(id)!.x - ca.x) - (b.get(id)!.x - cb.x), (a.get(id)!.y - ca.y) - (b.get(id)!.y - cb.y));
  for (const id of ids) {
    const ht = gap(head, ch, tail, ct, id), hm = gap(head, ch, mid, cm, id), mt = gap(mid, cm, tail, ct, id);
    if (ht >= SHAPE_HOLD_DRIFT_PERSON && Math.min(hm, mt) >= 0.25 * ht && hm + mt <= 1.35 * ht) return false;
  }
  return true;
}

/** R6：from 与 to 之间（开区间）有删段，不论删段里有没有采样帧。 */
const removedBetween = (removed: readonly Span[], from: number, to: number) =>
  removed.some((r) => r.end > from + EPS && r.start < to - EPS);

function segmentPlaces(fp: FramePlaces[], minIds: number, removed: readonly Span[]): ShapeSegment[] {
  const segs: ShapeSegment[] = [];
  let i = 0;
  while (i < fp.length) {
    if (fp[i].pos.size < minIds) { i++; continue; }
    const refSamples = new Map<number, Array<{ x: number; y: number }>>();
    const addRef = (id: number, x: number, y: number) => {
      const a = refSamples.get(id) ?? [];
      if (a.length < SHAPE_HOLD_REFERENCE_FRAMES) a.push({ x, y });
      refSamples.set(id, a);
    };
    const refLayout = (): Layout => {
      const m: Layout = new Map();
      for (const [id, a] of refSamples) m.set(id, { x: median(a.map((v) => v.x)), y: median(a.map((v) => v.y)) });
      return m;
    };
    for (const [id, v] of fp[i].pos) addRef(id, v.x, v.y);
    let ref = refLayout();
    let lastGood = i, refCount = 1, off = 0;
    const good = [i];
    for (let j = i + 1; j < fp.length; j++) {
      if (fp[j].barrier || fp[j].t - fp[lastGood].t > SHAPE_HOLD_BRIDGE_SECONDS + EPS) break;
      // R6：上一个合格帧和这一帧之间夹着删段（哪怕那里一帧都没有），不跨过去。
      if (removedBetween(removed, fp[lastGood].t, fp[j].t)) break;
      const r = sameShape(fp[j].pos, ref, minIds);
      if (!r) {
        // R5：看得见的不同站位连续 2 帧就断开；单帧当噪声，缺采照旧可跨（仍受 0.5 秒上限）。
        if (observedOff(fp[j].pos, ref, minIds)) { if (++off >= SHAPE_HOLD_OFF_FRAMES) break; }
        continue;
      }
      off = 0;
      good.push(j); lastGood = j;
      for (const [id, v] of fp[j].pos) {
        if (!refSamples.has(id) || (refCount < SHAPE_HOLD_REFERENCE_FRAMES && refSamples.get(id)!.length < SHAPE_HOLD_REFERENCE_FRAMES)) {
          addRef(id, v.x - r.ca.x + r.cb.x, v.y - r.ca.y + r.cb.y);
        }
      }
      if (refCount < SHAPE_HOLD_REFERENCE_FRAMES) refCount++;
      ref = refLayout();
    }
    const aligned = (list: number[]) => list.map((k) => alignTo(fp[k].pos, ref, minIds)).filter((m): m is Layout => !!m);
    const M0 = medianLayout(aligned(good));
    const ok = (k: number) => !!sameShape(fp[k].pos, M0, minIds);
    let a = 0, b = good.length - 1;
    while (a < b && !ok(good[a])) a++;
    while (b > a && !ok(good[b])) b--;
    const kept = good.slice(a, b + 1);
    if (fp[kept[kept.length - 1]].t - fp[kept[0]].t + 1e-9 >= SHAPE_HOLD_MIN_SECONDS && steadyThroughout(kept, fp, ref, minIds)) {
      segs.push({ idx: kept, start: fp[kept[0]].t, end: fp[kept[kept.length - 1]].t, M: medianLayout(aligned(kept)) });
      i = good[good.length - 1] + 1;
    } else i++;
  }
  return segs;
}

/** 两段之间能不能连起来：中间没有删段（R6：含无帧删段）、没有屏障帧、没有看得见但站位不同的帧。 */
function quietBetween(fp: FramePlaces[], from: number, to: number, M: Layout, minIds: number, removed: readonly Span[]): boolean {
  if (removedBetween(removed, from, to)) return false;
  for (const f of fp) {
    if (f.t <= from + EPS || f.t >= to - EPS) continue;
    if (f.barrier) return false;
    if (observedOff(f.pos, M, minIds)) return false;
  }
  return true;
}

function mergeSegments(segs: ShapeSegment[], fp: FramePlaces[], minIds: number, removed: readonly Span[]): ShapeSegment[] {
  const out: ShapeSegment[] = [];
  for (const s of segs) {
    const p = out[out.length - 1];
    if (p && s.start - p.end <= SHAPE_HOLD_MERGE_GAP_SECONDS + EPS) {
      const r = shapeResidual(s.M, p.M, minIds);
      const M = p.idx.length >= s.idx.length ? p.M : s.M;
      if (r && r.res <= SAME_FORMATION_DISTANCE && r.max <= SHAPE_HOLD_PERSON_MAX && !orderSwapped(s.M, p.M) && !rowsChanged(s.M, p.M) &&
        quietBetween(fp, p.end, s.start, M, minIds, removed)) {
        out[out.length - 1] = { idx: [...p.idx, ...s.idx], start: p.start, end: s.end, M };
        continue;
      }
    }
    out.push(s);
  }
  return out;
}

function representative(seg: ShapeSegment, fp: FramePlaces[], minIds: number): number {
  let rep = seg.idx[0], best = Infinity;
  for (const k of seg.idx) {
    const r = shapeResidual(fp[k].pos, seg.M, minIds);
    if (r && r.res < best) { best = r.res; rep = k; }
  }
  return rep;
}

/**
 * 现算这次识别结果里的形状队形标记（按 startTime 升序；纯函数，不改 run）。
 * calibration 只用来把站位换成舞台坐标（与识别同一套）。
 */
/**
 * D11b：形状提示入口总开关。第 3 轮审查未通过，按主人事先定好的兜底关闭“新建形状提示”：
 * 关闭时不计算、不显示提示，也不能点选升卡。已有的形状卡照常读入、显示和播放。代码与测试保留，改成 true 即完整恢复。
 */
export const SHAPE_HINTS_ENABLED = false;
let shapeHintsOn: boolean = SHAPE_HINTS_ENABLED;
/** 当前是否提供形状提示入口。 */
export function shapeHintsEnabled(): boolean {
  return shapeHintsOn;
}
/** 只给测试：在“打开”的条件下跑现有形状测试，跑完恢复 SHAPE_HINTS_ENABLED。 */
export function setShapeHintsEnabledForTests(enabled: boolean): void {
  shapeHintsOn = enabled;
}

export function detectShapeHints(run: Run, calibration: StageCalibration | null): ShapeFormationHint[] {
  if (!shapeHintsEnabled()) return [];
  const count = run.expectedPeople;
  const segments = run.segments ?? [];
  if (!(count >= 2) || !run.frames?.length) return [];
  const minIds = Math.max(2, Math.ceil(count / 2));
  const sorted = [...run.frames].sort((a, b) => a.timestamp - b.timestamp);
  const removed: Span[] = resolveRemovedSpans(run);
  const fp = framePlaces(sorted, (t) => removed.some((r) => t >= r.start - EPS && t <= r.end + EPS));
  const segs = mergeSegments(segmentPlaces(fp, minIds, removed), fp, minIds, removed);
  // 对调过编号的时段（编号是人改的）不凭实测标。
  const swaps = [...(run.identity?.corrections ?? []), ...(run.identity?.scopedSwaps ?? [])]
    .map((c) => ({ start: c.time, end: c.endTime !== undefined && c.endTime > c.time ? c.endTime : Infinity }));
  const touches = (a: Span, from: number, to: number) => Math.min(a.end, to) - Math.max(a.start, from) >= 0;
  const found: Candidate[] = segs
    .filter((s) => !segments.some((b) => touches(s, b.startTime, b.endTime)) && !swaps.some((r) => touches(s, r.start, r.end)) &&
      !removed.some((r) => touches(s, r.start, r.end)))
    .map((s) => { const rep = representative(s, fp, minIds); return { idx: s.idx, rep, start: s.start, end: s.end, t: fp[rep].t }; });
  if (!found.length) return [];

  // 同站位去重：与相邻卡（原有卡或新标记）比不扣平移的逐号站位。
  const layoutOf = (c: Candidate): Layout => {
    const from = Math.max(c.start, c.t - SHAPE_HOLD_NEIGHBOUR_SECONDS), to = Math.min(c.end, c.t + SHAPE_HOLD_NEIGHBOUR_SECONDS);
    const acc = new Map<number, { x: number[]; y: number[] }>();
    for (const f of fp) if (f.t >= from - EPS && f.t <= to + EPS) for (const [id, v] of f.pos) {
      const a = acc.get(id) ?? { x: [], y: [] }; a.x.push(v.x); a.y.push(v.y); acc.set(id, a);
    }
    const m: Layout = new Map();
    for (const [id, a] of acc) m.set(id, { x: median(a.x), y: median(a.y) });
    return m;
  };
  const samePlaces = (a: Candidate, b: Candidate) => {
    const gap = a.t < b.t ? b.start - a.end : a.start - b.end;
    if (gap > SHAPE_HOLD_MERGE_GAP_SECONDS + EPS) return false;
    const la = layoutOf(a), lb = layoutOf(b);
    const ids = [...la.keys()].filter((id) => lb.has(id));
    if (ids.length < minIds) return false;
    const mean = ids.reduce((sum, id) => sum + Math.hypot(la.get(id)!.x - lb.get(id)!.x, la.get(id)!.y - lb.get(id)!.y), 0) / ids.length;
    return mean <= ADJACENT_FORMATION_DISTANCE + 1e-9;
  };
  const joinable = (a: Candidate, b: Candidate) => {
    const [x, y] = a.t < b.t ? [a, b] : [b, a];
    return quietBetween(fp, x.end, y.start, layoutOf(x), minIds, removed);
  };
  const all: Candidate[] = [...segments.map((s) => ({ idx: [], rep: -1, start: s.startTime, end: s.endTime, t: s.representativeTime, base: true })), ...found]
    .sort((x, y) => x.t - y.t);
  const merged: Candidate[] = [];
  for (let i = 0; i < all.length; i++) {
    const c = all[i];
    if (c.base) { merged.push(c); continue; }
    const prev = merged[merged.length - 1];
    // 与相邻卡同站位、中间又连得上（没有删段、没有看得见的不同站位，R6）才算同一张；隔着删段的两侧各自保留。
    if (prev && samePlaces(c, prev) && joinable(prev, c)) {
      if (prev.base) continue;
      {
        const keepOne = prev.end - prev.start >= c.end - c.start ? prev : c;
        merged[merged.length - 1] = { ...keepOne, idx: [...prev.idx, ...c.idx].sort((a, b) => a - b), start: Math.min(prev.start, c.start), end: Math.max(prev.end, c.end) };
        continue;
      }
    }
    const next = all[i + 1];
    if (next?.base && samePlaces(c, next) && joinable(c, next)) continue;
    merged.push(c);
  }
  const added = merged.filter((c, i) => !c.base && !(merged[i + 1]?.base && samePlaces(c, merged[i + 1]) && joinable(c, merged[i + 1])));

  let ground: GroundPlane | null | undefined;
  const project = (x: number, y: number, frame: Frame) => {
    if (ground === undefined) ground = calibration?.calibrated ? null : estimateGroundPlane(sorted);
    return ground ? groundToStage(ground, x, y, frame.imageSize.height)
      : videoToStagePoint(x, y, frame.imageSize.width, frame.imageSize.height, calibration);
  };
  const named = new Map<number, FormationDancer>();
  for (const f of run.formations ?? []) for (const d of f.dancers) if (!d.unidentified && d.id > 0 && !named.has(d.id)) named.set(d.id, d);
  return added.map((c) => hintOf(c, fp, count, named, project)).sort((a, b) => a.startTime - b.startTime);
}

function hintOf(c: Candidate, fp: FramePlaces[], count: number, named: Map<number, FormationDancer>,
  project: (x: number, y: number, frame: Frame) => { x: number; y: number }): ShapeFormationHint {
  const repFrame = fp[c.rep].frame;
  const videoTime = fp[c.rep].t;
  const rep = fp[c.rep].pos;
  const near = c.idx.filter((k) => Math.abs(fp[k].t - videoTime) <= SHAPE_HOLD_CARD_SECONDS + EPS);
  const at = new Map<number, { cx: number[]; cy: number[]; ax: number[]; ay: number[] }>();
  for (const k of near) {
    const pos = fp[k].pos;
    const common = [...pos.keys()].filter((id) => rep.has(id));
    if (!common.length) continue;
    const dx = common.reduce((sum, id) => sum + rep.get(id)!.rx - pos.get(id)!.rx, 0) / common.length;
    const dy = common.reduce((sum, id) => sum + rep.get(id)!.ry - pos.get(id)!.ry, 0) / common.length;
    for (const [id, v] of pos) {
      const a = at.get(id) ?? { cx: [], cy: [], ax: [], ay: [] };
      if (v.conf) { a.cx.push(v.rx + dx); a.cy.push(v.ry + dy); }
      a.ax.push(v.rx + dx); a.ay.push(v.ry + dy);
      at.set(id, a);
    }
  }
  // R1：分母是标记起止内的全部采样帧（没人、缺人、借框、松接的帧都算），不是参与判形状的帧数。
  const totalInSpan = fp.filter((f) => f.t >= c.start - EPS && f.t <= c.end + EPS).length;
  const by = new Map<number, { all: number; conf: number; tracks: string[]; scores: number[] }>();
  for (const k of c.idx) for (const [id, v] of fp[k].pos) {
    const a = by.get(id) ?? { all: 0, conf: 0, tracks: [], scores: [] };
    a.all++;
    if (v.conf) { a.conf++; if (v.person.trackId) a.tracks.push(v.person.trackId); a.scores.push(v.person.confidence); }
    by.set(id, a);
  }
  const known: FormationDancer[] = [];
  const anonymous: Array<{ x: number; y: number; vx: number; vy: number; fromDancerId: number }> = [];
  const scores: number[] = [];
  let confirmedSeen = 0;
  for (const [id, a] of [...by].sort((x, y) => x[0] - y[0])) {
    const local = at.get(id);
    if (a.all * 2 < c.idx.length || !local?.ax.length) continue;
    if (rep.get(id)?.conf && a.conf * 2 >= totalInSpan && local.cx.length) {
      const vx = median(local.cx), vy = median(local.cy);
      const { x, y } = project(vx, vy, repFrame);
      const meta = named.get(id);
      const counts = new Map<string, number>();
      for (const t of a.tracks) counts.set(t, (counts.get(t) ?? 0) + 1);
      const trackId = [...counts].sort((p, q) => q[1] - p[1])[0]?.[0];
      known.push({ id, name: meta?.name ?? String(id), ...(meta?.color ? { color: meta.color } : {}), ...(trackId ? { trackId } : {}),
        trackingState: "tracked", x, y, depthLayer: getDepthLayerForStageY(y), identityConfidence: 1 });
      scores.push(...a.scores);
      confirmedSeen += a.conf;
    } else {
      const vx = median(local.ax), vy = median(local.ay);
      const { x, y } = project(vx, vy, repFrame);
      anonymous.push({ x, y, vx, vy, fromDancerId: id });
    }
  }
  anonymous.sort((a, b) => a.vx - b.vx || a.vy - b.vy);
  const anon: FormationDancer[] = anonymous.map((p, i) => ({ id: -(Math.round(videoTime * 1000000) * 64 + i + 1), name: "?",
    trackingState: "tracked", x: p.x, y: p.y, depthLayer: getDepthLayerForStageY(p.y), identityConfidence: 0, unidentified: true,
    fromDancerId: p.fromDancerId }));
  const dancers = [...known, ...anon];
  const shape = regularizeFormation(dancers, undefined, undefined, undefined, { strictJudgment: true, useStageDepth: true });
  const missing = Array.from({ length: count }, (_, i) => i + 1).filter((id) => !known.some((d) => d.id === id));
  const coverage = totalInSpan > 0 ? confirmedSeen / (count * totalInSpan) : 0;
  const score = scores.length ? median(scores) : 0;
  const confidence = Math.max(0, Math.min(1, coverage * (Number.isFinite(score) ? Math.min(1, score) : 0)));
  return {
    hintId: `shape-hint-${Math.round(videoTime * 1000)}`, startTime: c.start, endTime: c.end, representativeTime: videoTime,
    label: shape.label, shape: shape.shape, ...(shape.rows ? { shapeRows: shape.rows } : {}), ...(shape.templateId ? { templateId: shape.templateId } : {}),
    confidence, source: "shape", sourceFrameTimestamps: c.idx.map((k) => fp[k].t), positionFrameTimestamps: near.map((k) => fp[k].t),
    dancers, ...(missing.length ? { missingDancerIds: missing } : {}),
  };
}

/**
 * 时间轴上要画的标记：现有卡（含用户手加的、已改起止的）的代表时刻落在标记里、或离标记不到 FORMATION_MIN_GAP 的隐藏（也不能升卡）；
 * 其余按 confidence 从高到低最多留 SHAPE_HINT_DISPLAY_MAX 条，再按时间排回去。
 */
export function visibleShapeHints(hints: readonly ShapeFormationHint[], formations: readonly Formation[]): ShapeFormationHint[] {
  const blocked = (h: ShapeFormationHint) => formations.some((f) => {
    const start = f.startTime ?? f.videoTime, end = f.endTime ?? f.videoTime;
    return Math.min(end, h.endTime + FORMATION_MIN_GAP) - Math.max(start, h.startTime - FORMATION_MIN_GAP) > -EPS;
  });
  return hints.filter((h) => !blocked(h))
    .sort((a, b) => b.confidence - a.confidence || a.startTime - b.startTime)
    .slice(0, SHAPE_HINT_DISPLAY_MAX)
    .sort((a, b) => a.startTime - b.startTime);
}

const viewCache = new WeakMap<Run, { calibration: StageCalibration | null; formations: readonly Formation[]; hints: ShapeFormationHint[] }>();

/** 页面用：这次识别结果在当前作品上要画的标记（同一份识别结果、标定、卡列表只算一次；不占组件钩子）。 */
export function shapeHintsForView(run: Run | null | undefined, calibration: StageCalibration | null, formations: readonly Formation[]): ShapeFormationHint[] {
  if (!run) return [];
  const hit = viewCache.get(run);
  if (hit && hit.calibration === calibration && hit.formations === formations) return hit.hints;
  const hints = visibleShapeHints(detectShapeHints(run, calibration), formations);
  viewCache.set(run, { calibration, formations, hints });
  return hints;
}

interface ShapePromotion {
  analysis: Run;
  formations: Formation[];
  transitions: FormationTransition[];
  formationId: string;
}

/** 标记升成的卡用的 ID（与已有卡重了就加 -2、-3）；界面升卡后据此选中新卡。 */
export function shapeCardIdFor(hint: Pick<ShapeFormationHint, "representativeTime">, taken: readonly Formation[]): string {
  return availableFormationId(taken, `${SHAPE_CARD_ID_PREFIX}${Math.round(hint.representativeTime * 1000)}`);
}

/** 标记升成的卡与它的站定段（不含舞者外观同步与匿名号去重，由调用方做）。 */
function shapeCardFromHint(hint: ShapeFormationHint, count: number, taken: readonly Formation[], insertIndex: number): { card: Formation; segment: Segment } {
  const formationId = shapeCardIdFor(hint, taken);
  const known = hint.dancers.filter((d) => !d.unidentified);
  const anonCount = hint.dancers.length - known.length;
  const everyone = Array.from({ length: count }, (_, i) => i + 1);
  const reviewReasons: FormationReviewReason[] = [{ kind: "relative", dancerIds: everyone }];
  if (hint.missingDancerIds?.length) reviewReasons.push({ kind: "identity", dancerIds: [...hint.missingDancerIds], ...(anonCount ? { unidentifiedCount: anonCount } : {}) });
  const dancers = hint.dancers.map((d) => ({ ...d }));
  const card: Formation = { formationId, videoTime: hint.representativeTime, name: `队形 ${insertIndex + 1} · ${hint.label}`, shape: hint.shape,
    ...(hint.shapeRows ? { shapeRows: [...hint.shapeRows] } : {}), ...(hint.templateId ? { templateId: hint.templateId } : {}),
    dancers, rawDancers: dancers.map((d) => ({ ...d })), needsReview: true, reviewReasons, isAIGenerated: true, isManuallyEdited: false };
  const segment: Segment = { segmentId: `segment-${formationId}`, linkedFormationId: formationId, startTime: hint.startTime, endTime: hint.endTime,
    representativeTime: hint.representativeTime, confidence: hint.confidence, lowConfidence: true, needsReview: true, reviewReasons,
    expectedPeople: count, detectedPeople: dancers.length, sourceFrameTimestamps: [...hint.sourceFrameTimestamps],
    positionFrameTimestamps: [...hint.positionFrameTimestamps], holdSource: "shape", dancers: dancers.map((d) => ({ ...d })) };
  return { card, segment };
}

/** 把一张卡插进时间顺序里：只把夹着它的那一条原有过渡换成经过新卡的两条（原来是待确认的继承）；原来没有过渡的空档不新建。 */
function splitTransitions(transitions: readonly FormationTransition[], formations: readonly Formation[], card: Formation,
  spanOf: (f: Formation) => { startTime: number; endTime: number; confidence: number; needsReview: boolean },
  cardSpan: { startTime: number; endTime: number; confidence: number; needsReview: boolean }): FormationTransition[] {
  const ordered = [...formations].sort((a, b) => a.videoTime - b.videoTime);
  const next = ordered.findIndex((f) => f.videoTime > card.videoTime);
  const prev = next < 0 ? ordered[ordered.length - 1] : ordered[next - 1];
  const after = next < 0 ? undefined : ordered[next];
  if (!prev || !after) return [...transitions];
  const out: FormationTransition[] = [];
  for (const edge of transitions) {
    if (edge.fromFormationId !== prev.formationId || edge.toFormationId !== after.formationId) { out.push(edge); continue; }
    const seg = (f: Formation, s: { startTime: number; endTime: number; confidence: number; needsReview: boolean }) =>
      ({ linkedFormationId: f.formationId, ...s }) as unknown as Segment;
    const built = buildFormationTransitions([seg(prev, spanOf(prev)), seg(card, cardSpan), seg(after, spanOf(after))]);
    out.push(...built.map((t) => (edge.needsReview ? { ...t, needsReview: true } : t)));
  }
  return out;
}

/**
 * 用户点选标记并确认「加为队形」：现算标记，找到 hintId 这一条，插一张 holdSource "shape"、待确认的卡。
 * analysis（这次识别结果）与 current（作品 / 预览上的卡和过渡）各插一份；只给新卡起名，不顺延改写已有卡名。
 * 标记已被现有卡挡住（visibleShapeHints 不显示）或找不到时返回 null。
 */
export function promoteShapeHint(run: Run, hintId: string, calibration: StageCalibration | null,
  current: { formations: Formation[]; transitions: FormationTransition[] } = { formations: run.formations, transitions: run.formationTransitions }): ShapePromotion | null {
  if (!shapeHintsEnabled()) return null;
  const hint = visibleShapeHints(detectShapeHints(run, calibration), current.formations).find((h) => h.hintId === hintId);
  if (!hint) return null;
  const insertIndex = current.formations.filter((f) => f.videoTime < hint.representativeTime).length;
  const { card, segment } = shapeCardFromHint(hint, run.expectedPeople, [...current.formations, ...run.formations], insertIndex);
  const cardSpan = { startTime: segment.startTime, endTime: segment.endTime, confidence: segment.confidence, needsReview: true };
  const segOf = new Map(run.segments.map((s) => [s.linkedFormationId, s]));
  const spanOf = (f: Formation) => {
    const s = segOf.get(f.formationId);
    return s ? { startTime: s.startTime, endTime: s.endTime, confidence: s.confidence, needsReview: s.needsReview }
      : { startTime: f.startTime ?? f.videoTime, endTime: f.endTime ?? f.videoTime, confidence: 0.5, needsReview: !!f.needsReview };
  };
  const byTime = (a: Formation, b: Formation) => a.videoTime - b.videoTime;
  const analysis: Run = {
    ...run,
    formations: [...run.formations, card].sort(byTime),
    segments: [...run.segments, segment].sort((a, b) => a.startTime - b.startTime),
    formationTransitions: splitTransitions(run.formationTransitions, run.formations, card, spanOf, cardSpan),
  };
  return {
    analysis,
    formations: [...current.formations, card].sort(byTime),
    transitions: splitTransitions(current.transitions, current.formations, card, spanOf, cardSpan),
    formationId: card.formationId,
  };
}
