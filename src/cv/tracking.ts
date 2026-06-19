/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 *
 * T-045 — 简单跨帧 ID 跟踪
 *
 * 提供 trackPersonsAcrossFrames() 函数，对多帧检测结果进行简单的
 * 最近邻匹配（欧氏距离），为每个舞者分配跨帧稳定的 dancerId。
 *
 * 不依赖外部 tracking 框架，仅用贪心最近邻 + 距离阈值匹配。
 */

import type { Keypoint, PersonPose } from "./demo/DemoTypes";

// ---------------------------------------------------------------------------
// 常量
// ---------------------------------------------------------------------------

/** MediaPipe PoseLandmarker 关键点索引 */
const KP_LEFT_HIP = 23;
const KP_RIGHT_HIP = 24;
const KP_LEFT_SHOULDER = 11;
const KP_RIGHT_SHOULDER = 12;

/** 可见性阈值：高于此值视为关键点可见 */
const VISIBILITY_THRESHOLD = 0.5;

/** 默认像素距离阈值（当图像尺寸未知时使用的 fallback 归一化阈值） */
const DEFAULT_NORMALIZED_THRESHOLD = 0.234; // ≈ 150px / 640px

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

/** 单帧检测数据（含图像尺寸，用于像素空间坐标计算） */
export interface FrameDetection {
  /** 时间戳（秒） */
  timestamp: number;
  /** 该帧检测到的所有人 */
  poses: PersonPose[];
  /** 图像宽度（像素） */
  imageWidth: number;
  /** 图像高度（像素） */
  imageHeight: number;
}

/** 跟踪结果：给每个检测到的人分配 dancerId */
export interface TrackedPerson {
  /** 跨帧稳定的舞者编号 */
  dancerId: number;
  /** 舞者在各帧中的关键点数据（与原始检测帧数对齐） */
  frames: PersonPose[];
  /** 显示标签 */
  label: string;
}

// ---------------------------------------------------------------------------
// 主体跟踪逻辑
// ---------------------------------------------------------------------------

/**
 * 跨帧匹配 dancerId。
 *
 * 输入：多个时间点的检测结果列表（按时间排序）
 * 输出：每个舞者（稳定 dancerId）在各帧的完整数据
 *
 * 匹配策略：
 *   1. 第一帧：每人分配 dancerId 1, 2, 3...
 *   2. 后续帧：对每个检测到的人，找上一帧最近的人
 *      - 距离 < maxDistance → 保持 dancerId
 *      - 距离 > maxDistance → 新 dancerId
 *   3. 上一帧的人在本帧没匹配到 → 标记为可能丢失（frames 中 confidence=0 的占位帧）
 *
 * @param detections  按时间排序的检测结果
 * @param maxDistance 像素距离阈值，默认 150
 * @returns 跟踪后的舞者列表
 */
export function trackPersonsAcrossFrames(
  detections: FrameDetection[],
  maxDistance: number = 150,
): TrackedPerson[] {
  if (!detections || detections.length === 0) {
    return [];
  }

  // ── 1. 如果只有一帧，每人分配 dancerId 直接返回 ──────────────
  if (detections.length === 1) {
    return detections[0].poses.map((pose, i) => ({
      dancerId: i + 1,
      frames: [pose],
      label: `Dancer ${i + 1}`,
    }));
  }

  // ── 2. 多帧跟踪 ───────────────────────────────────────────────
  // 当前活动的跟踪对象列表
  const activeTracks: Array<{
    dancerId: number;
    // 上一帧的 body center（像素坐标）
    lastCenter: { x: number; y: number };
    frames: PersonPose[];
  }> = [];

  // 最终的 TrackedPerson 列表
  const finalTracks: TrackedPerson[] = [];

  // 下一个可用的 dancerId
  let nextId = 1;

  for (let fIdx = 0; fIdx < detections.length; fIdx++) {
    const frame = detections[fIdx];
    const curPoses = frame.poses;

    // 计算当前帧每个人的 body center（像素坐标）
    const curCenters = curPoses.map((pose) => ({
      pose,
      center: computeBodyCenterPixel(pose.keypoints, frame.imageWidth, frame.imageHeight),
    }));

    if (fIdx === 0) {
      // 第一帧：每人分配 dancerId
      for (const { pose, center } of curCenters) {
        activeTracks.push({
          dancerId: nextId,
          lastCenter: center,
          frames: [pose],
        });
        nextId++;
      }
    } else {
      // 后续帧：贪心最近邻匹配
      const matchedPrev = new Set<number>(); // 已匹配的 activeTracks 索引
      const matchedCur = new Set<number>();  // 已匹配的 curCenters 索引

      // 为每个人找最近邻
      for (let cIdx = 0; cIdx < curCenters.length; cIdx++) {
        const cur = curCenters[cIdx];
        let bestIdx = -1;
        let bestDist = maxDistance;

        for (let aIdx = 0; aIdx < activeTracks.length; aIdx++) {
          if (matchedPrev.has(aIdx)) continue;
          const prev = activeTracks[aIdx];
          const dist = euclideanDistance(cur.center, prev.lastCenter);
          if (dist < bestDist) {
            bestDist = dist;
            bestIdx = aIdx;
          }
        }

        if (bestIdx >= 0) {
          // 匹配到已有舞者
          matchedPrev.add(bestIdx);
          matchedCur.add(cIdx);
          activeTracks[bestIdx].frames.push(cur.pose);
          activeTracks[bestIdx].lastCenter = cur.center;
        } else {
          // 未匹配到 → 新 dancerId
          matchedCur.add(cIdx);
          activeTracks.push({
            dancerId: nextId,
            lastCenter: cur.center,
            frames: [newZeroPersonPose(), cur.pose], // 这一帧之前的所有帧填充空白
          });
          nextId++;
        }
      }

      // 上一帧存在但本帧未匹配到的人 → 填充零置信度帧
      for (let aIdx = 0; aIdx < activeTracks.length; aIdx++) {
        if (!matchedPrev.has(aIdx)) {
          activeTracks[aIdx].frames.push(newZeroPersonPose());
          // lastCenter 保持不变
        }
      }

      // 对中途新增的 dancer，补齐前面缺失的帧
      fillMissingFrames(activeTracks, fIdx);
    }
  }

  // ── 3. 转为 TrackedPerson 输出 ─────────────────────────────────
  for (const track of activeTracks) {
    finalTracks.push({
      dancerId: track.dancerId,
      frames: track.frames,
      label: `Dancer ${track.dancerId}`,
    });
  }

  // 按 dancerId 排序输出
  finalTracks.sort((a, b) => a.dancerId - b.dancerId);

  return finalTracks;
}

