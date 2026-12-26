/** 点名走过的几页：回上一个时刻看、改，再往前走时，已经点好的怎么带着走（盲审第十轮 1.10）。 */
import type { NativePoseBBox, NativePosePoint } from "../types/nativePose";
import type { AnchorClicks } from "./identity";

/** 一页上点成什么样，按编号排列：点 = 已点，null = 看不见，undefined = 还没标。 */
export type NamingMarks = Array<NativePosePoint | null | undefined>;

export function clickFromMarks(pts: number, marks: Readonly<NamingMarks>): AnchorClicks {
  return { pts, points: marks.flatMap((point, index) => point ? [{ dancer: index + 1, x: point.x, y: point.y }] : []) };
}

/** 点完的一次变回那一页的样子：没有点的人当时标的是看不见。 */
export function marksFromClick(click: AnchorClicks, people: number): NamingMarks {
  return Array.from({ length: people }, (_, index) => {
    const point = click.points.find(({ dancer }) => dancer === index + 1);
    return point ? { x: point.x, y: point.y } : null;
  });
}

/**
 * 回到第一次点名改了编号：后面点过的几次是照着第一次的小图认人的，要跟着同一个人换号，不然两边说的不是同一个人。
 * before、after 是第一次点名改之前、之后的样子，boxes 是那一刻的人框。返回的函数把后面某一次改成新的编号；没人换号时返回 null。
 * 第一次里换成了另一个人的编号，后面的点不能算他的：清成「还没标」，走到那一次会停下来等着点。
 * 第一次一直标着看不见的编号，后面认出来的照旧。
 */
export function followFirstNaming(
  before: Readonly<NamingMarks>, after: Readonly<NamingMarks>, boxes: ReadonlyArray<NativePoseBBox>,
): ((marks: Readonly<NamingMarks>) => NamingMarks) | null {
  const personAt = (point: NativePosePoint): number =>
    boxes.findIndex((box) => box.x1 <= point.x && point.x <= box.x2 && box.y1 <= point.y && point.y <= box.y2);
  /** 现在的 n 号，以前是几号；没有对应的是 null。 */
  const formerly = after.map((point, index) => {
    const person = point ? personAt(point) : -1;
    const same = person < 0 ? -1 : before.findIndex((old) => old && personAt(old) === person);
    return same >= 0 ? same : before[index] ? null : index;
  });
  if (formerly.every((from, index) => from === index)) return null;
  return (marks) => formerly.map((from) => from === null ? undefined : marks[from]);
}
