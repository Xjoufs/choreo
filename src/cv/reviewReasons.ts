/**
 * 队形 / 站定段「为什么待确认」（FormationReviewReason[]）的合并、补记和计数。
 * 一种原因只占一条；describeReviewReason（reviewReasonText.ts）只显示其中一条。用户改编号带来的改动在 runCorrections.ts。
 */
import type { FormationReviewReason } from "../types/formation";

function uniqueSorted(ids: number[]): number[] {
  return [...new Set(ids)].sort((a, b) => a - b);
}

/** 这一条里整段没有干净帧、站位只能兜底的人：有 wholeDancerIds 用它；只有 whole（旧存档）时是这一条的所有人。 */
export function wholeIdsOf(reason: FormationReviewReason): number[] {
  return Array.isArray(reason.wholeDancerIds) ? reason.wholeDancerIds : reason.whole ? reason.dancerIds : [];
}

/**
 * 审查第 2 轮 S8：把两段的待确认原因按 kind 合并——同一种原因的 dancerIds 取并集；whole / wholeDancerIds 一起合并
 * （任一边整段兜底就算，wholeDancerIds 取并集）；renumbered 的 time 取早的。顺序按 a 里出现的先后、a 没有的种类接在后面，
 * shape 始终排最后（describeReviewReason 只显示一条，shape 优先级最低）。都没有原因时返回空数组。
 */
export function mergeReviewReasons(
  a: FormationReviewReason[] | undefined,
  b: FormationReviewReason[] | undefined,
): FormationReviewReason[] {
  const byKind = new Map<FormationReviewReason["kind"], FormationReviewReason>();
  for (const reason of [...(a ?? []), ...(b ?? [])]) {
    const seen = byKind.get(reason.kind);
    if (!seen) {
      byKind.set(reason.kind, { ...reason, dancerIds: uniqueSorted(reason.dancerIds) });
      continue;
    }
    const merged: FormationReviewReason = {
      ...seen,
      dancerIds: uniqueSorted([...seen.dancerIds, ...reason.dancerIds]),
    };
    const whole = uniqueSorted([...wholeIdsOf(seen), ...wholeIdsOf(reason)]);
    if (seen.whole === true || reason.whole === true || whole.length > 0) {
      merged.whole = true;
      if (whole.length > 0) merged.wholeDancerIds = whole;
    }
    if (seen.time !== undefined || reason.time !== undefined) {
      merged.time = Math.min(seen.time ?? Infinity, reason.time ?? Infinity);
    }
    byKind.set(reason.kind, merged);
  }
  const list = [...byKind.values()];
  return [...list.filter((reason) => reason.kind !== "shape"), ...list.filter((reason) => reason.kind === "shape")];
}

/**
 * 第 2 轮收尾 F4：相邻几段合并后段上的原因。
 * - 胜者（代表时刻、站位取自它）自己的原因原样留着；配准降权只看 occluded / posture，所以降权只用胜者自己的原因（withRegularShapes）。
 * - 组里各段的 identity / shape / renumbered 照 mergeReviewReasons 合并（认人没把握说的是整段，不指某一刻）。
 * - 败者的 occluded / posture：这个人在胜者里也被挡 / 蹲下的，不另记（胜者自己的原因已经说了显示的这一刻）；
 *   胜者那一刻他没问题的，改记一条 nearby——复核页说「在前后几秒里被挡住或蹲下过，这里显示的是看得清的那一刻」，
 *   不说「当时在蹲下」，免得配着他站着那一刻的站位。nearby 不降权、不算异常人数。
 * members 是组里各段（含胜者）自己原因的并集（mergeReviewReasons）。都没有原因时返回空数组；nearby 排在 shape 前面。
 */
export function mergedSegmentReasons(
  winner: FormationReviewReason[] | undefined,
  members: FormationReviewReason[] | undefined,
): FormationReviewReason[] {
  const atMoment = (reason: FormationReviewReason) => reason.kind === "occluded" || reason.kind === "posture";
  const own = (winner ?? []).filter((reason) => reason.kind !== "nearby");
  const flagged = new Set(own.filter(atMoment).flatMap((reason) => reason.dancerIds));
  const nearbyIds = uniqueSorted((members ?? [])
    .filter((reason) => atMoment(reason) || reason.kind === "nearby")
    .flatMap((reason) => reason.dancerIds)
    .filter((id) => !flagged.has(id)));
  const merged = mergeReviewReasons(own, (members ?? []).filter((reason) => !atMoment(reason) && reason.kind !== "nearby"));
  if (nearbyIds.length === 0) return merged;
  const nearby: FormationReviewReason = { kind: "nearby", dancerIds: nearbyIds };
  const shapeAt = merged.findIndex((reason) => reason.kind === "shape");
  return shapeAt >= 0 ? [...merged.slice(0, shapeAt), nearby, ...merged.slice(shapeAt)] : [...merged, nearby];
}

/** 站位异常涉及几个人、其中几个人是整段兜底；合并邻段挑胜者用。 */
export function reviewAnomalyCounts(reasons: FormationReviewReason[] | undefined): { total: number; whole: number } {
  const total = new Set<number>();
  const whole = new Set<number>();
  for (const reason of reasons ?? []) {
    // identity（认人没把握）只是把原来就有的待确认写出原因，不算站位异常，不改合并挑胜者（审查第 2 轮 S8）。
    // nearby（收尾 F4）说的是并进来的别的段，不是这一段自己的站位。
    if (reason.kind === "identity" || reason.kind === "nearby") continue;
    for (const id of reason.dancerIds) total.add(id);
    for (const id of wholeIdsOf(reason)) whole.add(id);
  }
  return { total: total.size, whole: whole.size };
}

/**
 * reviewReasons 里 occluded 那一条加上这些人（没有就新加一条），shape 那一条仍排最后。
 * wholeIds：其中一直看不见、站位只能估的人（记进 whole / wholeDancerIds，复核页说「一直被挡住」）。
 * 这些人显示的这一刻就有问题，从 nearby（合并进来的相邻几段里被挡 / 蹲下过，收尾 F4）里拿掉，那一条空了就去掉。
 */
export function withOccludedReason(reasons: FormationReviewReason[] | undefined, ids: number[], wholeIds: number[] = []): FormationReviewReason[] {
  const now = new Set(ids);
  const list = (reasons ?? []).flatMap((reason) => {
    if (reason.kind !== "nearby") return [reason];
    const rest = reason.dancerIds.filter((id) => !now.has(id));
    return rest.length > 0 ? [{ ...reason, dancerIds: rest }] : [];
  });
  const at = list.findIndex((reason) => reason.kind === "occluded");
  if (at >= 0) {
    const previous = list[at];
    list[at] = { ...previous, dancerIds: uniqueSorted([...previous.dancerIds, ...ids]) };
    if (wholeIds.length > 0) {
      list[at] = { ...list[at], whole: true, wholeDancerIds: uniqueSorted([...wholeIdsOf(previous), ...wholeIds]) };
    }
    return list;
  }
  const reason: FormationReviewReason = {
    kind: "occluded",
    dancerIds: uniqueSorted(ids),
    ...(wholeIds.length > 0 ? { whole: true, wholeDancerIds: uniqueSorted(wholeIds) } : {}),
  };
  const shapeAt = list.findIndex((item) => item.kind === "shape" || item.kind === "nearby");
  if (shapeAt >= 0) list.splice(shapeAt, 0, reason);
  else list.push(reason);
  return list;
}
