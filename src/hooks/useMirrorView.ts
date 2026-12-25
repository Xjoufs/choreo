import AsyncStorage from "@react-native-async-storage/async-storage";
import { useCallback, useEffect, useState } from "react";

import {
  isProjectMirrored, parseMirrorPreferences, withProjectMirrored,
} from "../cv/mirrorView";

/** 和项目文件分开存：这是"我想怎么看"，不算对项目的修改，切换后不会出现"未保存"。 */
const STORAGE_KEY = "choreostage.view.mirror.v1";

let writeQueue: Promise<void> = Promise.resolve();
/** 同时挂着的几页看的是同一个开关：一处改了，别处马上跟着变。 */
const watchers = new Set<(projectId: string, mirrored: boolean) => void>();

async function saveProjectMirrored(projectId: string, mirrored: boolean): Promise<void> {
  const raw = await AsyncStorage.getItem(STORAGE_KEY);
  const next = withProjectMirrored(parseMirrorPreferences(raw), projectId, mirrored);
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(next));
}

/**
 * 这个项目要不要镜像看（视频和队形一起左右翻转）。默认不翻；选择按项目记在本机。
 * 读取还没回来时先按不翻显示，回来后再切过去。
 */
export function useMirrorView(projectId: string): [boolean, (mirrored: boolean) => void] {
  const [mirrored, setMirrored] = useState(false);

  useEffect(() => {
    let active = true;
    setMirrored(false);
    AsyncStorage.getItem(STORAGE_KEY)
      .then((raw) => { if (active) setMirrored(isProjectMirrored(parseMirrorPreferences(raw), projectId)); })
      .catch(() => {});
    const follow = (changed: string, next: boolean) => { if (changed === projectId) setMirrored(next); };
    watchers.add(follow);
    return () => { active = false; watchers.delete(follow); };
  }, [projectId]);

  const update = useCallback((next: boolean) => {
    setMirrored(next);
    watchers.forEach((follow) => follow(projectId, next));
    writeQueue = writeQueue
      .then(() => saveProjectMirrored(projectId, next))
      .catch(() => {});
  }, [projectId]);

  return [mirrored, update];
}
