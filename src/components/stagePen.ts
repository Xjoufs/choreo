/**
 * 编辑舞台上的 Apple Pencil：靠 W3C Pointer Events 的 pointerType 分清笔、手指和鼠标，给编辑区三件事用。
 * 1. 悬停预览：笔（支持悬停的 iPad）或鼠标停在舞台上方时，标出会点到的舞者、要放下新舞者的位置。
 * 2. 防手掌：笔正在用（接触中，或离开不到 PEN_GRACE_MS）时，手指 / 手掌碰到舞台不算操作，也不触发双指缩放。
 * 3. 笔比手指准：用笔时点选舞者的判定半径小一些（PEN_HIT_RADIUS）。
 * 没有 Pointer Events（旧的安装包、网页上没有笔）时这里不会有任何记录，编辑区的行为和原来完全一样。
 */
export type PointerKind = "pen" | "touch" | "mouse";
export type PointerPhase = "down" | "move" | "up" | "cancel" | "leave";

/** 笔离开屏幕（或停止悬停）后这么久之内，手指 / 手掌碰到舞台仍按手掌处理。 */
export const PEN_GRACE_MS = 1500;
/** 用笔点选舞者时的判定半径（屏幕点）；手指是 22。 */
export const PEN_HIT_RADIUS = 12;
/** 把一次触摸和指针事件对上时，两者位置最多差这么多（屏幕点）。 */
export const POINTER_MATCH_TOLERANCE = 12;

export interface TrackedPointer {
  id: number;
  kind: PointerKind;
  x: number;
  y: number;
  /** 落下时的位置（拖动后 x / y 会变，认触点时两处都比）。 */
  startX?: number;
  startY?: number;
}

export interface PenTracker {
  /** 正接触屏幕的指针（悬停的不在这里）。 */
  down: Map<number, TrackedPointer>;
  /** 最近一次看到笔（接触或悬停）的时间。 */
  penAt: number;
}

export function createPenTracker(): PenTracker {
  return { down: new Map(), penAt: Number.NEGATIVE_INFINITY };
}

export function pointerKind(type: unknown): PointerKind | null {
  return type === "pen" || type === "touch" || type === "mouse" ? type : null;
}

export function notePointer(tracker: PenTracker, phase: PointerPhase, pointer: TrackedPointer, now: number): void {
  if (!Number.isFinite(pointer.x) || !Number.isFinite(pointer.y)) return;
  if (pointer.kind === "pen") tracker.penAt = now;
  if (phase === "down") tracker.down.set(pointer.id, { ...pointer, startX: pointer.x, startY: pointer.y });
  else if (phase === "move") {
    const known = tracker.down.get(pointer.id);
    if (known) tracker.down.set(pointer.id, { ...pointer, startX: known.startX, startY: known.startY });
  } else if (phase === "up" || phase === "cancel") tracker.down.delete(pointer.id);
}

/** 正接触屏幕的笔；没有时 null。 */
export function penContact(tracker: PenTracker): TrackedPointer | null {
  for (const pointer of tracker.down.values()) if (pointer.kind === "pen") return pointer;
  return null;
}

/** 笔是不是正在用：接触中，或刚刚（PEN_GRACE_MS 内）接触 / 悬停过。 */
export function penActive(tracker: PenTracker, now: number): boolean {
  return penContact(tracker) !== null || now - tracker.penAt <= PEN_GRACE_MS;
}

/** 在 (x, y) 处落下 / 正在 (x, y) 的是哪种输入；对不上时 null（指针事件还没到）。 */
export function kindAt(tracker: PenTracker, x: number, y: number): PointerKind | null {
  let best: TrackedPointer | null = null;
  let bestDistance = POINTER_MATCH_TOLERANCE;
  for (const pointer of tracker.down.values()) {
    const distance = Math.min(
      Math.hypot(pointer.x - x, pointer.y - y),
      Math.hypot((pointer.startX ?? pointer.x) - x, (pointer.startY ?? pointer.y) - y),
    );
    if (distance <= bestDistance) {
      best = pointer;
      bestDistance = distance;
    }
  }
  return best?.kind ?? null;
}

/** 几个手指 / 手掌和笔同时在屏幕上时，找出笔的那一个触点；笔不在屏幕上时 null。 */
export function pickPenTouch<T extends { pageX: number; pageY: number }>(tracker: PenTracker, touches: readonly T[] | undefined): T | null {
  const pen = penContact(tracker);
  if (!pen || !touches?.length) return null;
  let best: T | null = null;
  let bestDistance = POINTER_MATCH_TOLERANCE;
  for (const touch of touches) {
    const distance = Math.hypot(touch.pageX - pen.x, touch.pageY - pen.y);
    if (distance <= bestDistance) {
      best = touch;
      bestDistance = distance;
    }
  }
  return best;
}
