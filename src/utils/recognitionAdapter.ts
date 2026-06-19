/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 *
 * T-040 — RecognitionResult → editor/choreography 适配层
 *
 * 将 RecognitionResult 中的逐帧识别数据转换为 UI 组件可消费的格式，
 * 并提供按时间线性插值获取舞者位置的能力。
 */

import type { StagePoint, Dancer } from "../types/choreography";
import type { RecognitionResult, DancerRecognition } from "../types/recognition";

/**
 * 将完整的 RecognitionResult 转换为 Dancer[]（与现有 Choreography.dancers 兼容）。
 *
 * - position 取第一帧坐标作为默认位置
 * - aiPath 直接使用 dancer.aiPath
 */
export function recognitionResultToDancers(
  result: RecognitionResult,
): Dancer[] {
  return result.dancers.map((dr) => ({
    id: dr.dancerId,
    label: dr.label,
    position:
      dr.frames.length > 0
        ? dr.frames[0].position
        : { x: 50, y: 50 },
    aiPath: dr.aiPath,
  }));
}

/**
 * 输入单个 dancer 的完整识别数据和时间（秒），
 * 在 frames 中查找前后帧，线性插值计算 position。
 *
 * - 如果 time 超出范围，钳位到首帧或末帧
 * - 如果 frames 为空，返回 { x: 50, y: 50 }
 */
export function getDancerPositionAtTime(
  dancer: DancerRecognition,
  time: number,
): StagePoint {
  const { frames } = dancer;

  if (frames.length === 0) {
    return { x: 50, y: 50 };
  }

  if (frames.length === 1) {
    return { ...frames[0].position };
  }

  const firstFrame = frames[0];
  const lastFrame = frames[frames.length - 1];

  // 钳位：time 小于首帧时间戳，返回首帧位置
  if (time <= firstFrame.timestamp) {
    return { ...firstFrame.position };
  }

  // 钳位：time 大于等于末帧时间戳，返回末帧位置
  if (time >= lastFrame.timestamp) {
    return { ...lastFrame.position };
  }

  // 二分查找前后帧
  let low = 0;
  let high = frames.length - 1;

  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (frames[mid].timestamp <= time) {
      low = mid;
    } else {
      high = mid;
    }
  }

  const prev = frames[low];
  const next = frames[high];

  // 线性插值
  const range = next.timestamp - prev.timestamp;
  const t = range > 0 ? (time - prev.timestamp) / range : 0;

  return {
    x: Math.round((prev.position.x + (next.position.x - prev.position.x) * t) * 100) / 100,
    y: Math.round((prev.position.y + (next.position.y - prev.position.y) * t) * 100) / 100,
  };
}
