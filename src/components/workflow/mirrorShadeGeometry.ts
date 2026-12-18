import { extendLine, inMirror } from "../../cv/mirrorExclusion";
import type { MirrorExclusion } from "../../types";

type Point = { x: number; y: number };

/**
 * 镜子那一侧在整幅画面（0–1 方框）里的多边形：线和方框的两个交点，加上落在镜子侧的方框角，按绕中心的角度排好。
 * 线退化（null）时返回空。纯函数，测试直接用。
 */
export function mirrorSidePolygon(mirror: MirrorExclusion): Point[] {
  const ends = extendLine(mirror.a, mirror.b);
  if (!ends) return [];
  const corners: Point[] = [{ x: 0, y: 0 }, { x: 1, y: 0 }, { x: 1, y: 1 }, { x: 0, y: 1 }];
  const points = [...ends, ...corners.filter((corner) => inMirror(corner, mirror))];
  const cx = points.reduce((sum, p) => sum + p.x, 0) / points.length;
  const cy = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  return points.sort((p, q) => Math.atan2(p.y - cy, p.x - cx) - Math.atan2(q.y - cy, q.x - cx));
}

