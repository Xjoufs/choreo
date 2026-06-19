/**
 * @deprecated 降级为 AI 辅助内部工具，非主线能力。参见 T-058。
 */

import {
  FramePose,
  PersonKeypoints,
  PoseKeypoint,
  TrackedFrame,
  TrackedPerson,
  TrackerConfig,
  TrackingStats,
} from "./types";

// ---------------------------------------------------------------------------
// Internal: bounding box in pixel space
// ---------------------------------------------------------------------------
interface BoundingBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

// ---------------------------------------------------------------------------
// Internal: per-tracker live state (not exposed)
// ---------------------------------------------------------------------------
interface InternalTracker {
  dancerId: number;
  /** 最近一帧的像素空间边界框（用于 IoU 匹配） */
  lastBbox: BoundingBox | null;
  /** 最近一帧的归一化髋部中心（用于距离匹配） */
  lastHipCenter: { x: number; y: number } | null;
  frames: TrackedFrame[];
  firstSeenFrame: number;
  lastSeenFrame: number;
  absentFrames: number;
  active: boolean;
}

// ---------------------------------------------------------------------------
// Internal: a single detection extracted from one frame
// ---------------------------------------------------------------------------
interface Detection {
  hipCenterPx: { x: number; y: number };
  hipCenterNorm: { x: number; y: number };
  leftAnkle: { x: number; y: number };
  rightAnkle: { x: number; y: number };
  bbox: BoundingBox;
  confidence: number;
  keypoints: { index: number; x: number; y: number; visibility: number }[];
}

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------
const HIP_LEFT_INDEX = 23;
const HIP_RIGHT_INDEX = 24;
const ANKLE_LEFT_INDEX = 27;
const ANKLE_RIGHT_INDEX = 28;

const DEFAULT_CONFIG: TrackerConfig = {
  iouThreshold: 0.3,
  distanceThreshold: 0.15,
  disappearanceTimeout: 30,
};

// ---------------------------------------------------------------------------
// MultiPersonTracker
// ---------------------------------------------------------------------------

/**
 * 多目标追踪器。
 *
 * 对 `PoseDetector` 输出的逐帧检测结果进行跨帧关联，
 * 为每个舞者分配稳定的 `dancerId`，并生成 `TrackedPerson` 列表。
 *
 * 核心思路：
 * 1. IoU 贪心匹配（优先按 IoU 分配 detection 到已有 tracker）
 * 2. IoU 失败时回退到髋部中心欧氏距离匹配
 * 3. 未匹配的 detection → 新建 tracker
 * 4. 未匹配的 tracker → 计数缺席，超时后标记为离场
 */
export class MultiPersonTracker {
  private videoWidth: number;
  private videoHeight: number;
  private config: TrackerConfig;

  constructor(videoWidth: number, videoHeight: number, config?: Partial<TrackerConfig>) {
    this.videoWidth = videoWidth;
    this.videoHeight = videoHeight;
    this.config = { ...DEFAULT_CONFIG, ...config };
  }

  // =======================================================================
  // Public API
  // =======================================================================

