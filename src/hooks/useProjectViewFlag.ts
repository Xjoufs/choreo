import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";

import { isProjectMirrored, parseMirrorPreferences, withProjectMirrored } from "../cv/mirrorView";

export { formationsForView } from "../cv/viewOptions";

/**
 * 按项目记住的"怎么看"开关（和「镜像」同一套做法，设计稿第四节）：存在本机、不算改项目，切换后不出现"未保存"。
 * 默认关；读取还没回来时先按关显示。
 * - `raw`：看识别到的原始站位（关 = 标准队形；你改过站位的队形开和关都画你改的）。复核页和同步播放页共用。
 * - `straight`：走位画成直线（关 = 视频里的实际走位）。
 * - `fullPaths`：「完整路线」，提前画出从眼前的队形到下一个队形所有人的路线（关 = 换位时才画）。和 `straight` 互斥，由页面保证。
 * - `tierSeen`：编排谱里「这段视频可能认不太准」的提醒已经点过「知道了」，这个作品不再出。
 * - `scoreHintSeen`：编排谱第一次进来的那条用法提示已经关掉。不分作品，项目编号传 ALL_PROJECTS。
 * - `ghostPrevious` / `ghostRaw`：改队形页的「显示上一队形」「显示原始站位」，两个互斥，由页面保证。
 * - `snapToGrid`：改队形页的「对齐网格」。`gridHidden`：改队形页把网格关掉了。
 *   以前离开这一页就都变回默认，来回看两页就要重开一遍（盲审第十轮 2.24、3.18）。
 * - `hapticsOff`：关掉了「选中震动」。是手机的事，不分作品，项目编号传 ALL_PROJECTS。
 *
 * 返回的第三项是「读到了没有」：读取回来之前开关一律是关，拿它决定出不出提示的地方要等读到再出，
 * 否则关掉过的提示每次进来都会闪一下（审查 42 建议 5）。
 */
export type ProjectViewFlag = "raw" | "straight" | "fullPaths" | "tierSeen" | "scoreHintSeen"
  | "ghostPrevious" | "ghostRaw" | "snapToGrid" | "gridHidden" | "hapticsOff";

/** 不分作品的开关用这个当项目编号。 */
export const ALL_PROJECTS = "*";

const STORAGE_KEYS: Record<ProjectViewFlag, string> = {
  raw: "choreostage.view.raw.v1",
  straight: "choreostage.view.straight.v1",
  fullPaths: "choreostage.view.full-paths.v1",
  tierSeen: "choreostage.view.tier-seen.v1",
  scoreHintSeen: "choreostage.view.score-hint-seen.v1",
  ghostPrevious: "choreostage.view.ghost-previous.v1",
  ghostRaw: "choreostage.view.ghost-raw.v1",
  snapToGrid: "choreostage.view.snap-to-grid.v1",
  gridHidden: "choreostage.view.grid-hidden.v1",
  hapticsOff: "choreostage.view.haptics-off.v1",
};

let writeQueue: Promise<void> = Promise.resolve();

/** 同一个开关在别的页面改了，这里跟着变（复核页和同步播放页共用「原始站位」）。 */
const listeners = new Set<(flag: ProjectViewFlag, projectId: string, on: boolean) => void>();

export function useProjectViewFlag(flag: ProjectViewFlag, projectId: string): [boolean, (on: boolean) => void, boolean] {
  const [on, setOn] = useState(false);
  const [loaded, setLoaded] = useState(false);
  // 读取回来之前用户已经点过：不拿读到的旧值盖掉这次点击（审查建议 10）。
  const touched = useRef(false);

  useEffect(() => {
    let active = true;
    touched.current = false;
    setOn(false);
    setLoaded(false);
    // 读也排在写队列后面：别的页面刚改的值写完了才读，不会读到旧值。
    writeQueue
      .then(() => AsyncStorage.getItem(STORAGE_KEYS[flag]))
      .then((raw) => { if (active && !touched.current) setOn(isProjectMirrored(parseMirrorPreferences(raw), projectId)); })
      .catch(() => {})
      .then(() => { if (active) setLoaded(true); });
    const listener = (changed: ProjectViewFlag, changedProject: string, value: boolean) => {
      if (changed === flag && changedProject === projectId) setOn(value);
    };
    listeners.add(listener);
    return () => { active = false; listeners.delete(listener); };
  }, [flag, projectId]);

  const update = useCallback((next: boolean) => {
    touched.current = true;
    setLoaded(true);
    listeners.forEach((listener) => listener(flag, projectId, next));
    writeQueue = writeQueue
      .then(async () => {
        const raw = await AsyncStorage.getItem(STORAGE_KEYS[flag]);
        const value = withProjectMirrored(parseMirrorPreferences(raw), projectId, next);
        await AsyncStorage.setItem(STORAGE_KEYS[flag], JSON.stringify(value));
      })
      .catch(() => {});
  }, [flag, projectId]);

  return [on, update, loaded];
}
