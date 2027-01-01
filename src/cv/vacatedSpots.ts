/**
 * 换队员（主人 2026-12-25，盲审第五轮 3.4）：新来的人直接站到走的人的位置，其他人不动。
 *
 * 走一个、来一个在界面上是两步：先去掉，再加人。去掉时剩下的人不动（主人 2026-12-25，盲审第七轮 3.19 / 4.23），
 * 想收拢再自己点「重新排匀」；队形把去掉之前谁站在哪记在 `vacated` 里。之后加人，只要剩下的人还站在去掉之后的位置上（没人被手动挪过、没再增减过别的人），第一个候选就是
 * 「顶上空位」：新来的人站到走的人的位置，其他人回到去掉之前的站位。新来的人用的还是走的人的编号时，视频里那个
 * 位置的人仍旧是这个编号（trackId 跟着），检查页的视频编号、小图和队形图说的是同一个位置。
 *
 * 候选怎么摆、按范围批量增减人仍归 formationRefit；这里只管「记住空位」和「顶上空位」。
 */

import type { Formation, FormationDancer, VacatedSpots } from "../types/formation";
import { getDepthLayerForStageY } from "../utils/depthUncertainty";
import { DEFAULT_FREE_STEP, refitAcrossFormations, refitAfterAdd, refitAfterRemove, type RefitBatchResult, type RefitChange, type RefitOption, type RefitScope } from "./formationRefit";
import { MAX_TEMPLATE_PEOPLE } from "./formationTemplates";
import { EDGE, MIN_STEP } from "./formationPresets";
import { sanitizeDancerOrigins } from "./slotOccupancy";

/** 「顶上空位」这个候选的编号。 */
export const FILL_GAP_KEY = "fill-gap";
/** 「留着空位」这个候选的编号（formationRefit 给的）。 */
const KEEP_GAP_KEY = "keep-gap";
const KEEP_OTHERS_KEY = "keep-others";
/** 位置差在这以内算没动（舞台百分比；和 refitMoves 判「挪了位置」用的是同一个量级）。 */
const SAME_SPOT = 0.25;

type Added = Pick<FormationDancer, "id" | "name" | "color">;
type VacancyPatch = RefitBatchResult["patches"][number] & { vacated?: VacatedSpots };

const isPlaced = (value: unknown): value is { id: number; x: number; y: number } => {
  const item = value as { id?: unknown; x?: unknown; y?: unknown } | null;
  return !!item && typeof item === "object" && Number.isInteger(item.id) &&
    typeof item.x === "number" && item.x >= 0 && item.x <= 100 &&
    typeof item.y === "number" && item.y >= 0 && item.y <= 100;
};

const isDepthLayer = (value: unknown): value is NonNullable<FormationDancer["depthLayer"]> =>
  value === "back" || value === "middle" || value === "front";

const isTrackingState = (value: unknown): value is NonNullable<FormationDancer["trackingState"]> =>
  value === "new" || value === "tracked" || value === "reacquired" || value === "lost";

/** M5：逐字段重建 vacated.before 中的舞者，只保留格式内合法字段，剥离格式外文本与非法来源。 */
function rebuildVacatedDancer(raw: Record<string, unknown> & { id: number; x: number; y: number }): FormationDancer {
  const unidentified = raw.unidentified === true;
  const name = typeof raw.name === "string" ? raw.name : unidentified ? "?" : String(raw.id);
  const out: FormationDancer = { id: raw.id, name, x: raw.x, y: raw.y };
  if (unidentified) out.unidentified = true;
  if (unidentified && typeof raw.fromDancerId === "number" && Number.isInteger(raw.fromDancerId)) {
    out.fromDancerId = raw.fromDancerId;
  }
  if (typeof raw.color === "string" && raw.color.length > 0) out.color = raw.color;
  if (isDepthLayer(raw.depthLayer)) out.depthLayer = raw.depthLayer;
  if (typeof raw.depthUncertain === "boolean") out.depthUncertain = raw.depthUncertain;
  if (typeof raw.trackId === "string" && raw.trackId.length > 0) out.trackId = raw.trackId;
  if (isTrackingState(raw.trackingState)) out.trackingState = raw.trackingState;
  if (raw.observedWhileLost === true) out.observedWhileLost = true;
  if (typeof raw.identityConfidence === "number" && Number.isFinite(raw.identityConfidence)) {
    out.identityConfidence = raw.identityConfidence;
  }
  return out;
}

