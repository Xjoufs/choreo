/**
 * 编排谱卡片用的换位摘要纯函数（不依赖 React，只返回结构化结果，不拼中文句子）。
 */

import type { FormationDancer } from "../types/formation";
import { splitDancerRows } from "./formationRefit";

export type StageRow = "front" | "middle" | "back";
export type StageSide = "left" | "center" | "right";

export type TransitionSummary =
  | { kind: "opening" } // 没有上一个队形
  | { kind: "none" } // 没人动
  | { kind: "rows-swapped" } // 前后排整体对调
  | { kind: "to-row"; row: "front" | "back"; ids: number[] } // 这些人换到了前排 / 后排（只有一个方向有人换时）
  | { kind: "swap"; a: number; b: number } // 正好两个人互换位置，其余人不动
  | { kind: "side"; id: number; side: "left" | "right" } // 只有一个人动，只是左右动，而且真的到了舞台那一侧
  | { kind: "sides"; ids: number[] } // 多人只在左右方向换位
  | { kind: "shift"; direction: "left" | "right" | "front" | "back" } // 全员整体平移、相对位置不变
  | { kind: "adjust"; ids: number[] } // 以上都不适用，动的人不超过一半：只是这几个人挪了位置
  | { kind: "big" }; // 以上都不适用，且动的人超过一半

export type DancerMove =
  | { kind: "unconfirmed" }
  | { kind: "absent" } // 两个队形里都没有这个人（或没有上一个队形）
  | { kind: "exit" } // 上一个队形里有、这个队形里没有：下场了
  | { kind: "gone" } // 更早的队形里有过，这时已经不在台上了
  | { kind: "enter"; to: { row: StageRow; side: StageSide } } // prev 里没有（或 prev 为 null）
  | { kind: "still"; at: { row: StageRow; side: StageSide } }
  /** toward：往哪边走。起点和终点叫法一样、路却不短，或者叫法变了、他自己却没往那边走时才有，这时不写「从哪 → 到哪」。 */
  | { kind: "move"; from: StagePosition; to: StagePosition; toward?: MoveDirection };

type MoveDirection = "left" | "right" | "front" | "back";

export interface StagePosition {
  row: StageRow;
  side: StageSide;
}

const MOVE_THRESHOLD = 5;
const SHIFT_DEVIATION_LIMIT = 3;
/** 起点终点叫法一样时，走了这么远以上就不是「小幅调整」了（舞台坐标，约舞台宽的八分之一）。 */
const FAR_MOVE = 12;
/** 离舞台中线这么近以内算「中」，再往外就是左 / 右：小图上他的圆圈还压着中线，看起来就在中间（盲审第九轮 2.2）。 */
const CENTER_HALF_WIDTH = 7;
/** 比最前面的人退后这么多以上，看起来就是站在他后面，不叫「前排」；后排反过来一样（盲审第九轮 2.12）。 */
const ROW_DEPTH = 8;

interface FormationLayout {
  rowCount: number;
  byId: Map<number, { dancer: FormationDancer; pos: StagePosition }>;
}

function classifyRow(rowIndex: number, rowCount: number): StageRow {
  if (rowCount <= 1) return "middle";
  if (rowIndex === 0) return "front";
  if (rowIndex === rowCount - 1) return "back";
  return "middle";
}

/**
 * 左、中、右说的是舞台：站在中线左边就是左。原来按「这一排里的左三分之一」算，整排偏在一边时说的和图上相反
 * （盲审第八轮 4.3：人站在中线左侧，写着「前排右」）。
 */
function classifySide(x: number): StageSide {
  return x < 50 - CENTER_HALF_WIDTH ? "left" : x > 50 + CENTER_HALF_WIDTH ? "right" : "center";
}

function analyzeFormationLayout(dancers: ReadonlyArray<FormationDancer>): FormationLayout {
  const rows = splitDancerRows(dancers);
  const byId = new Map<number, { dancer: FormationDancer; pos: StagePosition }>();
  const rowCount = rows.length;

  const frontmost = Math.max(...dancers.map((dancer) => dancer.y));
  const backmost = Math.min(...dancers.map((dancer) => dancer.y));

  rows.forEach((indices, rowIndex) => {
    const named = classifyRow(rowIndex, rowCount);
    for (const idx of indices) {
      const dancer = dancers[idx];
      if (dancer.unidentified) continue;
      const row = (named === "front" && frontmost - dancer.y > ROW_DEPTH) || (named === "back" && dancer.y - backmost > ROW_DEPTH) ? "middle" : named;
      byId.set(dancer.id, { dancer, pos: { row, side: classifySide(dancer.x) } });
    }
  });

  return { rowCount, byId };
}

interface CommonDancerDelta {
  id: number;
  prev: FormationDancer;
  next: FormationDancer;
  prevPos: StagePosition;
  nextPos: StagePosition;
  dx: number;
  dy: number;
  dist: number;
}

function isHorizontalOnly(dx: number, dy: number): boolean {
  const absDx = Math.abs(dx);
  const absDy = Math.abs(dy);
  return absDx >= MOVE_THRESHOLD && absDy < MOVE_THRESHOLD && absDy <= absDx * 0.5;
}

