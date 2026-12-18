/**
 * Apple Pencil 的双击（Pencil 2 / Pro）和捏一下（Pencil Pro）。原生部分在 modules/choreo-pose/ios/ChoreoPencilModule.swift，
 * 把 UIPencilInteraction 挂在窗口上、把事件转过来。没有这个原生模块（网页、旧安装包）时什么也不做。
 *
 * 用户在系统「设置 › Apple Pencil」里把双击 / 捏设成「关闭」时，原生会带上 preferredAction = 0，这里不响应。
 */
declare const require: (name: string) => unknown;

/** UIPencilPreferredAction.ignore 的值。 */
export const PENCIL_ACTION_IGNORE = 0;
/** 同一个动作在这么短时间内来两次只算一次（新旧两套系统回调都来时不至于开了又关）。 */
const REPEAT_GUARD_MS = 250;

interface PencilEvent { preferredAction?: number }
interface Subscription { remove(): void }
interface PencilNativeModule {
  addListener(eventName: "onPencilTap" | "onPencilSqueeze", listener: (event: PencilEvent) => void): Subscription;
}

let cached: PencilNativeModule | null | undefined;

function loadPencilModule(): PencilNativeModule | null {
  if (cached !== undefined) return cached;
  try {
    const core = require("expo-modules-core") as { requireOptionalNativeModule?: (name: string) => PencilNativeModule | null };
    cached = core.requireOptionalNativeModule?.("ChoreoPencil") ?? null;
  } catch {
    cached = null;
  }
  return cached;
}

export interface PencilGestureHandlers {
  onTap?: () => void;
  onSqueeze?: () => void;
}

/** 订阅 Pencil 双击 / 捏；返回取消订阅的函数。 */
export function subscribePencilGestures(handlers: PencilGestureHandlers, module: PencilNativeModule | null = loadPencilModule()): () => void {
  if (!module) return () => {};
  const last = { tap: Number.NEGATIVE_INFINITY, squeeze: Number.NEGATIVE_INFINITY };
  const relay = (kind: "tap" | "squeeze", handler: (() => void) | undefined) => (event: PencilEvent) => {
    if (!handler || event?.preferredAction === PENCIL_ACTION_IGNORE) return;
    const now = Date.now();
    if (now - last[kind] < REPEAT_GUARD_MS) return;
    last[kind] = now;
    handler();
  };
  const subscriptions = [
    module.addListener("onPencilTap", relay("tap", handlers.onTap)),
    module.addListener("onPencilSqueeze", relay("squeeze", handlers.onSqueeze)),
  ];
  return () => subscriptions.forEach((subscription) => subscription.remove());
}
