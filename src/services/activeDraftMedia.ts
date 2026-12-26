/**
 * 清理孤儿视频时不能删的文件：当前草稿、排队存盘的草稿、正在拷贝的文件。
 * 不引用 React Native / Expo，纯 Node 测试也能加载。
 */

let activeDraftMediaPaths: ReadonlySet<string> = new Set();
const savingMediaPathCounts = new Map<string, number>();
const copyingMediaPathCounts = new Map<string, number>();

export function setActiveDraftMediaPaths(paths: Iterable<string | undefined>): void {
  const next = new Set<string>();
  for (const path of paths) {
    if (typeof path === "string" && path.length > 0) {
      next.add(path);
    }
  }
  activeDraftMediaPaths = next;
}

export function getActiveDraftMediaPaths(): ReadonlySet<string> {
  return savingMediaPathCounts.size
    ? new Set([...activeDraftMediaPaths, ...savingMediaPathCounts.keys()])
    : activeDraftMediaPaths;
}

/** 排队等待写盘时，界面可能已切到下一个视频。每笔保存只解除自己的引用。 */
export function holdDraftMediaForSave(mediaPath: string | null): () => void {
  if (!mediaPath) return () => {};
  savingMediaPathCounts.set(mediaPath, (savingMediaPathCounts.get(mediaPath) ?? 0) + 1);
  return () => {
    const count = savingMediaPathCounts.get(mediaPath) ?? 0;
    if (count <= 1) savingMediaPathCounts.delete(mediaPath);
    else savingMediaPathCounts.set(mediaPath, count - 1);
  };
}

export function addCopyingMediaPath(mediaPath: string): void {
  if (typeof mediaPath !== "string" || mediaPath.length === 0) return;
  copyingMediaPathCounts.set(mediaPath, (copyingMediaPathCounts.get(mediaPath) ?? 0) + 1);
}

export function removeCopyingMediaPath(mediaPath: string): void {
  if (typeof mediaPath !== "string" || mediaPath.length === 0) return;
  const count = copyingMediaPathCounts.get(mediaPath);
  if (!count) return;
  if (count <= 1) {
    copyingMediaPathCounts.delete(mediaPath);
  } else {
    copyingMediaPathCounts.set(mediaPath, count - 1);
  }
}

export function getCopyingMediaPaths(): ReadonlySet<string> {
  return new Set(copyingMediaPathCounts.keys());
}
