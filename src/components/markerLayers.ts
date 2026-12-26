/**
 * 改队形页的舞台上，圆点、名字、编号谁先画谁后画，以及一块地方上有没有人。
 * 只算位置，不画；大小和 DancerMarker 画的一致（都按 stageMarks 里的数）。
 */
import { backToFront } from "../cv/viewOptions";
import type { FormationDancer } from "../types/formation";
import { dancerMarkerLabel } from "../utils/dancerAppearance";
import { WORKSPACE_DOT_RADIUS, WORKSPACE_HALO_RADIUS, WORKSPACE_NAME_BASELINE, WORKSPACE_NAME_SIZE, workspaceMarkAt } from "./stageMarks";

/** 一个人分开画时画的是哪一份：圆点（带编号）、圆点下面的名字、再描一遍的编号。 */
export type MarkerPart = "dot" | "name" | "number";

/** 名字从圆点中心往下多远到多远（连描边）。下面几个数和它一样，都是圆点没放大时的画布单位。 */
const NAME_TOP = WORKSPACE_NAME_BASELINE - WORKSPACE_NAME_SIZE;
const NAME_BOTTOM = WORKSPACE_NAME_BASELINE + WORKSPACE_NAME_SIZE * 0.25;
/** 编号上下各占多高，一位数左右各占多宽。 */
const NUMBER_HALF_HEIGHT = 0.8;
const DIGIT_HALF_WIDTH = 0.65;
/** 名字压进前面那个人的编号超过这么多，就不提到圆点上面来：横在他的编号上，看着像是他的名字。 */
const NAME_OVER_NUMBER = 0.4;

/** 字有多宽，按几个汉字算：汉字、全角符号是 1，字母、数字窄一些，空格和细的标点更窄。 */
export function textWidth(text: string): number {
  return Array.from(text).reduce((sum, char) => sum + (char.charCodeAt(0) > 0x2e7f ? 1 : /[\s:.,'ilj|]/.test(char) ? 0.3 : 0.56), 0);
}

function markOf(dancer: FormationDancer, scale: number) {
  const { inside, below } = dancerMarkerLabel(dancer);
  return {
    dancer, named: below !== null, x: workspaceMarkAt(dancer.x, scale), y: workspaceMarkAt(dancer.y, scale),
    nameHalfWidth: below ? textWidth(below) * WORKSPACE_NAME_SIZE / 2 : 0, numberHalfWidth: inside.length * DIGIT_HALF_WIDTH,
  };
}

/**
 * 后排的名字正好写在前排圆点那儿，小手机上前后排挨得近，整个被盖住（盲审第十轮复查 1.3）。所以圆点先都画完，再画名字；
 * 名字蹭到前面那个人的编号时，他的编号再描一遍，编号始终看得清。人挤到名字会横在别人编号上的，照旧留在圆点下面。
 * onTop 说的人（选中的、正拖着的）整个画在所有人上面，他们自己之间同样排。
 * part 不给的就是整个人一起画：谁都没起名字时和以前一样，一个人一份。
 */
export function markerLayers(dancers: readonly FormationDancer[], onTop: (dancer: FormationDancer) => boolean, scale: number): Array<{ dancer: FormationDancer; part?: MarkerPart }> {
  const marks = backToFront(dancers, onTop).map((dancer) => markOf(dancer, scale));
  type Mark = (typeof marks)[number];
  /** a 的名字往下压进 b 的编号多少；没碰到是 0。 */
  const pressed = (a: Mark, b: Mark) => {
    const down = (b.y - a.y) / scale;
    const touches = a !== b && Math.abs(b.x - a.x) / scale < a.nameHalfWidth + b.numberHalfWidth && down > NAME_TOP - NUMBER_HALF_HEIGHT;
    return touches ? Math.max(0, NAME_BOTTOM - (down - NUMBER_HALF_HEIGHT)) : 0;
  };
  return [false, true].flatMap((picked) => {
    const group = marks.filter((mark) => onTop(mark.dancer) === picked);
    const raised = group.filter((mark) => mark.named && group.every((other) => pressed(mark, other) <= NAME_OVER_NUMBER));
    // 编号本来就被更靠前的圆点挡着的，不描到那个圆点上面去。
    const covered = (mark: Mark) => group.slice(group.indexOf(mark) + 1)
      .some((other) => Math.hypot(other.x - mark.x, other.y - mark.y) / scale < WORKSPACE_DOT_RADIUS + NUMBER_HALF_HEIGHT);
    return [
      ...group.map(({ dancer }, index) => raised.includes(group[index]) ? { dancer, part: "dot" as const } : { dancer }),
      ...raised.map(({ dancer }) => ({ dancer, part: "name" as const })),
      ...group.filter((mark) => raised.some((other) => pressed(other, mark) > 0) && !covered(mark)).map(({ dancer }) => ({ dancer, part: "number" as const })),
    ];
  });
}

/** 舞台右下角这一块（画布单位，从 left、top 到台边）没有人：谁的圆点、圆点下面的名字都没伸进来。 */
export function cornerIsClear(dancers: readonly FormationDancer[], scale: number, { left, top }: { left: number; top: number }): boolean {
  return dancers.map((dancer) => markOf(dancer, scale)).every((mark) =>
    mark.x + Math.max(WORKSPACE_HALO_RADIUS, mark.nameHalfWidth) * scale <= left || mark.y + (mark.named ? NAME_BOTTOM : WORKSPACE_HALO_RADIUS) * scale <= top);
}
