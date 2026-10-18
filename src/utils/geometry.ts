export interface Point2D {
  x: number;
  y: number;
}

/** Euclidean distance between two points (stage, image or normalized coordinates alike). */
export function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}