/** 存档里读出来的记录：形状不对就当没有（旧作品没有这个字段）。逐字段重建 before / after 并清洗来源。 */
export function normalizeVacated(value: unknown, maxDancerId?: number): VacatedSpots | undefined {
  const record = value as { before?: unknown; after?: unknown } | null;
  if (!record || typeof record !== "object" || !Array.isArray(record.before) || !Array.isArray(record.after)) return undefined;
  if (!record.before.every(isPlaced) || !record.after.every(isPlaced)) return undefined;
  if (new Set(record.before.map(d => d.id)).size !== record.before.length ||
    new Set(record.after.map(d => d.id)).size !== record.after.length) return undefined;
  const before = sanitizeDancerOrigins(
    (record.before as Array<Record<string, unknown> & { id: number; x: number; y: number }>).map(rebuildVacatedDancer),
    maxDancerId,
  );
  return {
    before,
    after: (record.after as Array<{ id: number; x: number; y: number }>).map(({ id, x, y }) => ({ id, x, y })),
  };
}

/**
 * 还空着的位置（走的人去掉之前站在哪）。剩下的人只要有一个不在去掉之后的位置上，或者人换过，记录就作废，返回 null：
 * 那之后的站位是用户自己摆的，不能拿旧站位盖掉。
 */
function openSpots(dancers: ReadonlyArray<FormationDancer>, record: VacatedSpots | undefined): { record: VacatedSpots; gone: FormationDancer[] } | null {
  const vacated = normalizeVacated(record);
  if (!vacated) return null;
  const after = new Map(vacated.after.map((spot) => [spot.id, spot]));
  const home = new Set(vacated.before.map((dancer) => dancer.id));
  if (dancers.length !== after.size) return null;
  for (const dancer of dancers) {
    const spot = after.get(dancer.id);
    if (!spot || !home.has(dancer.id) || Math.hypot(dancer.x - spot.x, dancer.y - spot.y) > SAME_SPOT) return null;
  }
  const gone = vacated.before.filter((dancer) => !after.has(dancer.id));
  return gone.length > 0 ? { record: vacated, gone } : null;
}

const placed = (dancers: ReadonlyArray<FormationDancer>) => dancers.map(({ id, x, y }) => ({ id, x, y }));

/** 「顶上空位」这个候选，连同顶上之后还要记着的空位（同时走了几个人、只回来一个时）。不能顶上时为 null。 */
function fillGap(formation: Pick<Formation, "dancers" | "vacated">, added: Added): { option: RefitOption; remaining?: VacatedSpots } | null {
  const { dancers } = formation;
  const open = openSpots(dancers, formation.vacated);
  if (!open || dancers.length >= MAX_TEMPLATE_PEOPLE || dancers.some((dancer) => dancer.id === added.id)) return null;
  // 新来的人用的是走的人的编号：站他的位置；否则站第一个空位。
  const sameRole = open.gone.find((dancer) => dancer.id === added.id && !dancer.unidentified);
  const spot = sameRole ?? open.gone[0];
  const home = new Map(open.record.before.map((dancer) => [dancer.id, dancer]));
  let totalMove = 0;
  const restored = dancers.map((dancer) => {
    const was = home.get(dancer.id)!;
    totalMove += Math.hypot(dancer.x - was.x, dancer.y - was.y);
    return { ...dancer, x: was.x, y: was.y, depthLayer: was.depthLayer ?? getDepthLayerForStageY(was.y) };
  });
  const joined: FormationDancer = {
    // 同一个编号：视频里这个位置的人还是这个编号，颜色没另给时沿用。
    ...(sameRole ? sameRole : {}),
    id: added.id,
    name: added.name,
    ...(added.color ? { color: added.color } : {}),
    x: spot.x,
    y: spot.y,
    depthLayer: spot.depthLayer ?? getDepthLayerForStageY(spot.y),
  };
  const result = [...restored, joined];
  return {
    // 这个候选不是一种形状：界面按 key 给它起名字（RefitBar 的 refitOptionLabel），label 只放 key。
    option: { key: FILL_GAP_KEY, label: FILL_GAP_KEY, dancers: result, totalMove },
    // 新人不一定沿用原来的号。还有空位时，下一次按现在占着这个位置的人核对，不能再借用原来的轨迹。
    ...(open.gone.length > 1 ? { remaining: {
      before: open.record.before.map(d => d === spot ? joined : d), after: placed(result),
    } } : {}),
  };
}