// ---------------------------------------------------------------------------
// 内部辅助函数
// ---------------------------------------------------------------------------

/**
 * 在像素空间中计算身体中心点。
 *
 * 优先级（与 CVPipelineSource.computeBodyCenterPixel 一致）：
 *   1. 髋部中心：(左髋 + 右髋) / 2
 *   2. 肩部中心：(左肩 + 右肩) / 2
 *   3. 全部可见关键点的平均坐标
 *   4. 图像中心
 */
function computeBodyCenterPixel(
  keypoints: Keypoint[],
  imageWidth: number,
  imageHeight: number,
): { x: number; y: number } {
  if (keypoints.length === 0) {
    return { x: imageWidth / 2, y: imageHeight / 2 };
  }

  // Priority 1：髋部中心
  const leftHip = keypoints[KP_LEFT_HIP];
  const rightHip = keypoints[KP_RIGHT_HIP];
  if (
    leftHip &&
    rightHip &&
    leftHip.visibility > VISIBILITY_THRESHOLD &&
    rightHip.visibility > VISIBILITY_THRESHOLD
  ) {
    return {
      x: ((leftHip.x + rightHip.x) / 2) * imageWidth,
      y: ((leftHip.y + rightHip.y) / 2) * imageHeight,
    };
  }

  // Priority 2：肩部中心
  const leftShoulder = keypoints[KP_LEFT_SHOULDER];
  const rightShoulder = keypoints[KP_RIGHT_SHOULDER];
  if (
    leftShoulder &&
    rightShoulder &&
    leftShoulder.visibility > VISIBILITY_THRESHOLD &&
    rightShoulder.visibility > VISIBILITY_THRESHOLD
  ) {
    return {
      x: ((leftShoulder.x + rightShoulder.x) / 2) * imageWidth,
      y: ((leftShoulder.y + rightShoulder.y) / 2) * imageHeight,
    };
  }

  // Priority 3：所有可见关键点的平均坐标
  let sumX = 0;
  let sumY = 0;
  let count = 0;
  for (const kp of keypoints) {
    if (kp.visibility > VISIBILITY_THRESHOLD) {
      sumX += kp.x;
      sumY += kp.y;
      count++;
    }
  }
  if (count > 0) {
    return {
      x: (sumX / count) * imageWidth,
      y: (sumY / count) * imageHeight,
    };
  }

  // Priority 4：降级到图像中心
  return {
    x: imageWidth / 2,
    y: imageHeight / 2,
  };
}

/** 欧氏距离 */
function euclideanDistance(
  a: { x: number; y: number },
  b: { x: number; y: number },
): number {
  const dx = a.x - b.x;
  const dy = a.y - b.y;
  return Math.sqrt(dx * dx + dy * dy);
}

/** 创建一个所有关键点 visibility=0、score=0 的占位 PersonPose */
function newZeroPersonPose(): PersonPose {
  return {
    keypoints: Array.from({ length: 33 }, (): Keypoint => ({
      x: 0,
      y: 0,
      z: 0,
      visibility: 0,
    })),
    score: 0,
  };
}

/**
 * 为在 fIdx 帧之前就已存在的舞者补齐缺失的帧。
 *
 * 场景：某个 dancer 在帧 5 才首次出现。此时他的 frames 长度为 2
 * （fIdx=5 之前的零帧 + 本帧检测帧），但 activeTracks 中其他舞者
 * 已经有 fIdx+1 帧了。补齐使所有舞者的 frames 长度一致。
 */
function fillMissingFrames(
  tracks: Array<{ dancerId: number; frames: PersonPose[] }>,
  currentFrameIndex: number,
): void {
  for (const track of tracks) {
    const expectedLength = currentFrameIndex + 1;
    while (track.frames.length < expectedLength) {
      track.frames.push(newZeroPersonPose());
    }
  }
}
