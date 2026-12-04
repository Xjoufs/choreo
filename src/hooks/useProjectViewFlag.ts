import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useRef, useState } from "react";

import { isProjectMirrored, parseMirrorPreferences, withProjectMirrored } from "../cv/mirrorView";

export { formationsForView } from "../cv/viewOptions";

/**
 * 按项目记住的"怎么看"开关（和「镜像」同一套做法，设计稿第四节）：存在本机、不算改项目，切换后不出现"未保存"。
 * 默认关；读取还没回来时先按关显示。
 * - `raw`：看识别到的原始站位（关 = 标准队形）。复核页和同步播放页共用。
 * - `straight`：走位画成直线（关 = 视频里的实际走位）。
 * - `tierSeen`：编排谱里「这段视频可能认不太准」的提醒已经点过「知道了」，这个作品不再出。
 */
export type ProjectViewFlag = "raw" | "straight" | "tierSeen";

const STORAGE_KEYS: Record<ProjectViewFlag, string> = {
  raw: "choreostage.view.raw.v1",
  straight: "choreostage.view.straight.v1",
  tierSeen: "choreostage.view.tier-seen.v1",
};

let writeQueue: Promise<void> = Promise.resolve();

/** 同一个开关在别的页面改了，这里跟着变（复核页和同步播放页共用「原始站位」）。 */
const listeners = new Set<(flag: ProjectViewFlag, projectId: string, on: boolean) => void>();

export function useProjectViewFlag(flag: ProjectViewFlag, projectId: string): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(false);
  // 读取回来之前用户已经点过：不拿读到的旧值盖掉这次点击（审查建议 10）。
  const touched = useRef(false);

  useEffect(() => {
    let active = true;
    touched.current = false;
    setOn(false);
    // 读也排在写队列后面：别的页面刚改的值写完了才读，不会读到旧值。
    writeQueue
      .then(() => AsyncStorage.getItem(STORAGE_KEYS[flag]))
      .then((raw) => { if (active && !touched.current) setOn(isProjectMirrored(parseMirrorPreferences(raw), projectId)); })
      .catch(() => {});
    const listener = (changed: ProjectViewFlag, changedProject: string, value: boolean) => {
      if (changed === flag && changedProject === projectId) setOn(value);
    };
    listeners.add(listener);
    return () => { active = false; listeners.delete(listener); };
  }, [flag, projectId]);

  const update = useCallback((next: boolean) => {
    touched.current = true;
    listeners.forEach((listener) => listener(flag, projectId, next));
    writeQueue = writeQueue
      .then(async () => {
        const raw = await AsyncStorage.getItem(STORAGE_KEYS[flag]);
        const value = withProjectMirrored(parseMirrorPreferences(raw), projectId, next);
        await AsyncStorage.setItem(STORAGE_KEYS[flag], JSON.stringify(value));
      })
      .catch(() => {});
  }, [flag, projectId]);

  return [on, update];
}