const samePlaces = (a: ReadonlyArray<FormationDancer>, b: ReadonlyArray<FormationDancer>) => a.length === b.length &&
  a.every((dancer) => b.some((other) => other.id === dancer.id && Math.hypot(other.x - dancer.x, other.y - dancer.y) <= SAME_SPOT));

/** 只给新人找位置。优先沿用首选摆法的落点、排或列，原有舞者和轨迹完全保留。 */
function keepOthers(dancers: ReadonlyArray<FormationDancer>, options: RefitOption[]): RefitOption[] {
  if (!options.length || !dancers.length) return options;
  const first = options[0];
  const target = first.dancers[dancers.length];
  // 先试原队形的间距，至少留出手摆预设的一人宽。太稀时用自由站位的默认间距。
  let step = DEFAULT_FREE_STEP;
  for (let i = 0; i < dancers.length; i++) {
    const a = dancers[i];
    for (let j = 0; j < i; j++) step = Math.min(step, Math.hypot(a.x - dancers[j].x, a.y - dancers[j].y));
  }
  step = Math.max(MIN_STEP, step);
  let best = Infinity;
  let x = target.x, y = target.y;
  const trySpot = (cx: number, cy: number, gap: number) => {
    if (cx < EDGE || cx > 100 - EDGE || cy < EDGE || cy > 100 - EDGE) return;
    const distance = Math.hypot(cx - target.x, cy - target.y);
    if (distance >= best || dancers.some(d => Math.hypot(cx - d.x, cy - d.y) < gap)) return;
    best = distance;
    x = cx;
    y = cy;
  };
  const column = first.templateId?.startsWith("column-");
  // 横排或纵队中间有空当时，先补进原来的空当，避免为了更靠近模板落点又接到队尾。
  if (column || first.templateId?.startsWith("row-")) {
    const along = dancers.map(d => column ? d.y : d.x).sort((a, b) => a - b);
    for (let i = 1; i < along.length; i++) {
      if (along[i] - along[i - 1] < 2 * step) continue;
      const middle = (along[i] + along[i - 1]) / 2;
      if (column) trySpot(target.x, middle, step);
      else trySpot(middle, target.y, step);
    }
  }
  if (!Number.isFinite(best)) trySpot(x, y, step);
  if (!Number.isFinite(best)) {
    for (const d of dancers) {
      for (const offset of [step, -step]) {
        if (column) trySpot(target.x, d.y + offset, step);
        else trySpot(d.x + offset, target.y, step);
      }
    }
  }
  // 一排已满或贴边，在舞台网格里找离目标最近的空位。间距 10 时仅取
  // 10、30、50、70、90 的交点也有 25 个，每名在场者至多占一个，最多只需避开 14 人。
  if (!Number.isFinite(best)) {
    for (let i = MIN_STEP; i < 100; i += MIN_STEP) {
      for (let j = MIN_STEP; j < 100; j += MIN_STEP) trySpot(i, j, MIN_STEP);
    }
  }
  if (!Number.isFinite(best)) return [];
  const joined = { ...target, x, y, depthLayer: getDepthLayerForStageY(y) };
  const kept = [...dancers.map(d => ({ ...d })), joined];
  const option: RefitOption = { key: KEEP_OTHERS_KEY, label: KEEP_OTHERS_KEY, dancers: kept, totalMove: 0 };
  return [option, ...options.filter(other => !samePlaces(kept, other.dancers))];
}

