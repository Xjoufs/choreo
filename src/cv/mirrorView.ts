/**
 * 镜像看（左右翻转）：很多人对着正面拍的原版视频学，想像照镜子一样看。
 * 这里只是"怎么看"，不改存下来的队形和分析数据：画之前把舞台坐标左右对调（x → 100 − x），
 * 视频那边由播放器自己水平翻转。舞台坐标是 0–100，前后（y）不变。
 */
import type { TimelineBlock } from "./formationTimeline";
import type { FormationDancer } from "../types/formation";

/** 舞台坐标的宽度：x 取值 0–100。 */
export const STAGE_EXTENT = 100;

export function mirrorX(x: number): number {
  return STAGE_EXTENT - x;
}

export function mirrorDancers(dancers: FormationDancer[]): FormationDancer[] {
  return dancers.map((dancer) => ({ ...dancer, x: mirrorX(dancer.x) }));
}

/**
 * 整条时间线翻过来：每个队形的站位左右对调。换位路径、要去的位置、一览小图都从这里来，
 * 所以只翻这一处，舞台、路径和小图就一致。不翻时原样返回同一个数组。
 */
export function mirrorTimeline(timeline: TimelineBlock[], mirrored: boolean): TimelineBlock[] {
  if (!mirrored) return timeline;
  return timeline.map((block) => ({ ...block, dancers: mirrorDancers(block.dancers) }));
}

/** 真实轨迹也一起翻（x → 100 − x），和翻过来的时间线配套用；实现在 realTrajectories.ts。 */
export { mirrorTrajectories } from "./realTrajectories";

/* ─── 按项目记住的选择 ─────────────────────────────────── */

/** 存在本机的一份小表：项目编号 → 是否镜像。只记打开了镜像的项目。 */
export type MirrorPreferences = Record<string, true>;

export function parseMirrorPreferences(raw: string | null): MirrorPreferences {
  if (!raw) return {};
  try {
    const value = JSON.parse(raw) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return {};
    return Object.fromEntries(Object.entries(value).filter(([, on]) => on === true)) as MirrorPreferences;
  } catch {
    return {};
  }
}

export function isProjectMirrored(prefs: MirrorPreferences, projectId: string): boolean {
  return prefs[projectId] === true;
}

export function withProjectMirrored(prefs: MirrorPreferences, projectId: string, mirrored: boolean): MirrorPreferences {
  const next = { ...prefs };
  if (mirrored) next[projectId] = true;
  else delete next[projectId];
  return next;
}
