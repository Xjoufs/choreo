import type { FormationDancer } from "../types/formation";
import type {
  AutoFormationAnalysisRun,
  IdentityRunMeta,
  NativePoseBBox,
  NativePoseFrameDetection,
  NativePosePerson,
  NativePosePoint,
} from "../types/nativePose";
import { MAX_EXPECTED_PEOPLE } from "./stableDancerSlots";
import { validRemovedSpan } from "./motion/editRegions";

/* ─── 1. 占位裁决（播放、对调、手动加人、补点名、读档统一入口） ─── */

function originLimit(maxDancerId?: number): number {
  return maxDancerId !== undefined && Number.isInteger(maxDancerId) && maxDancerId >= 1
    ? Math.min(maxDancerId, MAX_EXPECTED_PEOPLE)
    : MAX_EXPECTED_PEOPLE;
}

/**
 * 清洗站位名单上的匿名位来源 fromDancerId：
 * - 只有 unidentified === true 才允许带 fromDancerId；
 * - 必须是 1..maxDancerId（上限 MAX_EXPECTED_PEOPLE）的整数；
 * - 不能与同卡任何实名编号重复，也不能有两个匿名位同时声明同一个编号。
 * 不满足的条目丢弃 fromDancerId（记为无来源），永不被桥接顶替。
 */
export function sanitizeDancerOrigins<T extends FormationDancer>(dancers: T[], maxDancerId?: number): T[] {
  const limit = originLimit(maxDancerId);
  const named = new Set<number>();
  const originCounts = new Map<number, number>();
  for (const d of dancers) {
    if (!d.unidentified && Number.isInteger(d.id) && d.id >= 1) {
      named.add(d.id);
    } else if (d.unidentified === true) {
      const raw = (d as { fromDancerId?: unknown }).fromDancerId;
      if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= limit) {
        originCounts.set(raw, (originCounts.get(raw) ?? 0) + 1);
      }
    }
  }
  let changed = false;
  const next = dancers.map((d) => {
    const raw = (d as { fromDancerId?: unknown }).fromDancerId;
    if (raw === undefined) return d;
    const valid = d.unidentified === true &&
      typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= limit &&
      !named.has(raw) && originCounts.get(raw) === 1;
    if (valid) return d;
    changed = true;
    const { fromDancerId: _dropped, ...rest } = d as T & { fromDancerId?: unknown };
    return rest as T;
  });
  return changed ? next : dancers;
}

/** 检查一份站位名单的实名编号与匿名来源 fromDancerId 是否完全自洽（无撞号、无重复、无越界）。 */
export function hasConsistentSlotOccupancy(dancers: readonly FormationDancer[], maxDancerId?: number): boolean {
  const limit = originLimit(maxDancerId);
  const seenNamed = new Set<number>();
  const seenOrigins = new Set<number>();
  for (const d of dancers) {
    if (!d.unidentified) {
      if (seenNamed.has(d.id)) return false;
      seenNamed.add(d.id);
      if ((d as { fromDancerId?: unknown }).fromDancerId !== undefined) return false;
    } else if (d.fromDancerId !== undefined) {
      if (!Number.isInteger(d.fromDancerId) || d.fromDancerId < 1 || d.fromDancerId > limit) return false;
      if (seenOrigins.has(d.fromDancerId)) return false;
      seenOrigins.add(d.fromDancerId);
    }
  }
  for (const id of seenOrigins) if (seenNamed.has(id)) return false;
  return true;
}

/** 某人能不能顶替名单里的某个匿名位：只认合法且唯一的 fromDancerId === dancerId，无来源的匿名位永不被顶替。 */
function findReplaceableAnonymousSlot(
  dancers: readonly FormationDancer[],
  dancerId: number,
  maxDancerId?: number,
): number {
  const limit = originLimit(maxDancerId);
  if (!Number.isInteger(dancerId) || dancerId < 1 || dancerId > limit) return -1;
  if (dancers.some((d) => !d.unidentified && d.id === dancerId)) return -1;
  let found = -1;
  for (let i = 0; i < dancers.length; i += 1) {
    const d = dancers[i];
    if (d.unidentified === true && d.fromDancerId === dancerId) {
      if (found >= 0) return -1;
      found = i;
    }
  }
  return found;
}

