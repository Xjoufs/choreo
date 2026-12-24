import type { FormationDancer } from "../types";

/** 重排前就在场、重排后还在的人里：挪了位置的几个、没动的几个（新加的人、被去掉的人都不算）。 */
export interface OthersMoved {
  moved: number;
  stayed: number;
}

/** 位移超过这么多（舞台百分比）才算挪了位置；取整带来的零头不算。 */
const MOVED_EPS = 0.25;

type Placed = Pick<FormationDancer, "id" | "x" | "y" | "unidentified">;

/** 认出来的人按编号对。「?」位单独算：旧档里它可能借用了某个正编号，不能和后来加进来的那个编号的真人对上。 */
function who(dancer: Placed): string {
  return `${dancer.unidentified ? "?" : ""}${dancer.id}`;
}

/**
 * 一次增减人或换摆法把原来的人挪了几个（前后两份站位按人对）。
 * 盲测第 2 轮 3.1：「整支舞都加」重排了别的队形里原有的人，提示只说「已加上」；当前队形没人动，却说「已重新排匀」。
 * 提示照这里数出来的说话；要不要重排不归这里管。
 */
export function countOthersMoved(before: ReadonlyArray<Placed>, after: ReadonlyArray<Placed>): OthersMoved {
  const was = new Map(before.map((dancer) => [who(dancer), dancer]));
  let moved = 0;
  let stayed = 0;
  for (const dancer of after) {
    const from = was.get(who(dancer));
    if (!from) continue;
    if (Math.hypot(dancer.x - from.x, dancer.y - from.y) > MOVED_EPS) moved += 1;
    else stayed += 1;
  }
  return { moved, stayed };
}