function detectUniformShift(
  common: ReadonlyArray<CommonDancerDelta>,
): "left" | "right" | "front" | "back" | null {
  if (common.length === 0) return null;
  let sumDx = 0;
  let sumDy = 0;
  for (const d of common) {
    sumDx += d.dx;
    sumDy += d.dy;
  }
  const meanDx = sumDx / common.length;
  const meanDy = sumDy / common.length;
  if (Math.hypot(meanDx, meanDy) < MOVE_THRESHOLD) return null;

  for (const d of common) {
    if (Math.hypot(d.dx - meanDx, d.dy - meanDy) > SHIFT_DEVIATION_LIMIT + 1e-9) {
      return null;
    }
  }

  if (Math.abs(meanDx) >= Math.abs(meanDy)) {
    return meanDx < 0 ? "left" : "right";
  }
  return meanDy > 0 ? "front" : "back";
}

/** prev 为 null 表示第一个队形。按类型定义从上到下的顺序判断，命中第一个就返回。ids 升序。 */
export function summarizeTransition(
  prev: ReadonlyArray<FormationDancer> | null,
  next: ReadonlyArray<FormationDancer>,
): TransitionSummary {
  if (prev === null) return { kind: "opening" };

  const prevLayout = analyzeFormationLayout(prev);
  const nextLayout = analyzeFormationLayout(next);

  const common: CommonDancerDelta[] = [];
  for (const [id, prevEntry] of prevLayout.byId) {
    const nextEntry = nextLayout.byId.get(id);
    if (!nextEntry) continue;
    const dx = nextEntry.dancer.x - prevEntry.dancer.x;
    const dy = nextEntry.dancer.y - prevEntry.dancer.y;
    common.push({
      id,
      prev: prevEntry.dancer,
      next: nextEntry.dancer,
      prevPos: prevEntry.pos,
      nextPos: nextEntry.pos,
      dx,
      dy,
      dist: Math.hypot(dx, dy),
    });
  }
  common.sort((a, b) => a.id - b.id);

  const moved = common.filter((d) => d.dist >= MOVE_THRESHOLD);
  if (moved.length === 0) {
    return { kind: "none" };
  }

  // 1. rows-swapped：两个队形都正好两排，原前排的人全部到了后排、原后排的人全部到了前排。
  if (prevLayout.rowCount === 2 && nextLayout.rowCount === 2 && common.length >= 2) {
    let hasPrevFront = false;
    let hasPrevBack = false;
    let allSwapped = true;
    for (const d of common) {
      if (d.prevPos.row === "front") {
        hasPrevFront = true;
        if (d.nextPos.row !== "back") {
          allSwapped = false;
          break;
        }
      } else if (d.prevPos.row === "back") {
        hasPrevBack = true;
        if (d.nextPos.row !== "front") {
          allSwapped = false;
          break;
        }
      } else {
        allSwapped = false;
        break;
      }
    }
    if (hasPrevFront && hasPrevBack && allSwapped) {
      return { kind: "rows-swapped" };
    }
  }

  // 2. swap：正好两个人互换位置，其余人不动。排在 to-row 前面：中排和前排的两人互换时两个人都要提到（审查 41-1b 建议 3）。
  if (moved.length === 2) {
    const [a, b] = moved;
    const aToB = Math.hypot(a.next.x - b.prev.x, a.next.y - b.prev.y);
    const bToA = Math.hypot(b.next.x - a.prev.x, b.next.y - a.prev.y);
    if (aToB < MOVE_THRESHOLD && bToA < MOVE_THRESHOLD) {
      return { kind: "swap", a: a.id, b: b.id };
    }
  }

  // 3. to-row：只有换到前排或只有换到后排一个方向有人换时。
  const toFrontIds: number[] = [];
  const toBackIds: number[] = [];
  for (const d of moved) {
    if (d.prevPos.row !== d.nextPos.row) {
      // 前后排是相对叫法：别人上下场、别人挪动都会让一个没前后走的人「变成后排」。
      // 只有他自己确实往前 / 往后走了才算换排（y 越大越靠前），否则落到后面的左右、挪位规则（审查 42 建议 3）。
      if (d.nextPos.row === "front" && d.dy >= MOVE_THRESHOLD) toFrontIds.push(d.id);
      else if (d.nextPos.row === "back" && d.dy <= -MOVE_THRESHOLD) toBackIds.push(d.id);
    }
  }
  if (toFrontIds.length > 0 && toBackIds.length === 0) {
    return { kind: "to-row", row: "front", ids: toFrontIds };
  }
  if (toBackIds.length > 0 && toFrontIds.length === 0) {
    return { kind: "to-row", row: "back", ids: toBackIds };
  }

  // 4. side：只有一个人动，且只是左右动。到了左边 / 右边才这么说；往左挪了几步还在右边的，落到下面的「挪了位置」。
  if (moved.length === 1) {
    const only = moved[0];
    const side = only.dx < 0 ? "left" : "right";
    if (only.prevPos.row === only.nextPos.row && only.nextPos.side === side && isHorizontalOnly(only.dx, only.dy)) {
      return { kind: "side", id: only.id, side };
    }
  }

  const shiftDir = detectUniformShift(common);

  // 5. sides：多人只在左右方向换位（排除全员相对位置不变的整体左右平移）。
  if (
    moved.length >= 2 &&
    shiftDir === null &&
    moved.every((d) => d.prevPos.row === d.nextPos.row && isHorizontalOnly(d.dx, d.dy))
  ) {
    return { kind: "sides", ids: moved.map((d) => d.id) };
  }

  // 6. shift：全员整体平移、相对位置不变。
  if (shiftDir !== null) {
    return { kind: "shift", direction: shiftDir };
  }

  // 7. adjust：以上都不适用，动的人不超过一半，只说这几个人挪了位置（审查 41-1b 必须改 3：一个人挪几步不能叫大换位）。
  if (moved.length * 2 <= common.length) {
    return { kind: "adjust", ids: moved.map((d) => d.id) };
  }

  // 8. big：动的人超过一半。
  return { kind: "big" };
}

