/**
 * T-049 — Formation 适配器
 *
 * 将 RecognitionResult（逐帧轨迹数据）转换为 Formation（离散队形快照）。
 * 作为旧 AI pipeline（T-040/T-047）与新队形模型（T-049）的桥接层。
 */

import type { RecognitionResult } from "../types/recognition";
import type { Formation, FormationDancer } from "../types/formation";

/**
 * 将 RecognitionResult（逐帧轨迹数据）转换为 Formation 列表。
 * 每 recognitionFps 帧创建一个 Formation。
 * @param result 识别结果
 * @param recognitionFps 识别帧率，默认 2（每 0.5 秒一个队形）
 */
export function recognitionResultToFormations(
  result: RecognitionResult,
  recognitionFps: number = 2
): Formation[] {
  // 1. 收集所有 (timestamp, dancerId, position) 三元组
  interface FrameTriple {
    dancerId: number;
    dancerLabel: string;
    timestamp: number;
    x: number;
    y: number;
  }

  const allFrames: FrameTriple[] = [];
  for (const dancer of result.dancers) {
    for (const frame of dancer.frames) {
      allFrames.push({
        dancerId: frame.dancerId,
        dancerLabel: dancer.label,
        timestamp: frame.timestamp,
        x: frame.position.x,
        y: frame.position.y,
      });
    }
  }

  if (allFrames.length === 0) {
    return [];
  }

  // 2. 确定时间范围
  const minTime = Math.min(...allFrames.map((f) => f.timestamp));
  const maxTime = Math.max(...allFrames.map((f) => f.timestamp));
  const windowDuration = 1 / recognitionFps; // 每组的时间跨度（秒）

  // 3. 按时间窗口分组
  const windowCount = Math.max(1, Math.ceil((maxTime - minTime) / windowDuration));
  const formations: Formation[] = [];

  for (let wi = 0; wi < windowCount; wi++) {
    const windowStart = minTime + wi * windowDuration;
    const windowEnd = windowStart + windowDuration;

    // 筛选该窗口内的帧
    const windowFrames = allFrames.filter(
      (f) => f.timestamp >= windowStart && f.timestamp < windowEnd
    );

    if (windowFrames.length === 0) {
      continue; // 跳过空窗口
    }

    // 4. 每组取中间时间点的舞者位置
    const windowMid = (windowStart + windowEnd) / 2;

    // 找到最接近 windowMid 的每名舞者帧
    const dancersInFormation: FormationDancer[] = [];
    const dancerIds = [...new Set(windowFrames.map((f) => f.dancerId))];

    for (const dancerId of dancerIds) {
      const dancerFrames = windowFrames.filter((f) => f.dancerId === dancerId);
      // 按与 windowMid 的时间差排序
      dancerFrames.sort(
        (a, b) =>
          Math.abs(a.timestamp - windowMid) - Math.abs(b.timestamp - windowMid)
      );
      const best = dancerFrames[0];

      dancersInFormation.push({
        id: best.dancerId,
        name: best.dancerLabel,
        x: best.x,
        y: best.y,
      });
    }

    // 按 dancerId 排序，保证队形内舞者顺序稳定
    dancersInFormation.sort((a, b) => a.id - b.id);

    formations.push({
      formationId: `ai-${wi + 1}`,
      name: `队形 ${wi + 1}`,
      videoTime: windowMid,
      dancers: dancersInFormation,
      isAIGenerated: true,
      isManuallyEdited: false,
    });
  }

  return formations;
}