  /**
   * 对逐帧检测结果执行跨帧追踪。
   *
   * @param framePoses - 来自 PoseDetector 的逐帧检测结果
   * @returns { persons: TrackedPerson[], stats: TrackingStats }
   */
  track(framePoses: FramePose[]): { persons: TrackedPerson[]; stats: TrackingStats } {
    const trackers: InternalTracker[] = [];
    let nextDancerId = 1;
    let lostFrames = 0;

    for (let fi = 0; fi < framePoses.length; fi++) {
      const frame = framePoses[fi];

      // --- 提取当前帧的所有 detection ---
      const detections: Detection[] = frame.persons.map((p) => this.extractDetection(p));

      if (detections.length === 0) {
        // 该帧无人检出 → 所有活跃 tracker 缺席计数递增
        lostFrames++;
        for (const t of trackers) {
          if (t.active) {
            t.absentFrames++;
          }
        }
        // 清理超时 tracker
        this.pruneInactive(trackers);
        continue;
      }

      // --- 贪心匹配：detection ↔ active tracker ---
      const matchedTrackerIds = new Set<number>();
      const matchedDetectionIdxs = new Set<number>();

      // 收集所有可能的配对并按 IoU 降序排列
      const pairs: { trackerIdx: number; detIdx: number; iou: number; dist: number }[] = [];

      for (let ti = 0; ti < trackers.length; ti++) {
        const t = trackers[ti];
        if (!t.active) continue;
        for (let di = 0; di < detections.length; di++) {
          const det = detections[di];
          const iou = t.lastBbox ? this.computeIoU(t.lastBbox, det.bbox) : 0;
          const dist = t.lastHipCenter
            ? this.euclideanDistance(t.lastHipCenter, det.hipCenterNorm)
            : Infinity;
          pairs.push({ trackerIdx: ti, detIdx: di, iou, dist });
        }
      }

      // 按 IoU 降序排列；IoU 相同时按距离升序
      pairs.sort((a, b) => {
        if (b.iou !== a.iou) return b.iou - a.iou;
        return a.dist - b.dist;
      });

      // 贪心分配
      for (const pair of pairs) {
        if (matchedTrackerIds.has(pair.trackerIdx)) continue;
        if (matchedDetectionIdxs.has(pair.detIdx)) continue;

        const t = trackers[pair.trackerIdx];
        const det = detections[pair.detIdx];

        // 优先 IoU 匹配，回退距离匹配
        if (pair.iou >= this.config.iouThreshold || pair.dist < this.config.distanceThreshold) {
          matchedTrackerIds.add(pair.trackerIdx);
          matchedDetectionIdxs.add(pair.detIdx);

          // 更新 tracker
          this.applyDetection(t, det, frame);
        }
      }

      // --- 未匹配的 detection → 新 tracker ---
      for (let di = 0; di < detections.length; di++) {
        if (matchedDetectionIdxs.has(di)) continue;
        const det = detections[di];
        const dancerId = nextDancerId++;
        const newTracker: InternalTracker = {
          dancerId,
          lastBbox: det.bbox,
          lastHipCenter: det.hipCenterNorm,
          frames: [],
          firstSeenFrame: frame.frameIndex,
          lastSeenFrame: frame.frameIndex,
          absentFrames: 0,
          active: true,
        };
        this.applyDetection(newTracker, det, frame);
        trackers.push(newTracker);
      }

      // --- 未匹配的 tracker → absentFrames++ ---
      for (let ti = 0; ti < trackers.length; ti++) {
        if (!trackers[ti].active) continue;
        if (matchedTrackerIds.has(ti)) continue;
        trackers[ti].absentFrames++;
      }

      // 清理超时 tracker
      this.pruneInactive(trackers);
    }

    // --- 构建输出 ---
    const persons: TrackedPerson[] = trackers
      .filter((t) => t.frames.length > 0)
      .map((t) => ({
        dancerId: t.dancerId,
        frames: t.frames,
        firstSeenFrame: t.firstSeenFrame,
        lastSeenFrame: t.lastSeenFrame,
        absentFrames: t.absentFrames,
      }));

    const stats: TrackingStats = {
      totalPersons: persons.length,
      idSwitches: 0, // 当前版本暂未检测 ID 切换
      lostFrames,
    };

    return { persons, stats };
  }

  // =======================================================================
  // Private helpers
  // =======================================================================

  /**
   * 从单人检测结果中提取追踪所需数据。
   * 坐标从归一化空间 (0–1) 转换为像素空间。
   */
  private extractDetection(person: PersonKeypoints): Detection {
    const kps = person.keypoints;

    // 髋部中心（像素 + 归一化）
    const leftHip = this.findKeypoint(kps, HIP_LEFT_INDEX);
    const rightHip = this.findKeypoint(kps, HIP_RIGHT_INDEX);

    const hipCenterNorm: { x: number; y: number } = {
      x: (leftHip.x + rightHip.x) / 2,
      y: (leftHip.y + rightHip.y) / 2,
    };
    const hipCenterPx: { x: number; y: number } = {
      x: hipCenterNorm.x * this.videoWidth,
      y: hipCenterNorm.y * this.videoHeight,
    };

    // 脚踝
    const leftAnkle = this.findKeypoint(kps, ANKLE_LEFT_INDEX);
    const rightAnkle = this.findKeypoint(kps, ANKLE_RIGHT_INDEX);
    const leftAnklePx = { x: leftAnkle.x * this.videoWidth, y: leftAnkle.y * this.videoHeight };
    const rightAnklePx = { x: rightAnkle.x * this.videoWidth, y: rightAnkle.y * this.videoHeight };

    // 边界框（仅可见关键点）
    const bbox = this.computeBboxPixel(kps);

    // 整体置信度
    const confidence = person.overallConfidence;

    // 全部关键点（像素空间）
    const keypoints = kps.map((kp) => ({
      index: kp.index,
      x: kp.x * this.videoWidth,
      y: kp.y * this.videoHeight,
      visibility: kp.visibility,
    }));

    return {
      hipCenterPx,
      hipCenterNorm,
      leftAnkle: leftAnklePx,
      rightAnkle: rightAnklePx,
      bbox,
      confidence,
      keypoints,
    };
  }

