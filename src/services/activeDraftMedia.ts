/**
 * 清理孤儿视频时不能删的文件：当前草稿引用的（由 ProjectAutoSaver 登记）和正在拷贝的（由 projectVideoStorage 登记）。
 * 不引用 React Native / Expo，纯 Node 测试也能加载。
 */

let activeDraftMediaPaths: ReadonlySet<string> = new Set();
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
  return activeDraftMediaPaths;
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