/** 这一帧还能不能追加人：已有完整观察人数（>= fullCount）时不能再追加。 */
function canAppendDancer(dancers: readonly FormationDancer[], fullCount: number): boolean {
  return Number.isFinite(fullCount) && fullCount > 0 && dancers.length < fullCount;
}

/** 桥接补回实名时的统一占位裁决：优先精确顶替同源匿名位；顶不了时仅在未满员（实际有缺口）才追加。 */
export function occupyWithBridge(
  dancers: FormationDancer[],
  shown: FormationDancer,
  fullCount: number,
): FormationDancer[] {
  if (dancers.some((d) => !d.unidentified && d.id === shown.id)) return dancers;
  const clean = sanitizeDancerOrigins(dancers, fullCount);
  const idx = findReplaceableAnonymousSlot(clean, shown.id, fullCount);
  if (idx >= 0) return clean.map((d, i) => (i === idx ? shown : d));
  if (!canAppendDancer(clean, fullCount)) return dancers;
  return [...dancers, shown];
}

/* ─── 2. 实名证据判断（形状标记、补点名、过渡测量、读档规范化统一入口） ─── */

export function hasValidBBox(bbox: NativePoseBBox | null | undefined): bbox is NativePoseBBox {
  return !!bbox &&
    Number.isFinite(bbox.x1) && Number.isFinite(bbox.y1) &&
    Number.isFinite(bbox.x2) && Number.isFinite(bbox.y2) &&
    bbox.x2 > bbox.x1 && bbox.y2 > bbox.y1;
}

export function hasValidFootPoint(footPoint: NativePosePoint | null | undefined): footPoint is NativePosePoint {
  return !!footPoint &&
    Number.isFinite(footPoint.x) && Number.isFinite(footPoint.y) &&
    !(footPoint.x === 0 && footPoint.y === 0);
}

export function sameBBox(a: NativePoseBBox, b: NativePoseBBox): boolean {
  return a.x1 === b.x1 && a.y1 === b.y1 && a.x2 === b.x2 && a.y2 === b.y2;
}

export function hasValidPersonGeometry(person: Pick<NativePosePerson, "bbox" | "footPoint">): boolean {
  return hasValidBBox(person.bbox) && hasValidFootPoint(person.footPoint);
}

/** 同帧另一个非借框人拥有完全相同的框（重复框污染）。 */
export function hasDuplicatePersonBBox(person: NativePosePerson, persons: readonly NativePosePerson[]): boolean {
  if (!hasValidBBox(person.bbox)) return false;
  return persons.some((other) => other !== person && other.boxSource !== "borrowed" &&
    hasValidBBox(other.bbox) && sameBBox(other.bbox, person.bbox));
}

/**
 * 一个框能不能当实名证据（M3 / M4 统一口径，严格）：
 * 1. boxSource === "own"（缺字段、"borrowed" 与任何非法值都按来源不明处理）；
 * 2. 测量有效：非零非退化框、非原点脚点、且不与同帧另一个非借框人完全重复。
 * 形状提示、形状卡（升卡、卡内跟随、涉及形状卡的过渡）与补点名改号只走这一口径，不受旧档模式影响。
 */
function isOwnMeasuredPerson(
  person: NativePosePerson,
  frame: Pick<NativePoseFrameDetection, "persons">,
  footPoint: NativePosePoint | null | undefined = person.footPoint,
): boolean {
  return person.boxSource === "own" &&
    hasValidBBox(person.bbox) &&
    hasValidFootPoint(footPoint) &&
    !hasDuplicatePersonBBox(person, frame.persons);
}

