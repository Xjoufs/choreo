import { useMemo, type RefObject } from "react";
import type { ViewInstance } from "react-native";

import { mirrorDancers, mirrorX } from "../cv/mirrorView";
import type { Formation, FormationDancer } from "../types/formation";
import { useFormationEditor } from "./useFormationEditor";

/** 小数清到这一位：两个数相减会多出 40.00999999999999 这样的零头，存进去就成了「改过」。 */
const CLEAN = 1e10;
/** 差得比这还小就是没挪。比上面那一位粗一点，重新算出来的同一个位置不会因为清过零头算成挪了。 */
const SAME_SPOT = 1e-9;

/** 全部队形翻过来的样子，和「眼前的横坐标 → 存着的那个数」。 */
function mirroredView(formations: Formation[]) {
  const exact = new Map<number, number>();
  const flip = (dancers: FormationDancer[]) => {
    dancers.forEach((dancer) => exact.set(mirrorX(dancer.x), dancer.x));
    return mirrorDancers(dancers);
  };
  return {
    formations: formations.map((formation): Formation => ({
      ...formation,
      dancers: flip(formation.dancers),
      ...(formation.rawDancers ? { rawDancers: flip(formation.rawDancers) } : {}),
    })),
    /** 本来就是从某个存着的站位翻过来的（恢复原始站位），换回原来那个数，一位小数都不差。 */
    storedX: (x: number) => exact.get(x) ?? Math.round(mirrorX(x) * CLEAN) / CLEAN,
  };
}

/**
 * 改队形页跟着「镜像」走（盲审第九轮 3.6：看的时候 5 号在左，一点「改这个队形」左右翻了回去，对着人说往右、手上要往左拖）。
 *
 * 只翻看和摸这一层：读出来的站位一律是眼前的左右，写回去的在这里翻回来，存着的数据和不开镜像时一样。
 * 所以用它的地方不用知道开没开镜像：拖、微调、排成一排、翻转、坐标数字、吸附，都按眼前看到的算。
 * 不分左右的（对调、改名、换色、带入全部舞者、增减人的重排、撤销）直接动存着的数据，不经过这里。
 */
export function useMirroredFormationEditor(
  stageRef: RefObject<ViewInstance | HTMLDivElement | null>,
  shortcuts: { onUndo?: () => void; onRedo?: () => void },
  mirrored: boolean,
): ReturnType<typeof useFormationEditor> {
  const editor = useFormationEditor(stageRef, shortcuts);
  const { formations } = editor;
  const view = useMemo(() => mirrored ? mirroredView(formations) : null, [formations, mirrored]);
  if (!view) return editor;

  const seen = (formation: Formation) => view.formations.find((item) => item.formationId === formation.formationId) ?? formation;
  const stored = editor.selectedFormation;
  const selectedFormation = stored && seen(stored);
  return {
    ...editor,
    formations: view.formations,
    selectedFormation,
    adjacentSource: editor.adjacentSource && { ...editor.adjacentSource, formation: seen(editor.adjacentSource.formation) },
    addDancer: (nx, ny) => editor.addDancer(1 - nx, ny),
    moveDancer: (dancerId, nx, ny) => editor.moveDancer(dancerId, 1 - nx, ny),
    updateDancers: (updates) => {
      const shownX = new Map(selectedFormation?.dancers.map((dancer) => [dancer.id, dancer.x]));
      const keptX = new Map(stored?.dancers.map((dancer) => [dancer.id, dancer.x]));
      editor.updateDancers(updates.map((dancer) => ({
        ...dancer,
        // 左右没挪的人原样写回存着的那个数：不然他也算改过，撤销多出一步，橙色虚线圈也跟着去掉。
        x: Math.abs(dancer.x - (shownX.get(dancer.id) ?? Number.NaN)) < SAME_SPOT ? keptX.get(dancer.id) ?? dancer.x : view.storedX(dancer.x),
      })));
    },
  };
}
