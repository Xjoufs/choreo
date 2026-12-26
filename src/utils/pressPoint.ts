import type { GestureResponderEvent } from "react-native";

/**
 * 这一下点在被点的那一块里的哪儿（单位：点，原点是这一块的左上角）。
 *
 * 真机的事件带 locationX / locationY。网页上 onPress 来自浏览器的点击事件，没有这两个值：
 * 以前直接读它们，算出来是 NaN，「跟视频看」里点舞台上的人、检查页里点「?」在网页上都没反应（2026-12-24 盲审第三轮 1.11、4.3）。
 * 网页上用 clientX / clientY 减去这一块的左上角（和时间条的 trackPointerX 同一个办法）。都拿不到时返回 null。
 */
export function pressPoint(event: GestureResponderEvent): { x: number; y: number } | null {
  const native = event.nativeEvent as { locationX?: number; locationY?: number; clientX?: number; clientY?: number };
  const target = event.currentTarget as unknown as { getBoundingClientRect?: () => { left: number; top: number } } | null;
  const rect = target?.getBoundingClientRect?.();
  if (rect && typeof native.clientX === "number" && typeof native.clientY === "number") {
    return { x: native.clientX - rect.left, y: native.clientY - rect.top };
  }
  if (typeof native.locationX === "number" && typeof native.locationY === "number") return { x: native.locationX, y: native.locationY };
  return null;
}