/* ─── 2b. 来源口径：旧档 / 新档按整次运行判断（D10z，主人拍板「旧档照旧」） ─── */

/**
 * - "legacy"：这次运行从来没有出现过 boxSource 字段（D10w 及更早写出的档）。默认路径按 D10w 原样认框。
 * - "strict"：只要原始数据里出现过 boxSource 字段（D11a，R2：含全是非法值、读档时被清掉的情况，见 run.boxSourceRecorded），
 *   就是新档。缺字段或非法值的人按来源不明处理，不能当实名证据。
 */
type MeasurementSourcePolicy = "legacy" | "strict";

type SourceCarrier = { persons?: readonly ({ boxSource?: unknown } | null | undefined)[] | null } | null | undefined;
type SourceRun = { frames?: readonly SourceCarrier[] | null; boxSourceRecorded?: unknown };

/** 原始帧里是否出现过 boxSource 字段（不论值是否合法）。读档规范化在清洗前调用它，把结果记成 run.boxSourceRecorded。 */
export function framesCarryBoxSource(frames: unknown): boolean {
  if (!Array.isArray(frames)) return false;
  for (const frame of frames) {
    const persons = (frame as { persons?: unknown } | null)?.persons;
    if (!Array.isArray(persons)) continue;
    for (const p of persons) if (p && typeof p === "object" && Object.prototype.hasOwnProperty.call(p, "boxSource")) return true;
  }
  return false;
}

/** 判断整次运行属于旧档还是新档。各处只经 observationScope 问这个口径。传帧数组时只看帧，传运行时同时看读档记下的事实。 */
export function measurementSourcePolicy(input: readonly SourceCarrier[] | SourceRun | null | undefined): MeasurementSourcePolicy {
  if (!input) return "legacy";
  if (!Array.isArray(input) && (input as SourceRun).boxSourceRecorded === true) return "strict";
  const frames = Array.isArray(input) ? input : (input as SourceRun).frames;
  if (!Array.isArray(frames)) return "legacy";
  for (const frame of frames) {
    const persons = frame?.persons;
    if (!Array.isArray(persons)) continue;
    for (const p of persons) if (p && p.boxSource !== undefined) return "strict";
  }
  return "legacy";
}

/* ─── 2c. 形状卡身份与观测取点（D11a：所有播放取点入口只问这里） ─── */

/** 点选形状标记升出的卡的 ID 前缀。 */
export const SHAPE_CARD_ID_PREFIX = "auto-shape-";
export const isShapeCardId = (id: unknown): boolean => typeof id === "string" && id.startsWith(SHAPE_CARD_ID_PREFIX);

type ShapeSide = { formationId?: unknown; linkedFormationId?: unknown; holdSource?: unknown } | null | undefined;

/**
 * 这张卡 / 这一段是不是形状卡（R4）：段标记 holdSource "shape"，或卡、段的 ID 带形状前缀。
 * 只用稳定字段，来源时间戳缺失或残缺时仍按形状卡走严格口径（是否有完整形状证据用于重算另由调用方判断）。
 */
export function isShapeCard(...sides: ShapeSide[]): boolean {
  return sides.some((x) => !!x && (x.holdSource === "shape" || isShapeCardId(x.formationId) || isShapeCardId(x.linkedFormationId)));
}

/**
 * 一处取点的口径。只能由 observationScope / observationScopeAt 生成。
 * - legacy：旧档的普通卡与过渡；
 * - strict：新档的普通卡与过渡（整次运行口径）；
 * - shape：形状卡、涉及形状卡的过渡和形状段内的时刻（不受旧档模式影响）。
 */
export interface ObservationScope { readonly policy: MeasurementSourcePolicy; readonly shape: boolean }
const LEGACY_SCOPE: ObservationScope = Object.freeze({ policy: "legacy" as const, shape: false });
const STRICT_SCOPE: ObservationScope = Object.freeze({ policy: "strict" as const, shape: false });
/** 形状提示 / 形状卡固定用的口径（不受旧档模式影响）。 */
export const SHAPE_SCOPE: ObservationScope = Object.freeze({ policy: "strict" as const, shape: true });