  /** 查找关键点，缺失时返回 0 坐标 */
  private findKeypoint(kps: PoseKeypoint[], index: number): { x: number; y: number } {
    for (const kp of kps) {
      if (kp.index === index) return { x: kp.x, y: kp.y };
    }
    return { x: 0, y: 0 };
  }

  /** 根据可见关键点计算像素空间边界框 */
  private computeBboxPixel(kps: PoseKeypoint[]): BoundingBox {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let hasVisible = false;

    for (const kp of kps) {
      if (kp.visibility <= 0.5) continue;
      hasVisible = true;
      const px = kp.x * this.videoWidth;
      const py = kp.y * this.videoHeight;
      if (px < minX) minX = px;
      if (px > maxX) maxX = px;
      if (py < minY) minY = py;
      if (py > maxY) maxY = py;
    }

    // 无可见关键点时返回一个零面积框（退化为髋部中心点）
    if (!hasVisible) {
      const hip = this.hipCenter(kps);
      const cx = hip.x * this.videoWidth;
      const cy = hip.y * this.videoHeight;
      return { minX: cx, minY: cy, maxX: cx, maxY: cy };
    }

    return { minX, minY, maxX, maxY };
  }

  /** 仅用于退化情况的髋部中心（归一化） */
  private hipCenter(kps: PoseKeypoint[]): { x: number; y: number } {
    const leftHip = this.findKeypoint(kps, HIP_LEFT_INDEX);
    const rightHip = this.findKeypoint(kps, HIP_RIGHT_INDEX);
    return { x: (leftHip.x + rightHip.x) / 2, y: (leftHip.y + rightHip.y) / 2 };
  }

  /** IoU（像素空间） */
  private computeIoU(a: BoundingBox, b: BoundingBox): number {
    const xOverlap = Math.max(0, Math.min(a.maxX, b.maxX) - Math.max(a.minX, b.minX));
    const yOverlap = Math.max(0, Math.min(a.maxY, b.maxY) - Math.max(a.minY, b.minY));
    const intersection = xOverlap * yOverlap;
    const areaA = (a.maxX - a.minX) * (a.maxY - a.minY);
    const areaB = (b.maxX - b.minX) * (b.maxY - b.minY);
    const union = areaA + areaB - intersection;
    return union <= 0 ? 0 : intersection / union;
  }

  /** 归一化空间欧氏距离 */
  private euclideanDistance(
    a: { x: number; y: number },
    b: { x: number; y: number }
  ): number {
    const dx = a.x - b.x;
    const dy = a.y - b.y;
    return Math.sqrt(dx * dx + dy * dy);
  }

  /** 将 detection 数据写入 tracker 并记录 TrackedFrame */
  private applyDetection(tracker: InternalTracker, det: Detection, frame: FramePose): void {
    tracker.lastBbox = det.bbox;
    tracker.lastHipCenter = det.hipCenterNorm;
    tracker.absentFrames = 0;
    tracker.lastSeenFrame = frame.frameIndex;

    const trackedFrame: TrackedFrame = {
      frameIndex: frame.frameIndex,
      timestamp: frame.timestamp,
      hipCenter: det.hipCenterPx,
      leftAnkle: det.leftAnkle,
      rightAnkle: det.rightAnkle,
      keypoints: det.keypoints,
      confidence: det.confidence,
    };
    tracker.frames.push(trackedFrame);
  }

  /** 移除超时离场的 tracker */
  private pruneInactive(trackers: InternalTracker[]): void {
    for (const t of trackers) {
      if (t.active && t.absentFrames > this.config.disappearanceTimeout) {
        t.active = false;
      }
    }
  }
}
