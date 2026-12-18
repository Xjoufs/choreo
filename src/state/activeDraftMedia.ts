/**
 * Pure-TS registry for active draft video mediaPaths and the orphan video cleaner.
 * Kept free of React Native / Expo imports so pure Node tests importing ChoreographyContext
 * or projectStorage never pull in native modules at module-load time.
 */

export type OrphanVideoCleaner = (referencedMediaPaths: Iterable<string>) => Promise<string[]>;

let activeDraftMediaPaths: ReadonlySet<string> = new Set();
const copyingMediaPathCounts = new Map<string, number>();
let orphanVideoCleaner: OrphanVideoCleaner | null = null;

export function setActiveDraftMediaPaths(paths: Iterable<string>): void {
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

export function registerOrphanVideoCleaner(cleaner: OrphanVideoCleaner): void {
  orphanVideoCleaner = cleaner;
}

export function getOrphanVideoCleaner(): OrphanVideoCleaner | null {
  return orphanVideoCleaner;
}

export function mediaPathsOfDraftState(state: {
  videoInfo?: { mediaPath?: string } | null;
  videoMetadata?: { mediaPath?: string } | null;
}): string[] {
  const paths: string[] = [];
  if (state.videoInfo?.mediaPath) paths.push(state.videoInfo.mediaPath);
  if (state.videoMetadata?.mediaPath) paths.push(state.videoMetadata.mediaPath);
  return paths;
}