type ScopeRun = SourceRun & { segments?: readonly ShapeSide[] | null };

/**
 * 当前卡 / 当前过渡每一边的取点口径：任一边是形状卡（含其所属段）→ 严格；否则整次运行旧档 / 新档。
 * 不传边时就是整次运行的口径（识别侧的列形核对、交叉离开、分列）。
 */
export function observationScope(run: ScopeRun | null | undefined, ...sides: ShapeSide[]): ObservationScope {
  for (const side of sides) {
    if (!side) continue;
    const id = side.formationId ?? side.linkedFormationId;
    const segment = id !== undefined ? run?.segments?.find((s) => s?.linkedFormationId === id) : undefined;
    if (isShapeCard(side, segment)) return SHAPE_SCOPE;
  }
  return measurementSourcePolicy(run) === "strict" ? STRICT_SCOPE : LEGACY_SCOPE;
}

/**
 * 整片逐帧取点（视频运动重建、改号核实）的口径：落在形状段（段标记或形状卡 ID）里的时刻严格，其余按整次运行口径。
 */
export function observationScopeAt(run: ScopeRun | null | undefined): (time: number) => ObservationScope {
  const base = measurementSourcePolicy(run) === "strict" ? STRICT_SCOPE : LEGACY_SCOPE;
  const shapes = (run?.segments ?? []).flatMap((s) => {
    const span = s as ShapeSide & { startTime?: unknown; endTime?: unknown };
    return isShapeCard(span) && typeof span.startTime === "number" && typeof span.endTime === "number"
      ? [{ start: span.startTime, end: span.endTime }] : [];
  });
  if (!shapes.length) return () => base;
  return (time) => shapes.some((s) => time >= s.start - 1e-6 && time <= s.end + 1e-6) ? SHAPE_SCOPE : base;
}

interface ObservationVerdict {
  /** 能不能当这一时刻的实测点（路线上的 seen）。 */
  readonly seen: boolean;
  /** 能不能当实名证据（认人、路线号、改号投票、换边）。 */
  readonly named: boolean;
  /** 能不能据此出建议号。 */
  readonly proposal: boolean;
}
const ALL: ObservationVerdict = Object.freeze({ seen: true, named: true, proposal: true });
const NONE: ObservationVerdict = Object.freeze({ seen: false, named: false, proposal: false });
const SEEN_ONLY: ObservationVerdict = Object.freeze({ seen: true, named: false, proposal: false });

/**
 * 唯一的观测取点判断。
 * - legacy（旧档的普通卡 / 过渡）：按 D10w 原样全部放行。
 * - shape（形状卡、涉及形状卡的过渡、形状段内的时刻）：只认 boxSource === "own" 且框、脚点有效、同帧不重复的观测；
 *   借框、缺字段和非法值一律来源不明：不当实测点、不当实名证据、不出建议号。
 * - strict（新档的普通卡 / 过渡）：实名证据与建议号同样只认 own；实测点（seen，含视频运动重建的逐帧轨迹）沿用 D10w 起的
 *   原规则（借来的重复位置由 markBorrowedPositions 另标），因为在新档普通卡上收紧它会改变未点提示时的默认输出（见 D11a 报告）。
 */
export function observationFor(
  scope: ObservationScope,
  frame: Pick<NativePoseFrameDetection, "persons">,
  person: NativePosePerson,
  footPoint: NativePosePoint | null | undefined = person.footPoint,
): ObservationVerdict {
  if (scope.policy === "legacy") return ALL;
  if (isOwnMeasuredPerson(person, frame, footPoint)) return ALL;
  return scope.shape ? NONE : SEEN_ONLY;
}