const ROW_RANK: Record<StageRow, number> = { back: 0, middle: 1, front: 2 };

/**
 * 单个舞者在两个队形之间的移动摘要。
 * appearedBefore：更早的队形里有没有他（两个队形里都没有他时，用来分「还没上场」和「已经下场」）。
 */
export function summarizeDancerMove(
  prev: ReadonlyArray<FormationDancer> | null,
  next: ReadonlyArray<FormationDancer>,
  id: number,
  appearedBefore = false,
): DancerMove {
  const nextLayout = analyzeFormationLayout(next);
  const nextEntry = nextLayout.byId.get(id);
  if (!nextEntry && next.some(d => d.unidentified)) return { kind: "unconfirmed" };
  if (!nextEntry) return prev?.some(d => !d.unidentified && d.id === id)
    ? { kind: "exit" } : { kind: appearedBefore ? "gone" : "absent" };

  if (prev === null) {
    return { kind: "enter", to: nextEntry.pos };
  }

  const prevLayout = analyzeFormationLayout(prev);
  const prevEntry = prevLayout.byId.get(id);
  if (!prevEntry) {
    if (prev.some(d => d.unidentified)) return { kind: "unconfirmed" };
    return { kind: "enter", to: nextEntry.pos };
  }

  const dx = nextEntry.dancer.x - prevEntry.dancer.x;
  const dy = nextEntry.dancer.y - prevEntry.dancer.y;
  const dist = Math.hypot(dx, dy);
  if (dist < MOVE_THRESHOLD) {
    return { kind: "still", at: nextEntry.pos };
  }

  // 一个位置只有一个叫法：起点就叫上一张卡片上写的那个名字，终点就叫下一张卡片上会写的那个（盲审第九轮 2.2、1.5：
  // 没动过的人，上一张写「中间」、这一张说他从「右侧」出发）。
  const from = prevEntry.pos;
  const to = nextEntry.pos;
  const sideChanged = from.side !== to.side;
  const rowChange = ROW_RANK[to.row] - ROW_RANK[from.row];
  // 叫法是相对的：别人挪了、队形从一排变成两排，都会让一个往后退的人「到了前排」（盲审第八轮 4.4）；只差一步也会从「中」跨到「左」。
  // 他自己真的往那边走了，才写成「从哪 → 到哪」；去的那个队形只有一排时没有前后可说，左右真的换了就行。
  const walked = (!sideChanged || Math.abs(dx) >= MOVE_THRESHOLD) &&
    (rowChange === 0 || (nextLayout.rowCount <= 1 ? sideChanged : rowChange > 0 ? dy >= MOVE_THRESHOLD : dy <= -MOVE_THRESHOLD));
  if (sideChanged || rowChange !== 0 ? walked : dist < FAR_MOVE) return { kind: "move", from, to };
  const toward: MoveDirection = Math.abs(dx) >= Math.abs(dy) ? (dx < 0 ? "left" : "right") : dy > 0 ? "front" : "back";
  return { kind: "move", from, to, toward };
}

/** 两个队形之间谁上场、谁下场（按编号升序）。没有上一个队形时都是空的：开场不算上场。 */
export interface CastChange {
  entered: number[];
  exited: number[];
}

export function summarizeCastChange(
  prev: ReadonlyArray<FormationDancer> | null,
  next: ReadonlyArray<FormationDancer>,
): CastChange {
  if (prev === null) return { entered: [], exited: [] };
  const before = new Set(prev.filter(d => !d.unidentified).map(d => d.id));
  const after = new Set(next.filter(d => !d.unidentified).map(d => d.id));
  return {
    entered: prev.some(d => d.unidentified) ? [] : [...after].filter((id) => !before.has(id)).sort((a, b) => a - b),
    exited: next.some(d => d.unidentified) ? [] : [...before].filter((id) => !after.has(id)).sort((a, b) => a - b),
  };
}