/** 优先顶上记住的空位，其次只摆新人。后面仍能主动选择重排，不重复列相同站位。 */
export function addOptions(formation: Pick<Formation, "dancers" | "vacated">, added: Added): RefitOption[] {
  const options = refitAfterAdd(formation.dancers, added);
  const fill = options.length > 0 ? fillGap(formation, added) : null;
  return fill ? [fill.option, ...options.filter((option) => !samePlaces(option.dancers, fill.option.dancers))] : keepOthers(formation.dancers, options);
}

/**
 * 去掉若干人的候选摆法：第一个（默认）是其他人原地不动，后面是 refitAfterRemove 重排的那几种，第一种就是「重新排匀」。
 * 主人 2026-12-25 定：只想少一个人时，别人的位置（尤其是手摆过的）不能跟着变。
 */
export function removeOptions(dancers: ReadonlyArray<FormationDancer>, ids: ReadonlyArray<number>): RefitOption[] {
  const options = refitAfterRemove(dancers, ids);
  return [...options.filter((option) => option.key === KEEP_GAP_KEY), ...options.filter((option) => option.key !== KEEP_GAP_KEY)];
}

/**
 * 按范围批量增减人（refitAcrossFormations），带上空位的记录：
 * - 去掉人：没选摆法时每个队形里其他人都不动。每个改到的队形记下去掉之前的站位（接着上一次去掉人、之后没人动过时，
 *   记的仍是最早那份）。
 * - 加人：能顶上空位的队形默认顶上；当前队形明明能顶上、用户却改选了别的摆法时，别的队形也不顶上。
 *   顶上以后还有空位就接着记，否则这份记录用完了（改到的队形不再带 vacated）。
 */
export function refitWithVacancies(
  formations: ReadonlyArray<Formation>,
  formationId: string,
  scope: RefitScope,
  change: RefitChange,
  chosenKey?: string,
): { patches: VacancyPatch[]; skippedFull: number } {
  if (change.kind === "remove") {
    const byId = new Map(formations.map((formation) => [formation.formationId, formation]));
    const batch = refitAcrossFormations(formations, formationId, scope, change, chosenKey ?? KEEP_GAP_KEY);
    return {
      ...batch,
      patches: batch.patches.map((patch) => {
        const formation = byId.get(patch.formationId)!;
        const earlier = openSpots(formation.dancers, formation.vacated);
        return { ...patch, vacated: { before: earlier ? earlier.record.before : formation.dancers, after: placed(patch.dancers) } };
      }),
    };
  }
  const here = formations.find(f => f.formationId === formationId);
  const declined = chosenKey !== undefined && chosenKey !== FILL_GAP_KEY && !!here && fillGap(here, change.dancer) !== null;
  const remaining = new Map<string, VacatedSpots>();
  const fill = (formation: Formation) => {
    const found = fillGap(formation, change.dancer);
    if (found?.remaining) remaining.set(formation.formationId, found.remaining);
    return found?.option;
  };
  const batch = refitAcrossFormations(formations, formationId, scope, change,
    chosenKey === FILL_GAP_KEY || chosenKey === KEEP_OTHERS_KEY ? undefined : chosenKey, declined ? undefined : fill, keepOthers);
  if (!remaining.size) return batch;
  return {
    ...batch,
    patches: batch.patches.map((patch) => {
      const vacated = remaining.get(patch.formationId);
      return vacated ? { ...patch, vacated } : patch;
    }),
  };
}