/** 形状几何（不认人）能不能用这一框：借框不用，几何有效且非同帧重复即可（来源不明的只能画成匿名）。 */
export function usableShapeGeometry(person: NativePosePerson, frame: Pick<NativePoseFrameDetection, "persons">): boolean {
  return person.boxSource !== "borrowed" && hasValidPersonGeometry(person) && !hasDuplicatePersonBBox(person, frame.persons);
}

/** 读档规范化：合法来源且测量有效时保留，否则降为缺失（M4）。 */
export function storedBoxSource(value: unknown, validGeometry: boolean): "own" | "borrowed" | undefined {
  return validGeometry && (value === "own" || value === "borrowed") ? value : undefined;
}

/** 读档规范化：同帧与另一非借框人重复的 own 框降为来源不明（M4）。 */
export function withoutDuplicateOwnSource<P extends NativePosePerson>(persons: P[]): P[] {
  return persons.map((person) => {
    if (person.boxSource !== "own" || !hasDuplicatePersonBBox(person, persons)) return person;
    const { boxSource: _dropped, ...rest } = person;
    return rest as P;
  });
}

/* ─── 3. 删段（D11a，R5：唯一的读入口与写入口） ─── */

type SpanRun = Partial<Pick<AutoFormationAnalysisRun, "removedSpans">> & { identity?: Pick<IdentityRunMeta, "removedSpans"> | null };
type Span = { start: number; end: number };

/**
 * 原样读两处记录（不滤非法项）。只给必须对坏删段整体拒绝的调用方用（视频运动的编辑区、改号核实）：
 * 坏记录不能被悄悄丢掉后当作“没有删段”。
 */
export function rawRemovedSpans(run: SpanRun | null | undefined): unknown[] {
  return run ? [...(run.identity?.removedSpans ?? []), ...(run.removedSpans ?? [])] : [];
}

/** 唯一的读入口：合并顶层与 identity 两处记录，去掉非法项与重复项。 */
export function resolveRemovedSpans(run: SpanRun | null | undefined): Span[] {
  if (!run) return [];
  const raw = [...(run.identity?.removedSpans ?? []), ...(run.removedSpans ?? [])];
  if (!raw.length) return [];
  const out: Span[] = [];
  for (const item of raw) {
    if (!validRemovedSpan(item)) continue;
    if (out.some((s) => s.start === item.start && s.end === item.end)) continue;
    out.push({ start: item.start, end: item.end });
  }
  return out;
}

/**
 * 唯一的写入口：删段只写一处。规范位置：有 identity 时写 identity.removedSpans，没有时写顶层 removedSpans；
 * 另一处一律清掉。spans 为空时两处都不留字段。
 */
export function withRemovedSpans<R extends SpanRun>(run: R, spans: readonly Span[]): R {
  const clean = resolveRemovedSpans({ removedSpans: [...spans] });
  const { removedSpans: _top, ...rest } = run as R & { removedSpans?: unknown };
  if (run.identity) {
    const { removedSpans: _inner, ...identity } = run.identity;
    return { ...rest, identity: clean.length ? { ...identity, removedSpans: clean } : identity } as unknown as R;
  }
  return (clean.length ? { ...rest, removedSpans: clean } : rest) as unknown as R;
}

/** 计算“不看删段”的副本：两处记录都清。 */
export function withoutRemovedSpanRecords<R extends SpanRun>(run: R): R {
  if (!run.removedSpans && !run.identity?.removedSpans) return run;
  return withRemovedSpans(run, []);
}

/** 把删段改写成规范位置（读档时用）：内容不变，只合并到一处。已在规范位置时原样返回。 */
export function canonicalRemovedSpans<R extends SpanRun>(run: R): R {
  const target = withRemovedSpans(run, resolveRemovedSpans(run));
  const same = JSON.stringify(run.removedSpans) === JSON.stringify(target.removedSpans) &&
    JSON.stringify(run.identity?.removedSpans) === JSON.stringify(target.identity?.removedSpans);
  return same ? run : target;
}
